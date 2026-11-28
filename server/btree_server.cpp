// ─────────────────────────────────────────────────────────────────────────────
// btree_server — HTTP/JSON front door to the B+ tree storage engine.
//
// Wraps the exact same SqlEngine the CLI uses and adds read-only endpoints
// that expose the engine's internals (pages, descent paths, buffer pool,
// on-disk page map) to the web visualiser in web/.
//
//   ./btree_server [--port 8080] [--host 127.0.0.1] [--web web/dist]
//
// Tables live in ./data/<table>/ exactly as with mysql_cli, so the CLI and the
// web UI can be used on the same database (not at the same time).
// ─────────────────────────────────────────────────────────────────────────────

#include "sql_engine.h"
#include "json.h"
// Allow large SQL scripts (bulk INSERTs) even if sent form-encoded.
#define CPPHTTPLIB_FORM_URL_ENCODED_PAYLOAD_MAX_LENGTH (16 * 1024 * 1024)
#include "../third_party/httplib.h"

// On Linux, httplib pulls in <resolv.h> → <arpa/nameser_compat.h>, which
// #defines legacy DNS opcode names such as DELETE and ADD as macros. They
// would rewrite StatementType::DELETE below, so drop them here.
#ifdef DELETE
#undef DELETE
#endif
#ifdef ADD
#undef ADD
#endif

#include <algorithm>
#include <chrono>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <mutex>
#include <sstream>
#include <string>
#include <vector>

namespace {

std::mutex g_engineMutex;   // SqlEngine / BPlusTree are single-threaded

// ── helpers ──────────────────────────────────────────────────────────────────

std::string trim(const std::string& s) {
    size_t a = s.find_first_not_of(" \t\r\n");
    if (a == std::string::npos) return "";
    size_t b = s.find_last_not_of(" \t\r\n");
    return s.substr(a, b - a + 1);
}

// Split a script on ';' outside of quotes (same rules as mysql_cli).
std::vector<std::string> splitStatements(const std::string& input) {
    std::vector<std::string> out;
    std::string cur;
    bool inQuote = false;
    char q = 0;
    for (size_t i = 0; i < input.size(); i++) {
        char c = input[i];
        if ((c == '\'' || c == '"') && (i == 0 || input[i - 1] != '\\')) {
            if (!inQuote) { inQuote = true; q = c; }
            else if (q == c) inQuote = false;
        }
        if (c == ';' && !inQuote) {
            std::string t = trim(cur);
            if (!t.empty()) out.push_back(t);
            cur.clear();
        } else {
            cur += c;
        }
    }
    std::string t = trim(cur);
    if (!t.empty()) out.push_back(t);
    return out;
}

void writeStats(Json& j, const PoolStats& s) {
    j.obj()
        .kv("hits", s.hits)
        .kv("misses", s.misses)
        .kv("evictions", s.evictions)
        .kv("diskReads", s.diskReads)
        .kv("diskWrites", s.diskWrites)
        .kv("allocations", s.allocations)
        .kv("deallocations", s.deallocations)
    .end();
}

PoolStats diff(const PoolStats& a, const PoolStats& b) {
    PoolStats d;
    d.hits          = b.hits - a.hits;
    d.misses        = b.misses - a.misses;
    d.evictions     = b.evictions - a.evictions;
    d.diskReads     = b.diskReads - a.diskReads;
    d.diskWrites    = b.diskWrites - a.diskWrites;
    d.allocations   = b.allocations - a.allocations;
    d.deallocations = b.deallocations - a.deallocations;
    return d;
}

void writeTrace(Json& j, const TraceResult& t) {
    j.obj().kv("found", t.found).kv("descentLength", t.descentLength).key("steps").arr();
    for (const auto& s : t.steps) {
        j.obj()
            .kv("pageId", s.pageId)
            .kv("isLeaf", s.isLeaf)
            .kv("childIdx", s.childIdx)
            .kv("slotLo", s.slotLo)
            .kv("slotHi", s.slotHi)
            .kv("comparisons", s.comparisons)
        .end();
    }
    j.end().end();
}

void writeSchema(Json& j, const TableSchema& s) {
    j.obj().kv("name", s.tableName).kv("primaryKeyIndex", s.primaryKeyIndex)
        .kv("payloadSize", s.totalPayloadSize).key("columns").arr();
    for (const auto& c : s.columns) {
        j.obj()
            .kv("name", c.name)
            .kv("type", c.typeString())
            .kv("primaryKey", c.isPrimaryKey)
            .kv("notNull", c.notNull)
            .kv("offset", c.offset)
            .kv("size", c.size)
        .end();
    }
    j.end().end();
}

void writeLayout(Json& j, const PageLayout& l) {
    j.obj()
        .kv("pageSize", l.pageSize)
        .kv("headerSize", l.headerSize)
        .kv("keyType", l.keyType)
        .kv("valType", l.valType)
        .key("leaf").obj()
            .kv("prevOffset", l.leaf.prevOffset)
            .kv("nextOffset", l.leaf.nextOffset)
            .kv("keysOffset", l.leaf.keysOffset)
            .kv("valuesOffset", l.leaf.valuesOffset)
            .kv("keySize", l.leaf.keySize)
            .kv("valSize", l.leaf.valSize)
            .kv("maxKeys", l.leaf.maxKeys)
        .end()
        .key("internal").obj()
            .kv("keysOffset", l.internal.keysOffset)
            .kv("childrenOffset", l.internal.childrenOffset)
            .kv("keySize", l.internal.keySize)
            .kv("maxKeys", l.internal.maxKeys)
        .end()
    .end();
}

void writeSnapshot(Json& j, const TreeSnapshot& s) {
    j.obj().kv("root", s.root).kv("height", s.height).key("nodes").arr();
    for (const auto& n : s.nodes) {
        j.obj()
            .kv("id", n.pageId)
            .kv("parent", n.parent)
            .kv("leaf", n.isLeaf)
            .kv("level", n.level)
            .kv("capacity", n.capacity)
            .kv("prev", n.prev)
            .kv("next", n.next)
            .key("keys").arr();
        for (const auto& k : n.keys) j.val(k);
        j.end().key("children").arr();
        for (auto c : n.children) j.val(c);
        j.end().end();
    }
    j.end().end();
}

void sendJson(httplib::Response& res, const Json& j, int status = 200) {
    res.status = status;
    res.set_content(j.dump(), "application/json");
}

void sendError(httplib::Response& res, const std::string& msg, int status = 400) {
    Json j;
    j.obj().kv("error", msg).end();
    sendJson(res, j, status);
}

// Redirect std::cout / std::cerr into a string for the duration of a scope,
// so PRINT TREE and engine diagnostics reach the browser console.
class CaptureStdio {
public:
    CaptureStdio()
        : oldOut_(std::cout.rdbuf(buf_.rdbuf())), oldErr_(std::cerr.rdbuf(buf_.rdbuf())) {}
    ~CaptureStdio() { std::cout.rdbuf(oldOut_); std::cerr.rdbuf(oldErr_); }
    std::string text() const { return buf_.str(); }
private:
    std::ostringstream buf_;
    std::streambuf*    oldOut_;
    std::streambuf*    oldErr_;
};

// Figure out which table a statement touches and how the engine will access it.
struct Plan {
    std::string table;
    std::string kind;    // ddl | point | range | scan | insert | delete | meta
    std::string access;  // human-readable access path
    std::string lo, hi;
    bool        mutates = false;
};

Plan planFor(SqlEngine& engine, const std::string& sql) {
    Plan p;
    p.kind = "meta";
    try {
        SqlParser parser(sql);
        auto stmt = parser.parse();
        if (!stmt) return p;
        TableManager& tm = engine.getTableManager();
        switch (stmt->type) {
            case StatementType::CREATE_TABLE:
                p.table = static_cast<CreateTableStmt*>(stmt.get())->tableName;
                p.kind = "ddl"; p.mutates = true; p.access = "CREATE · new tree.db + schema.dat";
                break;
            case StatementType::DROP_TABLE:
                p.table = static_cast<DropTableStmt*>(stmt.get())->tableName;
                p.kind = "ddl"; p.mutates = true; p.access = "DROP · remove data/" + p.table;
                break;
            case StatementType::DESCRIBE_TABLE:
                p.table = static_cast<DescribeStmt*>(stmt.get())->tableName;
                break;
            case StatementType::PRINT_TREE:
                p.table = static_cast<PrintTreeStmt*>(stmt.get())->tableName;
                break;
            case StatementType::INSERT: {
                auto* s = static_cast<InsertStmt*>(stmt.get());
                p.table = s->tableName; p.kind = "insert"; p.mutates = true;
                p.access = "B+ tree insert · descend to leaf, split on overflow";
                TableSchema schema;
                if (!s->rows.empty() && tm.getTableSchema(s->tableName, schema)) {
                    int pk = schema.primaryKeyIndex;
                    const auto& row = s->rows.back();
                    if (s->columns.empty()) {
                        if (pk >= 0 && pk < (int)row.size()) p.lo = row[pk];
                    } else {
                        for (size_t c = 0; c < s->columns.size() && c < row.size(); c++)
                            if (schema.getColumnIndex(s->columns[c]) == pk) p.lo = row[c];
                    }
                }
                break;
            }
            case StatementType::SELECT: {
                auto* s = static_cast<SelectStmt*>(stmt.get());
                p.table = s->tableName;
                TableSchema schema;
                bool onPk = false;
                if (s->hasWhere && tm.getTableSchema(s->tableName, schema))
                    onPk = schema.getColumnIndex(s->where.column) == schema.primaryKeyIndex;
                if (onPk && s->where.op == "=") {
                    p.kind = "point"; p.lo = s->where.value1;
                    p.access = "INDEX POINT LOOKUP · root → leaf";
                } else if (onPk && s->where.op == "BETWEEN") {
                    p.kind = "range"; p.lo = s->where.value1; p.hi = s->where.value2;
                    p.access = "INDEX RANGE SCAN · descend, then follow leaf chain";
                } else {
                    p.kind = "scan";
                    p.access = s->hasWhere ? "FULL SCAN + FILTER · leaf chain, predicate on every row"
                                           : "FULL SCAN · leftmost leaf, then leaf chain";
                }
                break;
            }
            case StatementType::DELETE: {
                auto* s = static_cast<DeleteStmt*>(stmt.get());
                p.table = s->tableName; p.kind = "delete"; p.mutates = true;
                p.lo = s->where.value1;
                p.access = "B+ tree delete · borrow from sibling or merge on underflow";
                break;
            }
            default: break;
        }
    } catch (...) {
        // Parse errors are reported by SqlEngine::execute itself.
    }
    return p;
}

void execOne(SqlEngine& engine, const std::string& sql, Json& j) {
    Plan plan = planFor(engine, sql);
    TableManager& tm = engine.getTableManager();

    std::shared_ptr<ITable> before;
    if (!plan.table.empty() && plan.kind != "ddl") before = tm.getTable(plan.table);

    PoolStats s0;
    if (before) s0 = before->poolStats();

    // DELETE: trace the descent *before* the key disappears.
    TraceResult preTrace;
    bool havePreTrace = false;
    if (before && plan.kind == "delete" && !plan.lo.empty()) {
        preTrace = before->tracePoint(plan.lo);
        havePreTrace = true;
    }

    QueryResult r;
    std::string output;
    auto t0 = std::chrono::steady_clock::now();
    {
        CaptureStdio cap;
        r = engine.execute(sql);
        output = cap.text();
    }
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();

    std::shared_ptr<ITable> after;
    if (!plan.table.empty() && r.success) after = tm.getTable(plan.table);

    j.obj()
        .kv("sql", sql)
        .kv("success", r.success)
        .kv("message", r.message)
        .kv("elapsedMs", ms)
        .kv("output", output)
        .kv("table", plan.table)
        .kv("kind", plan.kind)
        .kv("access", plan.access)
        .kv("mutates", plan.mutates && r.success);

    j.key("headers").arr();
    for (const auto& h : r.headers) j.val(h);
    j.end();
    j.key("rows").arr();
    for (const auto& row : r.rows) {
        j.arr();
        for (const auto& c : row) j.val(c);
        j.end();
    }
    j.end();

    if (before && after && before == after) {
        j.key("io");
        writeStats(j, diff(s0, after->poolStats()));
    }

    j.key("trace");
    if (after && r.success) {
        if (plan.kind == "point")       writeTrace(j, after->tracePoint(plan.lo));
        else if (plan.kind == "range")  writeTrace(j, after->traceRange(plan.lo, plan.hi));
        else if (plan.kind == "scan")   writeTrace(j, after->traceFullScan());
        else if (plan.kind == "insert" && !plan.lo.empty()) writeTrace(j, after->tracePoint(plan.lo));
        else if (havePreTrace)          writeTrace(j, preTrace);
        else j.null();
    } else {
        j.null();
    }
    j.end();
}

std::shared_ptr<ITable> tableParam(SqlEngine& engine, const httplib::Request& req,
                                   httplib::Response& res) {
    std::string name = req.get_param_value("table");
    if (name.empty()) { sendError(res, "missing ?table="); return nullptr; }
    auto t = engine.getTableManager().getTable(name);
    if (!t) sendError(res, "ERROR 1146 (42S02): Table '" + name + "' doesn't exist", 404);
    return t;
}

const char* kindName(PageType t) {
    switch (t) {
        case PageType::LEAF: return "leaf";
        case PageType::INTERNAL: return "internal";
        case PageType::FREE: return "free";
        case PageType::HEADER: return "header";
    }
    return "unknown";
}

} // namespace

int main(int argc, char** argv) {
    int port = 8080;
    std::string host = "127.0.0.1";
    std::string webDir = "web/dist";
    for (int i = 1; i < argc; i++) {
        std::string a = argv[i];
        if (a == "--port" && i + 1 < argc) port = std::stoi(argv[++i]);
        else if (a == "--web" && i + 1 < argc) webDir = argv[++i];
        else if (a == "--host" && i + 1 < argc) host = argv[++i];
        else if (a == "-h" || a == "--help") {
            std::cout << "usage: btree_server [--port 8080] [--host 127.0.0.1] [--web web/dist]\n";
            return 0;
        }
    }

    SqlEngine engine("data");
    httplib::Server svr;

    svr.set_default_headers({{"Access-Control-Allow-Origin", "*"},
                             {"Access-Control-Allow-Headers", "Content-Type"}});
    svr.Options(R"(/api/.*)", [](const httplib::Request&, httplib::Response& res) { res.status = 204; });

    svr.Get("/api/health", [&](const httplib::Request&, httplib::Response& res) {
        Json j;
        j.obj().kv("ok", true).kv("engine", "B+ Tree Storage System").kv("pageSize", PAGE_SIZE).end();
        sendJson(res, j);
    });

    // Tables + schema + quick shape metrics
    svr.Get("/api/tables", [&](const httplib::Request&, httplib::Response& res) {
        std::lock_guard<std::mutex> lock(g_engineMutex);
        TableManager& tm = engine.getTableManager();
        Json j;
        j.obj().key("tables").arr();
        for (const auto& name : tm.listTables()) {
            auto t = tm.getTable(name);
            if (!t) continue;
            auto snap = t->snapshot();
            size_t rows = 0, leaves = 0;
            for (const auto& n : snap.nodes) if (n.isLeaf) { rows += n.keys.size(); leaves++; }
            j.obj()
                .kv("name", name)
                .kv("rows", (unsigned long long)rows)
                .kv("height", snap.height)
                .kv("pages", (unsigned long long)snap.nodes.size())
                .kv("leaves", (unsigned long long)leaves);
            j.key("schema");
            writeSchema(j, t->getSchema());
            j.key("layout");
            writeLayout(j, t->layout());
            j.end();
        }
        j.end().end();
        sendJson(res, j);
    });

    // Execute a SQL script (text/plain body; statements separated by ';')
    svr.Post("/api/exec", [&](const httplib::Request& req, httplib::Response& res) {
        std::lock_guard<std::mutex> lock(g_engineMutex);
        auto stmts = splitStatements(req.body);
        Json j;
        j.obj().key("results").arr();
        for (const auto& s : stmts) execOne(engine, s, j);
        j.end().end();
        sendJson(res, j);
    });

    // Full structural snapshot of a table's tree
    svr.Get("/api/tree", [&](const httplib::Request& req, httplib::Response& res) {
        std::lock_guard<std::mutex> lock(g_engineMutex);
        auto t = tableParam(engine, req, res);
        if (!t) return;
        Json j;
        j.obj().key("snapshot");
        writeSnapshot(j, t->snapshot());
        j.key("layout");
        writeLayout(j, t->layout());
        j.key("schema");
        writeSchema(j, t->getSchema());
        j.key("stats");
        writeStats(j, t->poolStats());
        j.end();
        sendJson(res, j);
    });

    // Replay a lookup without executing a query: ?table=&lo=&hi=&mode=point|range|scan
    svr.Get("/api/trace", [&](const httplib::Request& req, httplib::Response& res) {
        std::lock_guard<std::mutex> lock(g_engineMutex);
        auto t = tableParam(engine, req, res);
        if (!t) return;
        std::string mode = req.get_param_value("mode");
        std::string lo = req.get_param_value("lo"), hi = req.get_param_value("hi");
        TraceResult tr = mode == "range" ? t->traceRange(lo, hi)
                       : mode == "scan"  ? t->traceFullScan()
                                         : t->tracePoint(lo);
        Json j;
        writeTrace(j, tr);
        sendJson(res, j);
    });

    // Raw page bytes + decoded view: ?table=&id=
    svr.Get("/api/page", [&](const httplib::Request& req, httplib::Response& res) {
        std::lock_guard<std::mutex> lock(g_engineMutex);
        auto t = tableParam(engine, req, res);
        if (!t) return;
        page_id_t id;
        try { id = std::stoi(req.get_param_value("id")); } catch (...) { sendError(res, "bad ?id="); return; }
        std::vector<char> buf;
        if (!t->peekPage(id, buf)) { sendError(res, "page out of range", 404); return; }

        static const char* hex = "0123456789abcdef";
        std::string hexStr;
        hexStr.reserve(PAGE_SIZE * 2);
        for (char c : buf) {
            auto b = static_cast<unsigned char>(c);
            hexStr += hex[b >> 4];
            hexStr += hex[b & 15];
        }

        const PageHeader* hdr = reinterpret_cast<const PageHeader*>(buf.data());
        Json j;
        j.obj().kv("id", id).kv("hex", hexStr);
        if (id == 0) {
            const HeaderPageData* hp = reinterpret_cast<const HeaderPageData*>(buf.data());
            j.kv("kind", "header")
             .key("header").obj()
                .kv("magic", (unsigned)hp->magic)
                .kv("rootPageId", hp->rootPageId)
                .kv("freeListHead", hp->freeListHead)
                .kv("numPages", hp->numPages)
             .end();
        } else {
            // A freed page's first 4 bytes are the next-free link; detect via disk map.
            bool isFree = false;
            for (const auto& p : t->diskInfo().pages)
                if (p.pageId == id && p.kind == "free") isFree = true;
            j.kv("kind", isFree ? "free" : kindName(hdr->pageType))
             .key("header").obj()
                .kv("pageId", hdr->pageId)
                .kv("parentPageId", hdr->parentPageId)
                .kv("pageType", (int)hdr->pageType)
                .kv("numKeys", (int)hdr->numKeys)
             .end();
            if (!isFree && hdr->pageType == PageType::LEAF) {
                j.key("rows").arr();
                for (const auto& row : t->decodeLeaf(id)) {
                    j.arr();
                    for (const auto& c : row) j.val(c);
                    j.end();
                }
                j.end();
            }
        }
        j.end();
        sendJson(res, j);
    });

    // Integrity check of every B+ tree invariant
    svr.Get("/api/validate", [&](const httplib::Request& req, httplib::Response& res) {
        std::lock_guard<std::mutex> lock(g_engineMutex);
        auto t = tableParam(engine, req, res);
        if (!t) return;
        auto t0 = std::chrono::steady_clock::now();
        ValidationReport r = t->validate();
        double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
        Json j;
        j.obj()
            .kv("ok", r.ok)
            .kv("elapsedMs", ms)
            .kv("pagesVisited", r.pagesVisited)
            .kv("leaves", r.leaves)
            .kv("height", r.height)
            .kv("keys", (unsigned long long)r.keys)
            .kv("numPages", r.numPages)
            .key("checks").arr();
        for (const auto& c : r.checks) {
            j.obj().kv("id", c.id).kv("label", c.label).kv("description", c.description)
                .kv("errors", c.errors).kv("warnings", c.warnings).end();
        }
        j.end().key("issues").arr();
        size_t shown = 0;
        for (const auto& i : r.issues) {
            if (++shown > 500) break;
            j.obj().kv("check", i.check).kv("severity", i.severity).kv("pageId", i.pageId)
                .kv("detail", i.detail).end();
        }
        j.end().kv("truncated", r.issues.size() > 500).end();
        sendJson(res, j);
    });

    // Fault injection (demo for the integrity checker). Deliberately damages
    // one page through the buffer pool: ?table=&kind=swap-keys|break-link|bad-parent|leak-page
    svr.Post("/api/fault", [&](const httplib::Request& req, httplib::Response& res) {
        std::lock_guard<std::mutex> lock(g_engineMutex);
        auto t = tableParam(engine, req, res);
        if (!t) return;
        std::string kind = req.get_param_value("kind");
        TreeSnapshot snap = t->snapshot();
        PageLayout L = t->layout();
        std::vector<const NodeInfo*> leaves, nonRoot;
        for (const auto& n : snap.nodes) {
            if (n.isLeaf) leaves.push_back(&n);
            if (n.pageId != snap.root) nonRoot.push_back(&n);
        }
        auto pick = [](std::vector<const NodeInfo*>& v) { return v[v.size() / 2]; };
        page_id_t target = INVALID_PAGE;
        std::string what;
        try {
            if (kind == "swap-keys") {
                std::vector<const NodeInfo*> c;
                for (auto* n : leaves) if (n->keys.size() >= 2) c.push_back(n);
                if (c.empty()) { sendError(res, "need a leaf with at least 2 keys"); return; }
                const NodeInfo* n = pick(c);
                std::vector<char> buf;
                t->peekPage(n->pageId, buf);
                int ks = L.leaf.keySize, off = L.leaf.keysOffset;
                std::vector<char> swapped(buf.begin() + off, buf.begin() + off + 2 * ks);
                std::rotate(swapped.begin(), swapped.begin() + ks, swapped.end());
                t->pokePage(n->pageId, off, swapped);
                target = n->pageId;
                what = "Swapped keys[0] and keys[1] (" + n->keys[0] + " <-> " + n->keys[1] + ") in leaf #" + std::to_string(target);
            } else if (kind == "break-link") {
                if (leaves.size() < 3) { sendError(res, "need at least 3 leaves"); return; }
                const NodeInfo* n = leaves[leaves.size() / 2];
                page_id_t skipTo = leaves.back()->pageId;
                std::vector<char> b(4);
                std::memcpy(b.data(), &skipTo, 4);
                t->pokePage(n->pageId, L.leaf.nextOffset, b);
                target = n->pageId;
                what = "Pointed leaf #" + std::to_string(target) + ".next at #" + std::to_string(skipTo) + ", skipping part of the chain";
            } else if (kind == "bad-parent") {
                if (nonRoot.empty()) { sendError(res, "tree has only a root page"); return; }
                const NodeInfo* n = pick(nonRoot);
                page_id_t bogus = n->pageId;  // a page claiming to be its own parent
                std::vector<char> b(4);
                std::memcpy(b.data(), &bogus, 4);
                t->pokePage(n->pageId, 4, b);
                target = n->pageId;
                what = "Set parentPageId of #" + std::to_string(target) + " to itself";
            } else if (kind == "leak-page") {
                target = t->leakPage();
                what = "Allocated page #" + std::to_string(target) + " and never linked it into the tree";
            } else {
                sendError(res, "unknown fault kind");
                return;
            }
        } catch (const std::exception& e) {
            sendError(res, e.what(), 500);
            return;
        }
        Json j;
        j.obj().kv("ok", true).kv("pageId", target).kv("description", what).end();
        sendJson(res, j);
    });

    // Page-by-page map of tree.db
    svr.Get("/api/disk", [&](const httplib::Request& req, httplib::Response& res) {
        std::lock_guard<std::mutex> lock(g_engineMutex);
        auto t = tableParam(engine, req, res);
        if (!t) return;
        DiskInfo d = t->diskInfo();
        Json j;
        j.obj()
            .kv("numPages", d.numPages)
            .kv("root", d.root)
            .kv("freeListHead", d.freeListHead)
            .kv("fileBytes", (unsigned long long)d.fileBytes)
            .key("pages").arr();
        for (const auto& p : d.pages) {
            j.obj().kv("id", p.pageId).kv("kind", p.kind).kv("numKeys", p.numKeys)
                .kv("nextFree", p.nextFree).end();
        }
        j.end().end();
        sendJson(res, j);
    });

    // Buffer pool frames + counters
    svr.Get("/api/pool", [&](const httplib::Request& req, httplib::Response& res) {
        std::lock_guard<std::mutex> lock(g_engineMutex);
        auto t = tableParam(engine, req, res);
        if (!t) return;
        Json j;
        j.obj().kv("size", t->poolSize()).key("stats");
        writeStats(j, t->poolStats());
        j.key("frames").arr();
        for (const auto& f : t->frames()) {
            j.obj().kv("frame", f.frame).kv("pageId", f.pageId).kv("pinCount", f.pinCount)
                .kv("dirty", f.dirty).kv("lruRank", f.lruRank).end();
        }
        j.end().end();
        sendJson(res, j);
    });

    // Static frontend (production build)
    if (std::filesystem::exists(webDir)) {
        svr.set_mount_point("/", webDir);
        // SPA fallback
        svr.set_error_handler([webDir](const httplib::Request& req, httplib::Response& res) {
            if (res.status == 404 && req.path.rfind("/api/", 0) != 0) {
                std::ifstream f(webDir + "/index.html");
                std::stringstream ss;
                ss << f.rdbuf();
                res.status = 200;
                res.set_content(ss.str(), "text/html");
            }
        });
    } else {
        std::cerr << "note: '" << webDir << "' not found — serving API only "
                  << "(run `npm run build` in web/, or use `npm run dev`).\n";
    }

    std::cout << "\n  B+ Tree Storage System — visualiser\n"
              << "  → http://localhost:" << port << "\n"
              << "  data dir: " << std::filesystem::absolute("data").string() << "\n\n";
    if (!svr.listen(host, port)) {
        std::cerr << "failed to bind port " << port << "\n";
        return 1;
    }
    return 0;
}
