#ifndef BTREE_SERVER_JSON_H
#define BTREE_SERVER_JSON_H

// Minimal streaming JSON writer — just enough for the visualiser API.
//   Json j; j.obj().kv("a", 1).key("b").arr().val("x").end().end();

#include <cstdint>
#include <cstdio>
#include <string>
#include <vector>

class Json {
public:
    Json& obj() { open('{'); return *this; }
    Json& arr() { open('['); return *this; }
    Json& end() {
        out_ += frames_.back().close;
        frames_.pop_back();
        return *this;
    }

    Json& key(const std::string& k) {
        sep();
        str(k);
        out_ += ':';
        afterKey_ = true;
        return *this;
    }

    Json& val(const std::string& s) { sep(); str(s); return *this; }
    Json& val(const char* s)        { return val(std::string(s)); }
    Json& val(bool b)               { sep(); out_ += b ? "true" : "false"; return *this; }
    Json& val(int v)                { sep(); out_ += std::to_string(v); return *this; }
    Json& val(long v)               { sep(); out_ += std::to_string(v); return *this; }
    Json& val(long long v)          { sep(); out_ += std::to_string(v); return *this; }
    Json& val(unsigned v)           { sep(); out_ += std::to_string(v); return *this; }
    Json& val(unsigned long v)      { sep(); out_ += std::to_string(v); return *this; }
    Json& val(unsigned long long v) { sep(); out_ += std::to_string(v); return *this; }
    Json& val(double v) {
        sep();
        char buf[64];
        std::snprintf(buf, sizeof buf, "%.6g", v);
        out_ += buf;
        return *this;
    }
    Json& null() { sep(); out_ += "null"; return *this; }

    template<typename T>
    Json& kv(const std::string& k, const T& v) { key(k); return val(v); }

    const std::string& dump() const { return out_; }

private:
    struct Frame { char close; bool first; };
    std::string        out_;
    std::vector<Frame> frames_;
    bool               afterKey_ = false;

    void open(char c) {
        sep();
        out_ += c;
        frames_.push_back({c == '{' ? '}' : ']', true});
    }

    void sep() {
        if (afterKey_) { afterKey_ = false; return; }
        if (frames_.empty()) return;
        if (!frames_.back().first) out_ += ',';
        frames_.back().first = false;
    }

    void str(const std::string& s) {
        out_ += '"';
        for (size_t i = 0; i < s.size(); i++) {
            unsigned char c = static_cast<unsigned char>(s[i]);
            if (c >= 0x80) {
                // Pass through well-formed UTF-8; escape stray bytes.
                int len = (c >> 5) == 0x6 ? 2 : (c >> 4) == 0xE ? 3 : (c >> 3) == 0x1E ? 4 : 0;
                bool ok = len > 0 && i + len <= s.size();
                for (int j = 1; ok && j < len; j++)
                    ok = (static_cast<unsigned char>(s[i + j]) >> 6) == 0x2;
                if (ok) { out_.append(s, i, len); i += len - 1; continue; }
            }
            switch (c) {
                case '"':  out_ += "\\\""; break;
                case '\\': out_ += "\\\\"; break;
                case '\n': out_ += "\\n";  break;
                case '\r': out_ += "\\r";  break;
                case '\t': out_ += "\\t";  break;
                default:
                    if (c < 0x20 || c >= 0x80) {
                        char buf[8];
                        std::snprintf(buf, sizeof buf, "\\u%04x", c);
                        out_ += buf;
                    } else {
                        out_ += static_cast<char>(c);
                    }
            }
        }
        out_ += '"';
    }
};

#endif
