# B+ Tree Storage System

A disk-persistent B+ tree storage engine in C++20 (4 KiB pages, LRU buffer pool, free-list page allocation) with a MySQL-style SQL layer, plus a **web visualiser** that opens the live engine up: every page you see is read from `tree.db` by the C++ code.

![Point lookup traced through the real engine](docs/screenshots/tree-trace.jpg)

## Quick start (visualiser)

```sh
# 1. backend: HTTP/JSON API over the same SqlEngine the CLI uses
./server/build.sh                      # or: cmake -S . -B build && cmake --build build --target btree_server

# 2. frontend (once): Node 18+
cd web && npm install && npm run build && cd ..

# 3. run from the repo root; tables live in ./data exactly like mysql_cli
./build/btree_server                   # → http://localhost:8080
```

For frontend development, run `./build/btree_server` and `cd web && npm run dev` (Vite on :5173 proxies `/api` to :8080).

## What the visualiser shows

| View | What it's for |
| --- | --- |
| **Tree** | The real page graph: internal pages, leaves, child pointers and the leaf chain. Each query animates its **access path** (descent, key comparisons, chosen child pointer, leaf hit or insertion point, range walk along `next`). After inserts and deletes, the tree re-lays itself out: new pages slide out of the page they split from, and freed pages fade out. Quick-ops bar: find, insert, delete, range, and a **RAM** toggle that badges pages resident in the buffer pool. |
| **Page inspector** | Click any page: decoded `PageHeader`, sibling links, occupancy vs. min/max, decoded rows (leaf) or routing ranges (internal), a 64×64 **byte map** of the 4096 bytes coloured by region, and a hex dump that names the field under the cursor. |
| **Disk** | `tree.db` page by page in file order: header, internal, leaf (height = fill), free pages and the free-list chain, leaked pages. |
| **Buffer pool** | All 64 frames, with resident page, dirty bit and LRU recency. Also hit ratio, misses, evictions, disk R/W, and per-statement access history. |
| **Integrity** | A full structural check of the tree (see below), plus **fault injection** to prove it catches corruption. |
| **Lab** | An in-browser model of the *same* algorithm at fan-out 3–6, with step-by-step narration, highlighted pseudocode and a timeline scrubber for splits, borrows, merges and root growth and collapse. |
| **Console** | SQL editor (schema-aware autocomplete, ⌘/Ctrl+Enter). Each result shows the access path and the buffer-pool I/O it caused: hits, misses, writes, evictions, pages allocated and freed. |

![Lab: merge after delete](docs/screenshots/lab-merge.jpg)

### Integrity checker

`BPlusTree::validate()` walks every reachable page (read-only, via `peekPage`) and verifies:

- **Page structure**: every pointer is in range, names its own id, and has a valid type
- **No shared pages**: no page is reachable twice (no cycles)
- **Sorted keys**: keys within a page are strictly increasing
- **Separator bounds**: keys in child *i* lie in `[sep[i-1], sep[i])`
- **Balanced height**: all leaves are at the same depth
- **Parent links**: `parentPageId` matches the referencing page
- **Occupancy**: no page is over capacity, and non-root pages are at least half full (warning)
- **Leaf chain**: `prev`/`next` visit every leaf exactly once, in key order
- **Free list**: free pages aren't in the tree, and there are no leaked pages

The Integrity tab can deliberately corrupt a table (swap keys, break a leaf link, corrupt a parent pointer, leak a page) to show each check firing. Use a scratch table for this.

![Integrity check](docs/screenshots/integrity.jpg)
![Disk map + page inspector](docs/screenshots/disk-inspector.jpg)

## Engine changes for the visualiser

All of these are additive. Existing behaviour and on-disk format are unchanged, and `test_sql` still passes.

- `include/inspect.h`: snapshot, trace, layout, I/O-stats and validation report types.
- `PageManager`: hit/miss/eviction counters, `DiskManager` read/write/alloc/dealloc counters, `peekPage()` (copy a page **without** pinning, touching LRU or counters), `frames()`.
- `BPlusTree`: `snapshot()`, `trace()` / `traceFullScan()` (replay `findLeaf`/`search`/`scan` and record each page and comparison), `validate()`, `layout()`, and `pokePage()` / `leakPage()` (used only by fault injection).
- `ITable` / `SqlTable`: forward the above per table, plus `decodeLeaf()` and `diskInfo()`.
- `server/btree_server.cpp`: [cpp-httplib](https://github.com/yhirose/cpp-httplib) (vendored, MIT) API:
  `POST /api/exec`, `GET /api/tables | tree | page | disk | pool | trace | validate`, `POST /api/fault`.
- `CMakeLists.txt`: new `btree_server` target. `mysql_cli` is skipped with a message (instead of failing the whole build) when `replxx` isn't installed.

## CLI

The original REPL is unchanged:

```sh
cmake -S . -B build && cmake --build build --target mysql_cli   # needs replxx
./build/mysql_cli
```

Supported SQL: `CREATE TABLE`, `DROP TABLE`, `SHOW TABLES`, `DESCRIBE`, `INSERT … VALUES (…),(…)`, `SELECT … [WHERE pk = v | pk BETWEEN a AND b | col <op> v]`, `DELETE … WHERE pk = v`, `PRINT TREE`, `HELP`.
