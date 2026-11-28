#ifndef B_PLUS_TREE_IMPL_H
#define B_PLUS_TREE_IMPL_H

#include "b_plus_tree.h"
#include <filesystem>
#include <fstream>
#include <stdexcept>
#include <queue>
#include <algorithm>
#include <vector>
#include <iostream>
#include <cstring>

inline std::string resolveTreeFolder(const std::string& name) {
    if (name.empty()) {
        return "data/default";
    }
    if (name.rfind("data/", 0) == 0 || name.rfind("./data/", 0) == 0) {
        return name;
    }
    return "data/" + name;
}

template<typename K, typename V>
BPlusTree<K, V>::BPlusTree(const std::string& treeName, int numFrames) {
    initTree(treeName, numFrames);
}

template<typename K, typename V>
BPlusTree<K, V>::~BPlusTree() {
    flush();
}

template<typename K, typename V>
void BPlusTree<K, V>::initTree(const std::string& treeName, int numFrames) {
    folderPath_ = resolveTreeFolder(treeName);
    std::filesystem::create_directories(folderPath_);

    std::string dbFile = folderPath_ + "/tree.db";
    std::string metaFile = folderPath_ + "/meta.dat";

    if (std::filesystem::exists(metaFile)) {
        std::ifstream ifs(metaFile, std::ios::binary);
        if (!ifs.is_open()) {
            throw std::runtime_error("BPlusTree: unable to open existing metadata file: " + metaFile);
        }
        TreeMetadata meta{};
        ifs.read(reinterpret_cast<char*>(&meta), sizeof(meta));
        if (ifs.gcount() != sizeof(meta) || meta.magic != DB_META_MAGIC) {
            throw std::runtime_error("BPlusTree: corrupted metadata file in: " + folderPath_);
        }
        if (meta.keyTypeId != static_cast<uint32_t>(KeyTypeInfo<K>::typeId)) {
            throw std::runtime_error("BPlusTree: key type mismatch in folder '" + folderPath_ +
                                     "'. Expected type: " + KeyTypeInfo<K>::name +
                                     ", found: " + meta.typeName);
        }
        if (meta.keyDiskSize != static_cast<uint32_t>(KeyTraits<K>::diskSize)) {
            throw std::runtime_error("BPlusTree: key size mismatch in folder '" + folderPath_ +
                                     "'. Expected size: " + std::to_string(KeyTraits<K>::diskSize) +
                                     ", found: " + std::to_string(meta.keyDiskSize));
        }
        if (meta.valDiskSize != static_cast<uint32_t>(KeyTraits<V>::diskSize)) {
            throw std::runtime_error("BPlusTree: value size mismatch in folder '" + folderPath_ +
                                     "'. Expected size: " + std::to_string(KeyTraits<V>::diskSize) +
                                     ", found: " + std::to_string(meta.valDiskSize));
        }
    } else {
        TreeMetadata meta{};
        meta.magic = DB_META_MAGIC;
        meta.keyTypeId = static_cast<uint32_t>(KeyTypeInfo<K>::typeId);
        meta.keyDiskSize = static_cast<uint32_t>(KeyTraits<K>::diskSize);
        meta.maxStringLen = (KeyTypeInfo<K>::typeId == KeyTypeId::FIXED_STRING) ? KeyTraits<K>::diskSize : 0;
        std::memset(meta.typeName, 0, sizeof(meta.typeName));
        std::strncpy(meta.typeName, KeyTypeInfo<K>::name, sizeof(meta.typeName) - 1);

        meta.valTypeId = static_cast<uint32_t>(KeyTypeInfo<V>::typeId);
        meta.valDiskSize = static_cast<uint32_t>(KeyTraits<V>::diskSize);
        std::memset(meta.valTypeName, 0, sizeof(meta.valTypeName));
        std::strncpy(meta.valTypeName, KeyTypeInfo<V>::name, sizeof(meta.valTypeName) - 1);

        std::ofstream ofs(metaFile, std::ios::binary);
        if (!ofs.is_open()) {
            throw std::runtime_error("BPlusTree: cannot create metadata file: " + metaFile);
        }
        ofs.write(reinterpret_cast<const char*>(&meta), sizeof(meta));
        ofs.flush();
    }

    pm_ = std::make_unique<PageManager>(dbFile, numFrames);
}

template<typename K, typename V>
page_id_t BPlusTree<K, V>::findLeaf(const K& key, std::vector<page_id_t>& ancestors) {
    page_id_t currId = pm_->rootPageId();
    if (currId == INVALID_PAGE) return INVALID_PAGE;

    while (true) {
        char* raw = pm_->pin(currId, LatchMode::SHARED);
        PageHeader* hdr = reinterpret_cast<PageHeader*>(raw);
        if (hdr->pageType == PageType::LEAF) {
            pm_->unpin(currId, false, LatchMode::SHARED);
            return currId;
        }
        InternalPage<K> internal(raw);
        int n = internal.numKeys();
        int childIdx = 0;
        for (int i = 0; i < n; i++) {
            if (internal.getKey(i) <= key) {
                childIdx = i + 1;
            } else {
                break;
            }
        }
        page_id_t nextId = internal.getChild(childIdx);
        pm_->unpin(currId, false, LatchMode::SHARED);
        ancestors.push_back(currId);
        currId = nextId;
    }
}

template<typename K, typename V>
void BPlusTree<K, V>::insert(const K& key, const V& value) {
    page_id_t rootId = pm_->rootPageId();

    // Case 1: Empty tree
    if (rootId == INVALID_PAGE) {
        page_id_t newRootId;
        char* raw = pm_->newPage(newRootId, LatchMode::EXCLUSIVE);
        LeafPage<K, V> leaf(raw);
        leaf.init(newRootId, INVALID_PAGE);
        leaf.insertKey(0, key, value);
        pm_->unpin(newRootId, true, LatchMode::EXCLUSIVE);
        pm_->setRootPageId(newRootId);
        pm_->flushAll();
        return;
    }

    // Case 2: Tree has at least one page
    std::vector<page_id_t> ancestors;
    page_id_t leafId = findLeaf(key, ancestors);

    char* leafRaw = pm_->pin(leafId, LatchMode::EXCLUSIVE);
    LeafPage<K, V> leaf(leafRaw);

    int n = leaf.numKeys();
    int insertIdx = 0;
    while (insertIdx < n && leaf.getKey(insertIdx) < key) {
        insertIdx++;
    }
    if (insertIdx < n && leaf.getKey(insertIdx) == key) {
        std::cerr << "Duplicate key rejected: " << key << std::endl;
        pm_->unpin(leafId, false, LatchMode::EXCLUSIVE);
        return;
    }

    if (!leaf.isFull()) {
        leaf.insertKey(insertIdx, key, value);
        pm_->unpin(leafId, true, LatchMode::EXCLUSIVE);
        pm_->flushAll();
        return;
    }

    // Leaf is full: split leaf into two
    std::vector<K> allKeys;
    std::vector<V> allValues;
    allKeys.reserve(n + 1);
    allValues.reserve(n + 1);
    for (int i = 0; i < insertIdx; i++) {
        allKeys.push_back(leaf.getKey(i));
        allValues.push_back(leaf.getValue(i));
    }
    allKeys.push_back(key);
    allValues.push_back(value);
    for (int i = insertIdx; i < n; i++) {
        allKeys.push_back(leaf.getKey(i));
        allValues.push_back(leaf.getValue(i));
    }

    page_id_t rightId;
    char* rightRaw = pm_->newPage(rightId, LatchMode::EXCLUSIVE);
    LeafPage<K, V> rightLeaf(rightRaw);
    rightLeaf.init(rightId, leaf.parent());

    int total = static_cast<int>(allKeys.size());
    int mid = total / 2;

    leaf.setNumKeys(mid);
    for (int i = 0; i < mid; i++) {
        leaf.setKey(i, allKeys[i]);
        leaf.setValue(i, allValues[i]);
    }

    rightLeaf.setNumKeys(total - mid);
    for (int i = mid; i < total; i++) {
        rightLeaf.setKey(i - mid, allKeys[i]);
        rightLeaf.setValue(i - mid, allValues[i]);
    }

    // Update linked list pointers
    rightLeaf.setNext(leaf.next());
    rightLeaf.setPrev(leafId);

    page_id_t oldNext = leaf.next();
    if (oldNext != INVALID_PAGE) {
        char* oldNextRaw = pm_->pin(oldNext, LatchMode::EXCLUSIVE);
        LeafPage<K, V> nextLeaf(oldNextRaw);
        nextLeaf.setPrev(rightId);
        pm_->unpin(oldNext, true, LatchMode::EXCLUSIVE);
    }
    leaf.setNext(rightId);

    K separator = rightLeaf.getKey(0);
    page_id_t currLeftId = leafId;
    page_id_t currRightId = rightId;

    pm_->unpin(leafId, true, LatchMode::EXCLUSIVE);
    pm_->unpin(rightId, true, LatchMode::EXCLUSIVE);

    // Propagate split up ancestor chain (internal pages only route K!)
    while (true) {
        if (ancestors.empty()) {
            page_id_t newRootId;
            char* nrRaw = pm_->newPage(newRootId, LatchMode::EXCLUSIVE);
            InternalPage<K> newRoot(nrRaw);
            newRoot.init(newRootId, INVALID_PAGE);
            newRoot.insertKeyAndRightChild(0, separator, currRightId);
            newRoot.setChild(0, currLeftId);
            pm_->unpin(newRootId, true, LatchMode::EXCLUSIVE);

            char* lRaw = pm_->pin(currLeftId, LatchMode::EXCLUSIVE);
            reinterpret_cast<PageHeader*>(lRaw)->parentPageId = newRootId;
            pm_->unpin(currLeftId, true, LatchMode::EXCLUSIVE);

            char* rRaw = pm_->pin(currRightId, LatchMode::EXCLUSIVE);
            reinterpret_cast<PageHeader*>(rRaw)->parentPageId = newRootId;
            pm_->unpin(currRightId, true, LatchMode::EXCLUSIVE);

            pm_->setRootPageId(newRootId);
            break;
        }

        page_id_t parentId = ancestors.back();
        ancestors.pop_back();

        char* pRaw = pm_->pin(parentId, LatchMode::EXCLUSIVE);
        InternalPage<K> parent(pRaw);

        int pKeys = parent.numKeys();
        int ki = 0;
        while (ki < pKeys && parent.getKey(ki) < separator) {
            ki++;
        }

        if (!parent.isFull()) {
            parent.insertKeyAndRightChild(ki, separator, currRightId);
            char* crRaw = pm_->pin(currRightId, LatchMode::EXCLUSIVE);
            reinterpret_cast<PageHeader*>(crRaw)->parentPageId = parentId;
            pm_->unpin(currRightId, true, LatchMode::EXCLUSIVE);

            pm_->unpin(parentId, true, LatchMode::EXCLUSIVE);
            break;
        }

        // Parent internal page is full, split it
        std::vector<K> allParentKeys;
        allParentKeys.reserve(pKeys + 1);
        for (int i = 0; i < ki; i++) allParentKeys.push_back(parent.getKey(i));
        allParentKeys.push_back(separator);
        for (int i = ki; i < pKeys; i++) allParentKeys.push_back(parent.getKey(i));

        std::vector<page_id_t> allChildren;
        allChildren.reserve(pKeys + 2);
        for (int i = 0; i <= ki; i++) allChildren.push_back(parent.getChild(i));
        allChildren.push_back(currRightId);
        for (int i = ki + 1; i <= pKeys; i++) allChildren.push_back(parent.getChild(i));

        page_id_t rightIntId;
        char* rRaw = pm_->newPage(rightIntId, LatchMode::EXCLUSIVE);
        InternalPage<K> rightInt(rRaw);
        rightInt.init(rightIntId, parent.parent());

        int totalP = static_cast<int>(allParentKeys.size());
        int pMid = totalP / 2;

        parent.setNumKeys(pMid);
        for (int i = 0; i < pMid; i++) {
            parent.setKey(i, allParentKeys[i]);
        }
        for (int i = 0; i <= pMid; i++) {
            parent.setChild(i, allChildren[i]);
        }

        K promotedSep = allParentKeys[pMid];

        int rightKeysCount = totalP - pMid - 1;
        rightInt.setNumKeys(rightKeysCount);
        for (int i = 0; i < rightKeysCount; i++) {
            rightInt.setKey(i, allParentKeys[pMid + 1 + i]);
        }
        for (int i = 0; i <= rightKeysCount; i++) {
            rightInt.setChild(i, allChildren[pMid + 1 + i]);
        }

        for (int i = 0; i <= rightKeysCount; i++) {
            page_id_t cId = rightInt.getChild(i);
            char* cRaw = pm_->pin(cId, LatchMode::EXCLUSIVE);
            reinterpret_cast<PageHeader*>(cRaw)->parentPageId = rightIntId;
            pm_->unpin(cId, true, LatchMode::EXCLUSIVE);
        }

        if (ki <= pMid) {
            char* cRaw = pm_->pin(currRightId, LatchMode::EXCLUSIVE);
            reinterpret_cast<PageHeader*>(cRaw)->parentPageId = parentId;
            pm_->unpin(currRightId, true, LatchMode::EXCLUSIVE);
        }

        pm_->unpin(parentId, true, LatchMode::EXCLUSIVE);
        pm_->unpin(rightIntId, true, LatchMode::EXCLUSIVE);

        currLeftId = parentId;
        currRightId = rightIntId;
        separator = promotedSep;
    }

    pm_->flushAll();
}

template<typename K, typename V>
bool BPlusTree<K, V>::search(const K& key, V& outValue) {
    page_id_t rootId = pm_->rootPageId();
    if (rootId == INVALID_PAGE) return false;

    std::vector<page_id_t> ancestors;
    page_id_t leafId = findLeaf(key, ancestors);
    if (leafId == INVALID_PAGE) return false;

    char* raw = pm_->pin(leafId, LatchMode::SHARED);
    LeafPage<K, V> leaf(raw);
    int n = leaf.numKeys();
    bool found = false;
    for (int i = 0; i < n; i++) {
        if (leaf.getKey(i) == key) {
            outValue = leaf.getValue(i);
            found = true;
            break;
        }
        if (leaf.getKey(i) > key) break;
    }
    pm_->unpin(leafId, false, LatchMode::SHARED);
    return found;
}

template<typename K, typename V>
bool BPlusTree<K, V>::search(const K& val) {
    V outVal{};
    bool found = search(val, outVal);
    if (found) {
        std::cout << "Found: " << val << std::endl;
        return true;
    } else {
        std::cout << "Not found: " << val << std::endl;
        return false;
    }
}

template<typename K, typename V>
void BPlusTree<K, V>::search(const K& lower, const K& upper) {
    page_id_t rootId = pm_->rootPageId();
    if (rootId == INVALID_PAGE) {
        std::cout << "Tree is empty." << std::endl;
        return;
    }
    std::vector<page_id_t> ancestors;
    page_id_t leafId = findLeaf(lower, ancestors);
    if (leafId == INVALID_PAGE) {
        std::cout << "Tree is empty." << std::endl;
        return;
    }

    std::cout << "Range [" << lower << ", " << upper << "]: ";
    bool found = false;
    bool done = false;

    while (leafId != INVALID_PAGE && !done) {
        char* raw = pm_->pin(leafId, LatchMode::SHARED);
        LeafPage<K, V> leaf(raw);
        int n = leaf.numKeys();
        int i = 0;
        while (i < n && leaf.getKey(i) < lower) {
            i++;
        }
        for (; i < n; i++) {
            K k = leaf.getKey(i);
            if (k <= upper) {
                std::cout << k << " ";
                found = true;
            } else {
                done = true;
                break;
            }
        }
        page_id_t nextLeafId = leaf.next();
        pm_->unpin(leafId, false, LatchMode::SHARED);
        leafId = nextLeafId;
    }

    if (!found) {
        std::cout << "(none)";
    }
    std::cout << std::endl;
}

template<typename K, typename V>
std::vector<std::pair<K, V>> BPlusTree<K, V>::scan(const K& lower, const K& upper) {
    std::vector<std::pair<K, V>> results;
    page_id_t rootId = pm_->rootPageId();
    if (rootId == INVALID_PAGE) return results;

    std::vector<page_id_t> ancestors;
    page_id_t leafId = findLeaf(lower, ancestors);
    if (leafId == INVALID_PAGE) return results;

    bool done = false;
    while (leafId != INVALID_PAGE && !done) {
        char* raw = pm_->pin(leafId, LatchMode::SHARED);
        LeafPage<K, V> leaf(raw);
        int n = leaf.numKeys();
        int i = 0;
        while (i < n && leaf.getKey(i) < lower) {
            i++;
        }
        for (; i < n; i++) {
            K k = leaf.getKey(i);
            if (k <= upper) {
                results.push_back({k, leaf.getValue(i)});
            } else {
                done = true;
                break;
            }
        }
        page_id_t nextLeafId = leaf.next();
        pm_->unpin(leafId, false, LatchMode::SHARED);
        leafId = nextLeafId;
    }
    return results;
}

template<typename K, typename V>
std::vector<std::pair<K, V>> BPlusTree<K, V>::scanAll() {
    std::vector<std::pair<K, V>> results;
    page_id_t currId = pm_->rootPageId();
    if (currId == INVALID_PAGE) return results;

    // Follow leftmost child to find the very first leaf
    while (true) {
        char* raw = pm_->pin(currId, LatchMode::SHARED);
        PageHeader* hdr = reinterpret_cast<PageHeader*>(raw);
        if (hdr->pageType == PageType::LEAF) {
            pm_->unpin(currId, false, LatchMode::SHARED);
            break;
        }
        InternalPage<K> internal(raw);
        page_id_t nextId = internal.getChild(0);
        pm_->unpin(currId, false, LatchMode::SHARED);
        currId = nextId;
    }

    // Now currId is the first leaf page, traverse the linked list
    while (currId != INVALID_PAGE) {
        char* raw = pm_->pin(currId, LatchMode::SHARED);
        LeafPage<K, V> leaf(raw);
        int n = leaf.numKeys();
        for (int i = 0; i < n; i++) {
            results.push_back({leaf.getKey(i), leaf.getValue(i)});
        }
        page_id_t nextLeafId = leaf.next();
        pm_->unpin(currId, false, LatchMode::SHARED);
        currId = nextLeafId;
    }
    return results;
}

template<typename K, typename V>
bool BPlusTree<K, V>::deleteNode(const K& x, bool verbose) {
    page_id_t rootId = pm_->rootPageId();
    if (rootId == INVALID_PAGE) return false;

    std::vector<page_id_t> ancestors;
    page_id_t leafId = findLeaf(x, ancestors);
    if (leafId == INVALID_PAGE) return false;

    char* leafRaw = pm_->pin(leafId, LatchMode::EXCLUSIVE);
    LeafPage<K, V> leaf(leafRaw);
    int n = leaf.numKeys();
    int idx = 0;
    while (idx < n && leaf.getKey(idx) < x) {
        idx++;
    }
    if (idx == n || leaf.getKey(idx) != x) {
        if (verbose) std::cout << "Element not present." << std::endl;
        pm_->unpin(leafId, false, LatchMode::EXCLUSIVE);
        return false;
    }

    leaf.removeKey(idx);

    if (leafId == rootId) {
        if (leaf.numKeys() == 0) {
            pm_->unpin(leafId, false, LatchMode::EXCLUSIVE);
            pm_->deletePage(leafId);
            pm_->setRootPageId(INVALID_PAGE);
        } else {
            pm_->unpin(leafId, true, LatchMode::EXCLUSIVE);
        }
        pm_->flushAll();
        if (verbose) std::cout << "Successfully deleted element." << std::endl;
        return true;
    }

    int minLeafKeys = (leaf.capacity() + 1) / 2;
    if (leaf.numKeys() >= minLeafKeys) {
        if (!ancestors.empty() && leaf.numKeys() > 0 && idx == 0) {
            page_id_t pId = ancestors.back();
            char* pRaw = pm_->pin(pId, LatchMode::EXCLUSIVE);
            InternalPage<K> parent(pRaw);
            int ci = 0;
            while (ci <= parent.numKeys() && parent.getChild(ci) != leafId) {
                ci++;
            }
            if (ci > 0 && ci - 1 < parent.numKeys()) {
                parent.setKey(ci - 1, leaf.getKey(0));
            }
            pm_->unpin(pId, true, LatchMode::EXCLUSIVE);
        }
        pm_->unpin(leafId, true, LatchMode::EXCLUSIVE);
        pm_->flushAll();
        if (verbose) std::cout << "Successfully deleted element." << std::endl;
        return true;
    }

    // Leaf underflow
    page_id_t parentId = ancestors.back();
    ancestors.pop_back();

    char* pRaw = pm_->pin(parentId, LatchMode::EXCLUSIVE);
    InternalPage<K> parent(pRaw);

    int ci = 0;
    while (ci <= parent.numKeys() && parent.getChild(ci) != leafId) {
        ci++;
    }

    // Borrow from left sibling
    if (ci > 0) {
        page_id_t leftSibId = parent.getChild(ci - 1);
        char* leftRaw = pm_->pin(leftSibId, LatchMode::EXCLUSIVE);
        LeafPage<K, V> leftSib(leftRaw);
        if (leftSib.numKeys() > minLeafKeys) {
            K borrowKey = leftSib.getKey(leftSib.numKeys() - 1);
            V borrowVal = leftSib.getValue(leftSib.numKeys() - 1);
            leftSib.removeKey(leftSib.numKeys() - 1);
            leaf.insertKey(0, borrowKey, borrowVal);
            parent.setKey(ci - 1, leaf.getKey(0));

            pm_->unpin(leftSibId, true, LatchMode::EXCLUSIVE);
            pm_->unpin(leafId, true, LatchMode::EXCLUSIVE);
            pm_->unpin(parentId, true, LatchMode::EXCLUSIVE);
            pm_->flushAll();
            if (verbose) std::cout << "Successfully deleted element." << std::endl;
            return true;
        }
        pm_->unpin(leftSibId, false, LatchMode::EXCLUSIVE);
    }

    // Borrow from right sibling
    if (ci < parent.numKeys()) {
        page_id_t rightSibId = parent.getChild(ci + 1);
        char* rightRaw = pm_->pin(rightSibId, LatchMode::EXCLUSIVE);
        LeafPage<K, V> rightSib(rightRaw);
        if (rightSib.numKeys() > minLeafKeys) {
            K borrowKey = rightSib.getKey(0);
            V borrowVal = rightSib.getValue(0);
            rightSib.removeKey(0);
            leaf.insertKey(leaf.numKeys(), borrowKey, borrowVal);
            parent.setKey(ci, rightSib.getKey(0));

            pm_->unpin(rightSibId, true, LatchMode::EXCLUSIVE);
            pm_->unpin(leafId, true, LatchMode::EXCLUSIVE);
            pm_->unpin(parentId, true, LatchMode::EXCLUSIVE);
            pm_->flushAll();
            if (verbose) std::cout << "Successfully deleted element." << std::endl;
            return true;
        }
        pm_->unpin(rightSibId, false, LatchMode::EXCLUSIVE);
    }

    // Merge leaves
    if (ci > 0) {
        page_id_t leftSibId = parent.getChild(ci - 1);
        char* leftRaw = pm_->pin(leftSibId, LatchMode::EXCLUSIVE);
        LeafPage<K, V> leftSib(leftRaw);

        for (int i = 0; i < leaf.numKeys(); i++) {
            leftSib.insertKey(leftSib.numKeys(), leaf.getKey(i), leaf.getValue(i));
        }
        leftSib.setNext(leaf.next());
        if (leaf.next() != INVALID_PAGE) {
            char* nextRaw = pm_->pin(leaf.next(), LatchMode::EXCLUSIVE);
            LeafPage<K, V> nextLeaf(nextRaw);
            nextLeaf.setPrev(leftSibId);
            pm_->unpin(leaf.next(), true, LatchMode::EXCLUSIVE);
        }
        parent.removeKeyAndRightChild(ci - 1);

        pm_->unpin(leftSibId, true, LatchMode::EXCLUSIVE);
        pm_->unpin(leafId, false, LatchMode::EXCLUSIVE);
        pm_->deletePage(leafId);
    } else {
        page_id_t rightSibId = parent.getChild(ci + 1);
        char* rightRaw = pm_->pin(rightSibId, LatchMode::EXCLUSIVE);
        LeafPage<K, V> rightSib(rightRaw);

        for (int i = 0; i < rightSib.numKeys(); i++) {
            leaf.insertKey(leaf.numKeys(), rightSib.getKey(i), rightSib.getValue(i));
        }
        leaf.setNext(rightSib.next());
        if (rightSib.next() != INVALID_PAGE) {
            char* nextRaw = pm_->pin(rightSib.next(), LatchMode::EXCLUSIVE);
            LeafPage<K, V> nextLeaf(nextRaw);
            nextLeaf.setPrev(leafId);
            pm_->unpin(rightSib.next(), true, LatchMode::EXCLUSIVE);
        }
        parent.removeKeyAndRightChild(ci);

        pm_->unpin(rightSibId, false, LatchMode::EXCLUSIVE);
        pm_->deletePage(rightSibId);
        pm_->unpin(leafId, true, LatchMode::EXCLUSIVE);
    }

    // Rebalance internal nodes upward (InternalPage only uses K)
    page_id_t currInternalId = parentId;
    while (true) {
        if (currInternalId == pm_->rootPageId()) {
            if (parent.numKeys() == 0) {
                page_id_t newRoot = parent.getChild(0);
                pm_->unpin(currInternalId, false, LatchMode::EXCLUSIVE);
                pm_->deletePage(currInternalId);

                char* nrRaw = pm_->pin(newRoot, LatchMode::EXCLUSIVE);
                reinterpret_cast<PageHeader*>(nrRaw)->parentPageId = INVALID_PAGE;
                pm_->unpin(newRoot, true, LatchMode::EXCLUSIVE);

                pm_->setRootPageId(newRoot);
            } else {
                pm_->unpin(currInternalId, true, LatchMode::EXCLUSIVE);
            }
            break;
        }

        int minInternalKeys = (parent.capacity() + 1) / 2;
        if (parent.numKeys() >= minInternalKeys || ancestors.empty()) {
            pm_->unpin(currInternalId, true, LatchMode::EXCLUSIVE);
            break;
        }

        page_id_t gpId = ancestors.back();
        ancestors.pop_back();

        char* gpRaw = pm_->pin(gpId, LatchMode::EXCLUSIVE);
        InternalPage<K> gParent(gpRaw);

        int gci = 0;
        while (gci <= gParent.numKeys() && gParent.getChild(gci) != currInternalId) {
            gci++;
        }

        bool resolved = false;
        if (gci > 0) {
            page_id_t leftSibId = gParent.getChild(gci - 1);
            char* lRaw = pm_->pin(leftSibId, LatchMode::EXCLUSIVE);
            InternalPage<K> leftSib(lRaw);
            if (leftSib.numKeys() > minInternalKeys) {
                K parentKey = gParent.getKey(gci - 1);
                K sibKey = leftSib.getKey(leftSib.numKeys() - 1);
                page_id_t sibChild = leftSib.getChild(leftSib.numKeys());

                leftSib.removeKey(leftSib.numKeys() - 1);
                leftSib.removeChild(leftSib.numKeys());
                leftSib.setNumKeys(leftSib.numKeys() - 1);

                parent.insertKey(0, parentKey);
                parent.insertChild(0, sibChild);
                parent.setNumKeys(parent.numKeys() + 1);

                char* cRaw = pm_->pin(sibChild, LatchMode::EXCLUSIVE);
                reinterpret_cast<PageHeader*>(cRaw)->parentPageId = currInternalId;
                pm_->unpin(sibChild, true, LatchMode::EXCLUSIVE);

                gParent.setKey(gci - 1, sibKey);

                pm_->unpin(leftSibId, true, LatchMode::EXCLUSIVE);
                pm_->unpin(currInternalId, true, LatchMode::EXCLUSIVE);
                pm_->unpin(gpId, true, LatchMode::EXCLUSIVE);
                resolved = true;
                break;
            }
            pm_->unpin(leftSibId, false, LatchMode::EXCLUSIVE);
        }

        if (!resolved && gci < gParent.numKeys()) {
            page_id_t rightSibId = gParent.getChild(gci + 1);
            char* rRaw = pm_->pin(rightSibId, LatchMode::EXCLUSIVE);
            InternalPage<K> rightSib(rRaw);
            if (rightSib.numKeys() > minInternalKeys) {
                K parentKey = gParent.getKey(gci);
                K sibKey = rightSib.getKey(0);
                page_id_t sibChild = rightSib.getChild(0);

                rightSib.removeKey(0);
                rightSib.removeChild(0);
                rightSib.setNumKeys(rightSib.numKeys() - 1);

                parent.insertKey(parent.numKeys(), parentKey);
                parent.insertChild(parent.numKeys() + 1, sibChild);
                parent.setNumKeys(parent.numKeys() + 1);

                char* cRaw = pm_->pin(sibChild, LatchMode::EXCLUSIVE);
                reinterpret_cast<PageHeader*>(cRaw)->parentPageId = currInternalId;
                pm_->unpin(sibChild, true, LatchMode::EXCLUSIVE);

                gParent.setKey(gci, sibKey);

                pm_->unpin(rightSibId, true, LatchMode::EXCLUSIVE);
                pm_->unpin(currInternalId, true, LatchMode::EXCLUSIVE);
                pm_->unpin(gpId, true, LatchMode::EXCLUSIVE);
                resolved = true;
                break;
            }
            pm_->unpin(rightSibId, false, LatchMode::EXCLUSIVE);
        }

        if (!resolved) {
            if (gci > 0) {
                page_id_t leftSibId = gParent.getChild(gci - 1);
                char* lRaw = pm_->pin(leftSibId, LatchMode::EXCLUSIVE);
                InternalPage<K> leftSib(lRaw);

                K parentKey = gParent.getKey(gci - 1);
                leftSib.insertKey(leftSib.numKeys(), parentKey);
                leftSib.setNumKeys(leftSib.numKeys() + 1);

                for (int i = 0; i < parent.numKeys(); i++) {
                    leftSib.insertKey(leftSib.numKeys(), parent.getKey(i));
                    leftSib.setNumKeys(leftSib.numKeys() + 1);
                }
                for (int i = 0; i <= parent.numKeys(); i++) {
                    page_id_t cId = parent.getChild(i);
                    leftSib.setChild(leftSib.numKeys() - parent.numKeys() + i, cId);
                    char* cRaw = pm_->pin(cId, LatchMode::EXCLUSIVE);
                    reinterpret_cast<PageHeader*>(cRaw)->parentPageId = leftSibId;
                    pm_->unpin(cId, true, LatchMode::EXCLUSIVE);
                }

                gParent.removeKeyAndRightChild(gci - 1);

                pm_->unpin(leftSibId, true, LatchMode::EXCLUSIVE);
                pm_->unpin(currInternalId, false, LatchMode::EXCLUSIVE);
                pm_->deletePage(currInternalId);

                currInternalId = gpId;
                parent = gParent;
            } else {
                page_id_t rightSibId = gParent.getChild(gci + 1);
                char* rRaw = pm_->pin(rightSibId, LatchMode::EXCLUSIVE);
                InternalPage<K> rightSib(rRaw);

                K parentKey = gParent.getKey(gci);
                parent.insertKey(parent.numKeys(), parentKey);
                parent.setNumKeys(parent.numKeys() + 1);

                for (int i = 0; i < rightSib.numKeys(); i++) {
                    parent.insertKey(parent.numKeys(), rightSib.getKey(i));
                    parent.setNumKeys(parent.numKeys() + 1);
                }
                for (int i = 0; i <= rightSib.numKeys(); i++) {
                    page_id_t cId = rightSib.getChild(i);
                    parent.setChild(parent.numKeys() - rightSib.numKeys() + i, cId);
                    char* cRaw = pm_->pin(cId, LatchMode::EXCLUSIVE);
                    reinterpret_cast<PageHeader*>(cRaw)->parentPageId = currInternalId;
                    pm_->unpin(cId, true, LatchMode::EXCLUSIVE);
                }

                gParent.removeKeyAndRightChild(gci);

                pm_->unpin(rightSibId, false, LatchMode::EXCLUSIVE);
                pm_->deletePage(rightSibId);

                pm_->unpin(currInternalId, true, LatchMode::EXCLUSIVE);
                currInternalId = gpId;
                parent = gParent;
            }
        }
    }

    pm_->flushAll();
    if (verbose) std::cout << "Successfully deleted element." << std::endl;
    return true;
}

template<typename K, typename V>
void BPlusTree<K, V>::printTree() {
    page_id_t rootId = pm_->rootPageId();
    if (rootId == INVALID_PAGE) {
        std::cout << "=== B+ Tree is empty ===" << std::endl;
        return;
    }

    std::cout << "=== B+ Tree ===" << std::endl;
    std::queue<page_id_t> q;
    q.push(rootId);
    int level = 0;

    while (!q.empty()) {
        int sz = static_cast<int>(q.size());
        std::cout << "L" << level << ": ";
        for (int j = 0; j < sz; j++) {
            page_id_t pid = q.front();
            q.pop();

            char* raw = pm_->pin(pid, LatchMode::SHARED);
            PageHeader* hdr = reinterpret_cast<PageHeader*>(raw);

            if (hdr->pageType == PageType::LEAF) {
                LeafPage<K, V> leaf(raw);
                std::cout << "[";
                for (int k = 0; k < leaf.numKeys(); k++) {
                    std::cout << leaf.getKey(k);
                    if (k < leaf.numKeys() - 1) std::cout << "|";
                }
                std::cout << "] ";
            } else {
                InternalPage<K> internal(raw);
                std::cout << "[";
                for (int k = 0; k < internal.numKeys(); k++) {
                    std::cout << internal.getKey(k);
                    if (k < internal.numKeys() - 1) std::cout << "|";
                }
                std::cout << "] ";
                for (int c = 0; c <= internal.numKeys(); c++) {
                    q.push(internal.getChild(c));
                }
            }
            pm_->unpin(pid, false, LatchMode::SHARED);
        }
        std::cout << std::endl;
        level++;
    }
}

template<typename K, typename V>
page_id_t BPlusTree<K, V>::rootPageId() const {
    return pm_ ? pm_->rootPageId() : INVALID_PAGE;
}

template<typename K, typename V>
std::string BPlusTree<K, V>::folderPath() const {
    return folderPath_;
}

template<typename K, typename V>
void BPlusTree<K, V>::flush() {
    if (pm_) {
        pm_->flushAll();
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Introspection
// ─────────────────────────────────────────────────────────────────────────────

template<typename K, typename V>
template<typename Fmt>
TreeSnapshot BPlusTree<K, V>::snapshot(Fmt fmt) {
    TreeSnapshot snap;
    snap.root = pm_->rootPageId();
    if (snap.root == INVALID_PAGE) return snap;

    std::vector<char> buf(PAGE_SIZE);
    std::queue<std::pair<page_id_t, int>> q;
    std::vector<bool> seen(pm_->numPages(), false);
    q.push({snap.root, 0});
    while (!q.empty()) {
        auto [pid, level] = q.front();
        q.pop();
        // Guard against corrupt pointers (out of range / cycles).
        if (pid <= 0 || static_cast<uint32_t>(pid) >= seen.size() || seen[pid]) continue;
        seen[pid] = true;
        pm_->peekPage(pid, buf.data());
        const PageHeader* hdr = reinterpret_cast<const PageHeader*>(buf.data());

        NodeInfo n;
        n.pageId = pid;
        n.parent = hdr->parentPageId;
        n.level  = level;
        snap.height = std::max(snap.height, level + 1);

        if (hdr->pageType == PageType::LEAF) {
            LeafPage<K, V> leaf(buf.data());
            n.isLeaf   = true;
            n.capacity = leaf.capacity();
            n.prev     = leaf.prev();
            n.next     = leaf.next();
            for (int i = 0; i < leaf.numKeys(); i++) n.keys.push_back(fmt(leaf.getKey(i)));
        } else {
            InternalPage<K> internal(buf.data());
            n.capacity = internal.capacity();
            for (int i = 0; i < internal.numKeys(); i++) n.keys.push_back(fmt(internal.getKey(i)));
            for (int i = 0; i <= internal.numKeys(); i++) {
                n.children.push_back(internal.getChild(i));
                q.push({internal.getChild(i), level + 1});
            }
        }
        snap.nodes.push_back(std::move(n));
    }
    return snap;
}

template<typename K, typename V>
TraceResult BPlusTree<K, V>::trace(const K& lower, const K& upper, bool range) {
    TraceResult res;
    page_id_t currId = pm_->rootPageId();
    if (currId == INVALID_PAGE) return res;

    std::vector<char> buf(PAGE_SIZE);

    // Descent — mirrors findLeaf()
    while (true) {
        pm_->peekPage(currId, buf.data());
        const PageHeader* hdr = reinterpret_cast<const PageHeader*>(buf.data());
        if (hdr->pageType == PageType::LEAF) break;

        InternalPage<K> internal(buf.data());
        TraceStep st;
        st.pageId = currId;
        int n = internal.numKeys();
        int childIdx = 0;
        for (int i = 0; i < n; i++) {
            st.comparisons++;
            if (internal.getKey(i) <= lower) childIdx = i + 1;
            else break;
        }
        st.childIdx = childIdx;
        res.steps.push_back(st);
        currId = internal.getChild(childIdx);
    }

    // Leaf level — mirrors search() for points and scan() for ranges
    bool done = false;
    bool first = true;
    while (currId != INVALID_PAGE && !done) {
        pm_->peekPage(currId, buf.data());
        LeafPage<K, V> leaf(buf.data());
        TraceStep st;
        st.pageId = currId;
        st.isLeaf = true;
        int n = leaf.numKeys();
        int i = 0;
        while (i < n && leaf.getKey(i) < lower) { i++; st.comparisons++; }
        st.slotLo = i;
        if (!range) {
            if (i < n) st.comparisons++;
            if (i < n && leaf.getKey(i) == lower) { st.slotHi = i; res.found = true; }
            res.steps.push_back(st);
            if (first) res.descentLength = static_cast<int>(res.steps.size());
            break;
        }
        for (; i < n; i++) {
            st.comparisons++;
            if (leaf.getKey(i) <= upper) { st.slotHi = i; res.found = true; }
            else { done = true; break; }
        }
        res.steps.push_back(st);
        if (first) { res.descentLength = static_cast<int>(res.steps.size()); first = false; }
        currId = leaf.next();
    }
    return res;
}

template<typename K, typename V>
TraceResult BPlusTree<K, V>::traceFullScan() {
    TraceResult res;
    page_id_t currId = pm_->rootPageId();
    if (currId == INVALID_PAGE) return res;
    std::vector<char> buf(PAGE_SIZE);
    while (true) {
        pm_->peekPage(currId, buf.data());
        const PageHeader* hdr = reinterpret_cast<const PageHeader*>(buf.data());
        if (hdr->pageType == PageType::LEAF) break;
        InternalPage<K> internal(buf.data());
        TraceStep st;
        st.pageId = currId;
        st.childIdx = 0;
        res.steps.push_back(st);
        currId = internal.getChild(0);
    }
    res.descentLength = static_cast<int>(res.steps.size()) + 1;
    while (currId != INVALID_PAGE) {
        pm_->peekPage(currId, buf.data());
        LeafPage<K, V> leaf(buf.data());
        TraceStep st;
        st.pageId = currId;
        st.isLeaf = true;
        st.slotLo = 0;
        st.slotHi = leaf.numKeys() - 1;
        if (leaf.numKeys() > 0) res.found = true;
        res.steps.push_back(st);
        currId = leaf.next();
    }
    return res;
}

template<typename K, typename V>
template<typename Fmt>
ValidationReport BPlusTree<K, V>::validate(Fmt fmt) {
    ValidationReport rep;
    rep.numPages = pm_->numPages();

    rep.checks = {
        {"structure",  "Page structure",   "Every pointer is in range, names its own id, and has a valid type"},
        {"acyclic",    "No shared pages",  "Each page is reachable from exactly one parent (no cycles)"},
        {"sorted",     "Sorted keys",      "Keys inside every page are strictly increasing"},
        {"separators", "Separator bounds", "Every key in child i lies in [sep[i-1], sep[i]) of its parent"},
        {"balanced",   "Balanced height",  "All leaves sit at the same depth"},
        {"parents",    "Parent links",     "Each page's parentPageId points at the page that references it"},
        {"occupancy",  "Occupancy",        "Non-root pages hold at least ceil(capacity/2) keys; none exceed capacity"},
        {"leafchain",  "Leaf chain",       "prev/next links visit every leaf exactly once, in key order"},
        {"freelist",   "Free list",        "Free pages are not in the tree, and every page is either in use or free"},
    };
    auto report = [&](const std::string& check, const std::string& sev, page_id_t pid, const std::string& detail) {
        rep.issues.push_back({check, sev, pid, detail});
        for (auto& c : rep.checks) {
            if (c.id == check) { (sev == "error" ? c.errors : c.warnings)++; break; }
        }
        if (sev == "error") rep.ok = false;
    };
    auto pidStr = [](page_id_t p) { return std::to_string(p); };

    page_id_t root = pm_->rootPageId();
    if (root == INVALID_PAGE) return rep;   // empty tree is trivially valid
    if (root <= 0 || static_cast<uint32_t>(root) >= rep.numPages) {
        report("structure", "error", root, "Header root page id " + pidStr(root) + " is out of range");
        return rep;
    }

    std::vector<int> refCount(rep.numPages, 0);
    std::vector<page_id_t> leavesInOrder;
    std::vector<std::pair<page_id_t, std::pair<page_id_t, page_id_t>>> leafLinks; // id -> (prev,next)
    int leafDepth = -1;
    std::vector<char> buf(PAGE_SIZE);

    struct Frame {
        page_id_t pid, expectedParent;
        int depth;
        bool hasLo, hasHi;
        K lo, hi;
    };
    std::vector<Frame> stack;
    stack.push_back({root, INVALID_PAGE, 0, false, false, K{}, K{}});

    while (!stack.empty()) {
        Frame f = stack.back();
        stack.pop_back();

        if (f.pid <= 0 || static_cast<uint32_t>(f.pid) >= rep.numPages) {
            report("structure", "error", f.expectedParent,
                   "Child pointer " + pidStr(f.pid) + " is out of range (file has " +
                   std::to_string(rep.numPages) + " pages)");
            continue;
        }
        if (refCount[f.pid]++ > 0) {
            report("acyclic", "error", f.pid, "Page " + pidStr(f.pid) + " is referenced more than once");
            continue;
        }
        rep.pagesVisited++;
        rep.height = std::max(rep.height, f.depth + 1);

        pm_->peekPage(f.pid, buf.data());
        const PageHeader* hdr = reinterpret_cast<const PageHeader*>(buf.data());

        if (hdr->pageId != f.pid)
            report("structure", "error", f.pid, "Header says pageId " + pidStr(hdr->pageId) + " but page lives at " + pidStr(f.pid));
        if (hdr->parentPageId != f.expectedParent)
            report("parents", "error", f.pid, "parentPageId is " + pidStr(hdr->parentPageId) + ", expected " + pidStr(f.expectedParent));
        if (hdr->pageType != PageType::LEAF && hdr->pageType != PageType::INTERNAL) {
            report("structure", "error", f.pid, "Unexpected page type " + std::to_string((int)hdr->pageType) + " inside the tree");
            continue;
        }

        bool isRoot = f.pid == root;
        auto checkKeys = [&](auto& page, int n) {
            for (int i = 0; i < n; i++) {
                K k = page.getKey(i);
                if (i > 0 && !(page.getKey(i - 1) < k))
                    report("sorted", "error", f.pid, "key[" + std::to_string(i - 1) + "]=" + fmt(page.getKey(i - 1)) +
                           " is not < key[" + std::to_string(i) + "]=" + fmt(k));
                if (f.hasLo && k < f.lo)
                    report("separators", "error", f.pid, "key " + fmt(k) + " is below the parent separator " + fmt(f.lo));
                if (f.hasHi && !(k < f.hi))
                    report("separators", "error", f.pid, "key " + fmt(k) + " is not below the parent separator " + fmt(f.hi));
            }
        };

        if (hdr->pageType == PageType::LEAF) {
            LeafPage<K, V> leaf(buf.data());
            int n = leaf.numKeys();
            rep.leaves++;
            if (n > leaf.capacity()) {
                report("occupancy", "error", f.pid, std::to_string(n) + " keys exceeds capacity " + std::to_string(leaf.capacity()));
                continue;
            }
            rep.keys += n;
            checkKeys(leaf, n);
            int minKeys = (leaf.capacity() + 1) / 2;
            if (!isRoot && n < minKeys)
                report("occupancy", "warning", f.pid, "Leaf holds " + std::to_string(n) + " keys, minimum is " + std::to_string(minKeys));
            if (isRoot && n == 0)
                report("occupancy", "warning", f.pid, "Root leaf is empty");
            if (leafDepth == -1) leafDepth = f.depth;
            else if (leafDepth != f.depth)
                report("balanced", "error", f.pid, "Leaf at depth " + std::to_string(f.depth) + ", others at depth " + std::to_string(leafDepth));
            leavesInOrder.push_back(f.pid);
            leafLinks.push_back({f.pid, {leaf.prev(), leaf.next()}});
        } else {
            InternalPage<K> node(buf.data());
            int n = node.numKeys();
            if (n > node.capacity()) {
                report("occupancy", "error", f.pid, std::to_string(n) + " keys exceeds capacity " + std::to_string(node.capacity()));
                continue;
            }
            checkKeys(node, n);
            if (n == 0)
                report("occupancy", "error", f.pid, "Internal page has no separators (a single child)");
            int minKeys = (node.capacity() + 1) / 2;
            if (!isRoot && n > 0 && n < minKeys)
                report("occupancy", "warning", f.pid, "Internal page holds " + std::to_string(n) + " keys, minimum is " + std::to_string(minKeys));
            // Push children right-to-left so they pop in key order.
            for (int i = n; i >= 0; i--) {
                Frame c;
                c.pid = node.getChild(i);
                c.expectedParent = f.pid;
                c.depth = f.depth + 1;
                c.hasLo = i > 0 || f.hasLo;
                c.lo    = i > 0 ? node.getKey(i - 1) : f.lo;
                c.hasHi = i < n || f.hasHi;
                c.hi    = i < n ? node.getKey(i) : f.hi;
                stack.push_back(c);
            }
        }
    }

    // Leaf chain must mirror the in-order leaf sequence.
    for (size_t i = 0; i < leafLinks.size(); i++) {
        page_id_t id = leafLinks[i].first;
        page_id_t wantPrev = i == 0 ? INVALID_PAGE : leavesInOrder[i - 1];
        page_id_t wantNext = i + 1 == leavesInOrder.size() ? INVALID_PAGE : leavesInOrder[i + 1];
        if (leafLinks[i].second.first != wantPrev)
            report("leafchain", "error", id, "prev is " + pidStr(leafLinks[i].second.first) + ", expected " + pidStr(wantPrev));
        if (leafLinks[i].second.second != wantNext)
            report("leafchain", "error", id, "next is " + pidStr(leafLinks[i].second.second) + ", expected " + pidStr(wantNext));
    }
    if (!leavesInOrder.empty()) {
        // Keys must also increase across leaf boundaries.
        for (size_t i = 0; i + 1 < leavesInOrder.size(); i++) {
            pm_->peekPage(leavesInOrder[i], buf.data());
            LeafPage<K, V> a(buf.data());
            if (a.numKeys() == 0) continue;
            K last = a.getKey(a.numKeys() - 1);
            pm_->peekPage(leavesInOrder[i + 1], buf.data());
            LeafPage<K, V> b(buf.data());
            if (b.numKeys() > 0 && !(last < b.getKey(0)))
                report("leafchain", "error", leavesInOrder[i + 1], "first key " + fmt(b.getKey(0)) +
                       " is not greater than previous leaf's last key " + fmt(last));
        }
    }

    // Free list vs. reachable set.
    std::vector<bool> isFree(rep.numPages, false);
    page_id_t fl = pm_->freeListHead();
    int guard = 0;
    while (fl != INVALID_PAGE) {
        if (fl <= 0 || static_cast<uint32_t>(fl) >= rep.numPages) {
            report("freelist", "error", fl, "Free list points at out-of-range page " + pidStr(fl));
            break;
        }
        if (isFree[fl] || ++guard > static_cast<int>(rep.numPages)) {
            report("freelist", "error", fl, "Free list contains a cycle at page " + pidStr(fl));
            break;
        }
        isFree[fl] = true;
        if (refCount[fl] > 0)
            report("freelist", "error", fl, "Page " + pidStr(fl) + " is on the free list but still in the tree");
        pm_->peekPage(fl, buf.data());
        std::memcpy(&fl, buf.data(), sizeof(page_id_t));
    }
    for (uint32_t i = 1; i < rep.numPages; i++) {
        if (refCount[i] == 0 && !isFree[i])
            report("freelist", "warning", static_cast<page_id_t>(i),
                   "Page " + std::to_string(i) + " is neither in the tree nor on the free list (leaked)");
    }
    return rep;
}

template<typename K, typename V>
void BPlusTree<K, V>::pokePage(page_id_t id, int offset, const char* bytes, int len) {
    if (offset < 0 || len < 0 || offset + len > PAGE_SIZE)
        throw std::out_of_range("pokePage: range outside page");
    char* raw = pm_->pin(id, LatchMode::EXCLUSIVE);
    std::memcpy(raw + offset, bytes, len);
    pm_->unpin(id, true, LatchMode::EXCLUSIVE);
    pm_->flushAll();
}

template<typename K, typename V>
page_id_t BPlusTree<K, V>::leakPage() {
    page_id_t id;
    char* raw = pm_->newPage(id, LatchMode::EXCLUSIVE);
    LeafPage<K, V> leaf(raw);
    leaf.init(id, INVALID_PAGE);
    pm_->unpin(id, true, LatchMode::EXCLUSIVE);
    pm_->flushAll();
    return id;
}

template<typename K, typename V>
PageLayout BPlusTree<K, V>::layout() {
    PageLayout l;
    l.headerSize          = sizeof(PageHeader);
    l.leaf.prevOffset     = LeafPage<K, V>::PREV_OFFSET;
    l.leaf.nextOffset     = LeafPage<K, V>::NEXT_OFFSET;
    l.leaf.keysOffset     = LeafPage<K, V>::KEYS_OFFSET;
    l.leaf.valuesOffset   = LeafPage<K, V>::VALUES_OFFSET;
    l.leaf.keySize        = LeafPage<K, V>::KEY_SIZE;
    l.leaf.valSize        = LeafPage<K, V>::VAL_SIZE;
    l.leaf.maxKeys        = LeafPage<K, V>::MAX_KEYS;
    l.internal.keysOffset     = InternalPage<K>::KEYS_OFFSET;
    l.internal.childrenOffset = InternalPage<K>::CHILDREN_OFFSET;
    l.internal.keySize        = InternalPage<K>::KEY_SIZE;
    l.internal.maxKeys        = InternalPage<K>::MAX_KEYS;
    l.keyType = KeyTypeInfo<K>::name;
    l.valType = KeyTypeInfo<V>::name;
    return l;
}

#endif // B_PLUS_TREE_IMPL_H
