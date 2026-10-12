#include "sql_engine.h"
#include <replxx.hxx>
#include <iostream>
#include <string>
#include <sstream>
#include <vector>
#include <set>
#include <algorithm>
#include <cctype>
#include <unistd.h>

using Replxx = replxx::Replxx;

static const std::vector<std::string> SQL_KEYWORDS = {
    "SELECT", "FROM", "WHERE", "INSERT", "INTO", "VALUES",
    "CREATE", "TABLE", "DROP", "SHOW", "TABLES", "DESCRIBE",
    "DESC", "EXPLAIN", "DELETE", "AND", "OR", "BETWEEN",
    "INT", "BIGINT", "FLOAT", "DOUBLE", "VARCHAR", "PRIMARY",
    "KEY", "AUTO_INCREMENT", "NOT", "NULL", "IF", "EXISTS",
    "PRINT", "TREE", "HELP", "EXIT", "QUIT"
};

inline std::string trimString(const std::string& str) {
    size_t first = str.find_first_not_of(" \t\r\n");
    if (first == std::string::npos) return "";
    size_t last = str.find_last_not_of(" \t\r\n");
    return str.substr(first, last - first + 1);
}

void printWelcome() {
    std::cout << "Welcome to the B-Tree Storage System MySQL monitor.  Commands end with ; or \\g.\n"
              << "Server version: 8.0-BTree (Persistent 4KB Page Engine)\n\n"
              << "Copyright (c) 2026 B-Tree Storage System Project.\n\n"
              << "Type 'help;' or '\\h' for help. Type 'exit;' or 'quit;' to exit.\n\n";
}

void executeScript(SqlEngine& engine, const std::string& input) {
    std::string current;
    bool inQuote = false;
    char quoteChar = 0;

    for (size_t i = 0; i < input.size(); i++) {
        char c = input[i];
        if ((c == '\'' || c == '"') && (i == 0 || input[i - 1] != '\\')) {
            if (!inQuote) {
                inQuote = true;
                quoteChar = c;
            } else if (quoteChar == c) {
                inQuote = false;
            }
        }

        if (c == ';' && !inQuote) {
            std::string trimmed = trimString(current);
            if (!trimmed.empty()) {
                QueryResult res = engine.execute(trimmed);
                std::cout << res.formatAsciiGrid();
            }
            current.clear();
        } else {
            current += c;
        }
    }

    std::string trimmed = trimString(current);
    if (!trimmed.empty()) {
        QueryResult res = engine.execute(trimmed);
        std::cout << res.formatAsciiGrid();
    }
}

// Syntax highlighter callback
void sqlHighlighter(const std::string& input, Replxx::colors_t& colors) {
    size_t n = input.size();
    if (colors.size() < n) {
        colors.resize(n, Replxx::Color::DEFAULT);
    }

    size_t i = 0;
    while (i < n) {
        char c = input[i];

        // Whitespace
        if (std::isspace(static_cast<unsigned char>(c))) {
            colors[i] = Replxx::Color::DEFAULT;
            i++;
            continue;
        }

        // Strings '...' or "..."
        if (c == '\'' || c == '"') {
            char quote = c;
            colors[i] = Replxx::Color::BRIGHTGREEN;
            i++;
            while (i < n) {
                colors[i] = Replxx::Color::BRIGHTGREEN;
                if (input[i] == '\\' && i + 1 < n) {
                    i++;
                    colors[i] = Replxx::Color::BRIGHTGREEN;
                } else if (input[i] == quote) {
                    i++;
                    break;
                }
                i++;
            }
            continue;
        }

        // Backtick identifiers `...`
        if (c == '`') {
            colors[i] = Replxx::Color::BRIGHTCYAN;
            i++;
            while (i < n) {
                colors[i] = Replxx::Color::BRIGHTCYAN;
                if (input[i] == '`') {
                    i++;
                    break;
                }
                i++;
            }
            continue;
        }

        // Numbers: digits or negative number
        if (std::isdigit(static_cast<unsigned char>(c)) ||
            (c == '-' && i + 1 < n && std::isdigit(static_cast<unsigned char>(input[i + 1])))) {
            while (i < n && (std::isdigit(static_cast<unsigned char>(input[i])) || input[i] == '.' || input[i] == '-')) {
                colors[i] = Replxx::Color::YELLOW;
                i++;
            }
            continue;
        }

        // Symbols / Operators
        if (c == '=' || c == '<' || c == '>' || c == '!' || c == '*' || c == ',' || c == ';' || c == '(' || c == ')') {
            colors[i] = Replxx::Color::BRIGHTMAGENTA;
            i++;
            continue;
        }

        // Words / Identifiers / Keywords
        if (std::isalpha(static_cast<unsigned char>(c)) || c == '_' || c == '\\') {
            size_t start = i;
            while (i < n && (std::isalnum(static_cast<unsigned char>(input[i])) || input[i] == '_' || input[i] == '\\')) {
                i++;
            }
            std::string word = input.substr(start, i - start);
            std::string upperWord = word;
            std::transform(upperWord.begin(), upperWord.end(), upperWord.begin(), ::toupper);

            bool isKeyword = false;
            for (const auto& kw : SQL_KEYWORDS) {
                if (upperWord == kw) {
                    isKeyword = true;
                    break;
                }
            }

            Replxx::Color col = isKeyword ? Replxx::Color::BRIGHTCYAN : Replxx::Color::DEFAULT;
            for (size_t k = start; k < i; k++) {
                colors[k] = col;
            }
            continue;
        }

        colors[i] = Replxx::Color::DEFAULT;
        i++;
    }
}

// Helper to inspect the context before cursor
struct CompletionContext {
    std::string prefix;
    std::string prevTokenUpper;
    std::string secondPrevTokenUpper;
    std::string tableNameInQuery;
    bool expectsTable = false;
    bool expectsColumn = false;
    bool isStartOfStatement = false;
};

CompletionContext analyzeContext(const std::string& input, const std::string& statementBuffer, SqlEngine& engine) {
    CompletionContext ctx;

    // Combine any previous multiline buffer with the current input line
    std::string fullInput = statementBuffer.empty() ? input : (statementBuffer + " " + input);

    // 1. Extract prefix (word under cursor at end of input)
    size_t prefixLen = 0;
    while (prefixLen < input.size()) {
        char c = input[input.size() - 1 - prefixLen];
        if (std::isalnum(static_cast<unsigned char>(c)) || c == '_' || c == '\\') {
            prefixLen++;
        } else {
            break;
        }
    }
    ctx.prefix = input.substr(input.size() - prefixLen);

    // 2. Tokenize fullInput up to (fullInput.size() - prefixLen)
    size_t textBeforePrefixLen = fullInput.size() - prefixLen;
    std::string textBefore = fullInput.substr(0, textBeforePrefixLen);

    std::vector<std::string> prevTokens;
    size_t i = 0;
    while (i < textBefore.size()) {
        char c = textBefore[i];
        if (std::isspace(static_cast<unsigned char>(c))) {
            i++;
            continue;
        }
        if (c == '\'' || c == '"') {
            char quote = c;
            i++;
            while (i < textBefore.size() && textBefore[i] != quote) {
                if (textBefore[i] == '\\' && i + 1 < textBefore.size()) i++;
                i++;
            }
            if (i < textBefore.size()) i++;
            prevTokens.push_back("'str'");
            continue;
        }
        if (c == ';' || c == '(' || c == ')' || c == ',' || c == '=') {
            prevTokens.push_back(std::string(1, c));
            i++;
            continue;
        }
        if (std::isalnum(static_cast<unsigned char>(c)) || c == '_' || c == '\\') {
            size_t start = i;
            while (i < textBefore.size() && (std::isalnum(static_cast<unsigned char>(textBefore[i])) || textBefore[i] == '_' || textBefore[i] == '\\')) {
                i++;
            }
            prevTokens.push_back(textBefore.substr(start, i - start));
            continue;
        }
        i++;
    }

    if (!prevTokens.empty()) {
        ctx.prevTokenUpper = prevTokens.back();
        std::transform(ctx.prevTokenUpper.begin(), ctx.prevTokenUpper.end(), ctx.prevTokenUpper.begin(), ::toupper);

        if (prevTokens.size() >= 2) {
            ctx.secondPrevTokenUpper = prevTokens[prevTokens.size() - 2];
            std::transform(ctx.secondPrevTokenUpper.begin(), ctx.secondPrevTokenUpper.end(), ctx.secondPrevTokenUpper.begin(), ::toupper);
        }
    } else {
        ctx.isStartOfStatement = true;
    }

    if (ctx.prevTokenUpper == ";") {
        ctx.isStartOfStatement = true;
    }

    // Determine what is expected based on preceding tokens
    if (ctx.prevTokenUpper == "FROM" || ctx.prevTokenUpper == "INTO" ||
        ctx.prevTokenUpper == "UPDATE" || ctx.prevTokenUpper == "DESCRIBE" ||
        ctx.prevTokenUpper == "DESC" || ctx.prevTokenUpper == "EXPLAIN" ||
        (ctx.secondPrevTokenUpper == "TABLE" && ctx.prevTokenUpper != "EXISTS") ||
        (ctx.secondPrevTokenUpper == "DROP" && ctx.prevTokenUpper == "TABLE") ||
        (ctx.secondPrevTokenUpper == "TRUNCATE" && ctx.prevTokenUpper == "TABLE")) {
        ctx.expectsTable = true;
    } else if (ctx.prevTokenUpper == "WHERE" || ctx.prevTokenUpper == "AND" ||
               ctx.prevTokenUpper == "OR" || ctx.prevTokenUpper == "SELECT" ||
               ctx.prevTokenUpper == "SET" || ctx.prevTokenUpper == "BY") {
        ctx.expectsColumn = true;
    }

    // Look back to see if we can deduce which table is being queried (e.g. SELECT ... FROM tbl WHERE ...)
    for (size_t k = 0; k < prevTokens.size(); k++) {
        std::string tok = prevTokens[k];
        std::transform(tok.begin(), tok.end(), tok.begin(), ::toupper);
        if (tok == "FROM" || tok == "INTO" || tok == "UPDATE" || tok == "DESCRIBE" || tok == "DESC") {
            if (k + 1 < prevTokens.size()) {
                ctx.tableNameInQuery = prevTokens[k + 1];
            }
        }
    }

    return ctx;
}

// Auto-complete callback
Replxx::completions_t sqlCompletion(SqlEngine& engine, const std::string& statementBuffer, const std::string& input, int& contextLen) {
    Replxx::completions_t completions;
    CompletionContext ctx = analyzeContext(input, statementBuffer, engine);

    std::string upperPrefix = ctx.prefix;
    std::transform(upperPrefix.begin(), upperPrefix.end(), upperPrefix.begin(), ::toupper);

    std::vector<std::string> candidates;

    // Helper to check match
    auto matches = [&](const std::string& candidate) {
        if (ctx.prefix.empty()) return true;
        std::string candUpper = candidate;
        std::transform(candUpper.begin(), candUpper.end(), candUpper.begin(), ::toupper);
        return candUpper.rfind(upperPrefix, 0) == 0;
    };

    if (ctx.expectsTable) {
        // Specifically expecting a table name!
        try {
            auto tables = engine.getTableManager().listTables();
            for (const auto& tbl : tables) {
                if (matches(tbl)) {
                    candidates.push_back(tbl);
                }
            }
        } catch (...) {}
    } else if (ctx.isStartOfStatement) {
        // Top-level statement keywords
        const std::vector<std::string> START_KEYWORDS = {
            "SELECT", "INSERT INTO", "CREATE TABLE", "DROP TABLE",
            "SHOW TABLES", "DESCRIBE", "DELETE FROM", "PRINT TREE",
            "HELP", "EXIT", "QUIT"
        };
        for (const auto& kw : START_KEYWORDS) {
            if (matches(kw)) {
                candidates.push_back(kw);
            }
        }
    } else if (ctx.expectsColumn) {
        // Columns for active table first
        try {
            if (!ctx.tableNameInQuery.empty()) {
                TableSchema schema;
                if (engine.getTableManager().getTableSchema(ctx.tableNameInQuery, schema)) {
                    for (const auto& col : schema.columns) {
                        if (matches(col.name)) {
                            candidates.push_back(col.name);
                        }
                    }
                }
            } else {
                // All columns from all tables if table not determined yet
                auto tables = engine.getTableManager().listTables();
                for (const auto& tbl : tables) {
                    TableSchema schema;
                    if (engine.getTableManager().getTableSchema(tbl, schema)) {
                        for (const auto& col : schema.columns) {
                            if (matches(col.name)) {
                                candidates.push_back(col.name);
                            }
                        }
                    }
                }
            }
        } catch (...) {}

        // Plus logical keywords like BETWEEN, NOT NULL, AND, OR
        const std::vector<std::string> CLAUSE_KEYWORDS = {"AND", "OR", "BETWEEN", "IS NULL", "NOT NULL"};
        for (const auto& kw : CLAUSE_KEYWORDS) {
            if (matches(kw)) {
                candidates.push_back(kw);
            }
        }
    } else {
        // General completion: tables, columns, and keywords
        try {
            auto tables = engine.getTableManager().listTables();
            for (const auto& tbl : tables) {
                if (matches(tbl)) {
                    candidates.push_back(tbl);
                }
            }
            for (const auto& tbl : tables) {
                TableSchema schema;
                if (engine.getTableManager().getTableSchema(tbl, schema)) {
                    for (const auto& col : schema.columns) {
                        if (matches(col.name)) {
                            candidates.push_back(col.name);
                        }
                    }
                }
            }
        } catch (...) {}

        for (const auto& kw : SQL_KEYWORDS) {
            if (matches(kw)) {
                candidates.push_back(kw);
            }
        }
    }

    // Deduplicate
    std::sort(candidates.begin(), candidates.end());
    candidates.erase(std::unique(candidates.begin(), candidates.end()), candidates.end());

    contextLen = static_cast<int>(ctx.prefix.size());
    for (const auto& cand : candidates) {
        completions.emplace_back(cand);
    }

    return completions;
}

// Auto-suggest hints callback (gray inline suggestions)
Replxx::hints_t sqlHints(SqlEngine& engine, const std::string& statementBuffer, const std::string& input, int& contextLen, Replxx::Color& color) {
    Replxx::hints_t hints;
    color = Replxx::Color::GRAY;

    if (input.empty()) return hints;

    CompletionContext ctx = analyzeContext(input, statementBuffer, engine);
    if (ctx.prefix.empty()) return hints;

    std::string upperPrefix = ctx.prefix;
    std::transform(upperPrefix.begin(), upperPrefix.end(), upperPrefix.begin(), ::toupper);

    if (ctx.expectsTable) {
        try {
            auto tables = engine.getTableManager().listTables();
            for (const auto& tbl : tables) {
                std::string tblUpper = tbl;
                std::transform(tblUpper.begin(), tblUpper.end(), tblUpper.begin(), ::toupper);
                if (tblUpper.rfind(upperPrefix, 0) == 0 && tbl.size() > ctx.prefix.size()) {
                    hints.push_back(tbl.substr(ctx.prefix.size()));
                    contextLen = static_cast<int>(ctx.prefix.size());
                    return hints;
                }
            }
        } catch (...) {}
    } else {
        // Keyword hint
        for (const auto& kw : SQL_KEYWORDS) {
            if (kw.rfind(upperPrefix, 0) == 0 && kw.size() > ctx.prefix.size()) {
                hints.push_back(kw.substr(ctx.prefix.size()));
                contextLen = static_cast<int>(ctx.prefix.size());
                return hints;
            }
        }
    }

    return hints;
}

int main(int argc, char* argv[]) {
    SqlEngine engine("data");

    // Support -e "SQL statement 1; SQL statement 2; ..."
    if (argc >= 3 && std::string(argv[1]) == "-e") {
        std::string query;
        for (int i = 2; i < argc; i++) {
            if (i > 2) query += " ";
            query += argv[i];
        }
        executeScript(engine, query);
        return 0;
    }

    bool isInteractive = isatty(fileno(stdin));
    if (isInteractive) {
        printWelcome();
    }

    // Configure replxx for interactive mode
    Replxx rx;
    std::string statementBuffer;

    rx.set_highlighter_callback(sqlHighlighter);
    rx.set_completion_callback([&engine, &statementBuffer](const std::string& input, int& contextLen) {
        return sqlCompletion(engine, statementBuffer, input, contextLen);
    });
    rx.set_hint_callback([&engine, &statementBuffer](const std::string& input, int& contextLen, Replxx::Color& color) {
        return sqlHints(engine, statementBuffer, input, contextLen, color);
    });

    rx.set_word_break_characters(" \t\n\r,;=()<>!");
    rx.set_completion_count_cutoff(128);
    rx.set_double_tab_completion(false);
    rx.set_complete_on_empty(true);

    std::string historyFile = "data/.mysql_history";
    rx.history_load(historyFile);

    while (true) {
        std::string prompt;
        if (isInteractive) {
            if (statementBuffer.empty()) {
                prompt = "mysql> ";
            } else {
                prompt = "    -> ";
            }
        }

        const char* inputLine = nullptr;
        std::string line;

        if (isInteractive) {
            inputLine = rx.input(prompt);
            if (!inputLine) {
                break; // EOF / Ctrl+D
            }
            line = inputLine;
        } else {
            if (!std::getline(std::cin, line)) {
                break; // EOF
            }
        }

        std::string trimmed = trimString(line);
        if (trimmed.empty()) continue;

        if (isInteractive) {
            rx.history_add(line);
        }

        if (trimmed == "\\c") {
            statementBuffer.clear();
            continue;
        }

        if (!statementBuffer.empty()) {
            statementBuffer += " ";
        }
        statementBuffer += trimmed;

        // Check if statement ends with semicolon or \g or exit/quit
        std::string upperBuf = statementBuffer;
        std::transform(upperBuf.begin(), upperBuf.end(), upperBuf.begin(), ::toupper);

        if (statementBuffer.back() == ';' ||
            upperBuf == "EXIT" || upperBuf == "QUIT" || upperBuf == "\\Q" || upperBuf == "\\H" || upperBuf == "HELP") {

            QueryResult res = engine.execute(statementBuffer);
            statementBuffer.clear();

            if (res.isExit) {
                if (isInteractive) std::cout << "Bye\n";
                break;
            }

            std::cout << res.formatAsciiGrid();
        }
    }

    if (isInteractive) {
        rx.history_save(historyFile);
    }

    return 0;
}
