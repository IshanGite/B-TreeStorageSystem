#ifndef INSPECT_H
#define INSPECT_H

// ─────────────────────────────────────────────────────────────────────────────
// Read-only introspection types used by the web visualiser (server/).
//
// Nothing in here changes how the engine stores data. Snapshots are built with
// PageManager::peekPage(), which copies a page out of the buffer pool (or
// straight from disk) WITHOUT pinning it, touching the LRU list, or bumping the
// I/O counters — so looking at the tree never disturbs what you are measuring.
// ─────────────────────────────────────────────────────────────────────────────

#include "common.h"
#include <cstdint>
#include <string>
#include <vector>

struct NodeInfo {
    page_id_t                pageId   = INVALID_PAGE;
    page_id_t                parent   = INVALID_PAGE;
    bool                     isLeaf   = false;
    int                      level    = 0;        // 0 = root
    int                      capacity = 0;        // MAX_KEYS for this page type
    std::vector<std::string> keys;                // formatted keys
    std::vector<page_id_t>   children;            // internal pages only
    page_id_t                prev     = INVALID_PAGE; // leaf pages only
    page_id_t                next     = INVALID_PAGE; // leaf pages only
};

struct TreeSnapshot {
    page_id_t             root   = INVALID_PAGE;
    int                   height = 0;
    std::vector<NodeInfo> nodes;                  // BFS order
};

// One step of a root-to-leaf descent.
struct TraceStep {
    page_id_t pageId   = INVALID_PAGE;
    bool      isLeaf   = false;
    int       childIdx = -1;   // internal: which child pointer was followed
    int       slotLo   = -1;   // leaf: first matching slot (or insertion point)
    int       slotHi   = -1;   // leaf: last matching slot (inclusive), -1 if none
    int       comparisons = 0; // key comparisons performed in this page
};

struct TraceResult {
    std::vector<TraceStep> steps; // descent path, then (for ranges) the leaf-chain walk
    bool found = false;
    int  descentLength = 0;       // number of steps that belong to the root→leaf descent
};

struct PageLayout {
    int pageSize = PAGE_SIZE;
    int headerSize = 12;
    struct Leaf {
        int prevOffset, nextOffset, keysOffset, valuesOffset, keySize, valSize, maxKeys;
    } leaf{};
    struct Internal {
        int keysOffset, childrenOffset, keySize, maxKeys;
    } internal{};
    std::string keyType;
    std::string valType;
};

struct PoolStats {
    uint64_t hits = 0;         // pin() satisfied from the buffer pool
    uint64_t misses = 0;       // pin() had to read the page from disk
    uint64_t evictions = 0;    // frames reclaimed from a resident page
    uint64_t diskReads = 0;
    uint64_t diskWrites = 0;
    uint64_t allocations = 0;  // pages handed out by allocatePage()
    uint64_t deallocations = 0;
};

struct FrameInfo {
    int       frame    = 0;
    page_id_t pageId   = INVALID_PAGE;
    int       pinCount = 0;
    bool      dirty    = false;
    int       lruRank  = -1;   // 0 = most recently used unpinned frame, -1 = pinned / not in list
};

struct DiskPageInfo {
    page_id_t   pageId = 0;
    std::string kind;          // header | internal | leaf | free | orphan
    int         numKeys = 0;
    page_id_t   nextFree = INVALID_PAGE; // free pages only
};

struct DiskInfo {
    uint32_t                  numPages = 0;
    page_id_t                 root = INVALID_PAGE;
    page_id_t                 freeListHead = INVALID_PAGE;
    uint64_t                  fileBytes = 0;
    std::vector<DiskPageInfo> pages;
};

// ── Integrity check ("fsck" for the tree) ──────────────────────────────────
struct CheckIssue {
    std::string check;     // id of the invariant that failed
    std::string severity;  // "error" | "warning"
    page_id_t   pageId = INVALID_PAGE;
    std::string detail;
};

struct CheckSummary {
    std::string id;
    std::string label;
    std::string description;
    int         errors   = 0;
    int         warnings = 0;
};

struct ValidationReport {
    bool                      ok = true;   // no errors (warnings allowed)
    int                       pagesVisited = 0;
    int                       leaves = 0;
    int                       height = 0;
    uint64_t                  keys = 0;
    uint32_t                  numPages = 0;
    std::vector<CheckSummary> checks;
    std::vector<CheckIssue>   issues;
};

#endif // INSPECT_H
