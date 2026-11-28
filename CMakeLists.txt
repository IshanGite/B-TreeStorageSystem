cmake_minimum_required(VERSION 3.20)

project(BTreeStorageSystem LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

add_executable(BTreeStorageSystem
    src/test.cpp
    src/b_plus_tree.cpp
    src/page_manager.cpp
)
add_executable(test1
    
    src/b_plus_tree.cpp
    src/page_manager.cpp
    src/test1.cpp
)

add_executable(PageManagerTest
    src/test_page_manager.cpp
    
    src/page_manager.cpp
)

target_include_directories(BTreeStorageSystem PRIVATE
    include
    src/include)

target_include_directories(test1 PRIVATE
    include
    src/include)

target_include_directories(PageManagerTest PRIVATE
    include
    src/include)

# mysql_cli needs replxx; skip it (instead of failing the whole build) if absent.
find_library(REPLXX_LIB replxx)
if(REPLXX_LIB)
    add_executable(mysql_cli
        src/mysql_cli.cpp
        src/b_plus_tree.cpp
        src/page_manager.cpp
    )
    target_include_directories(mysql_cli PRIVATE
        include
        src/include)
    target_link_libraries(mysql_cli PRIVATE ${REPLXX_LIB})
else()
    message(STATUS "replxx not found: skipping mysql_cli (brew install replxx / apt install libreplxx-dev)")
endif()

add_executable(test_sql
    src/test_sql.cpp
    src/b_plus_tree.cpp
    src/page_manager.cpp
)
target_include_directories(test_sql PRIVATE
    include
    src/include)

# ── Web visualiser backend ───────────────────────────────────────────────────
# HTTP/JSON API over the same SqlEngine; serves web/dist if it has been built.
find_package(Threads REQUIRED)
add_executable(btree_server
    server/btree_server.cpp
    src/b_plus_tree.cpp
    src/page_manager.cpp
)
target_include_directories(btree_server PRIVATE
    include
    src/include
    third_party)
target_link_libraries(btree_server PRIVATE Threads::Threads)
