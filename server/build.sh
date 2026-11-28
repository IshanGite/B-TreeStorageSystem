#!/usr/bin/env sh
# Build the visualiser backend without CMake. Run from the repository root:
#   ./server/build.sh && ./build/btree_server
set -e
cd "$(dirname "$0")/.."
mkdir -p build
CXX="${CXX:-c++}"
echo "compiling build/btree_server with $CXX ..."
"$CXX" -std=c++20 -O2 -Iinclude -Ithird_party \
  -o build/btree_server \
  server/btree_server.cpp src/b_plus_tree.cpp src/page_manager.cpp \
  -pthread
echo "done → ./build/btree_server   (then open http://localhost:8080)"
