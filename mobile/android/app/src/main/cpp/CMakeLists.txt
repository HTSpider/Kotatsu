cmake_minimum_required(VERSION 3.22.1)
project(kotatsunode)

# The prebuilt Node.js for Android (tools/get-libnode.cjs puts it in app/libnode).
set(LIBNODE ${CMAKE_SOURCE_DIR}/../../../libnode)
add_library(libnode SHARED IMPORTED)
set_target_properties(libnode PROPERTIES IMPORTED_LOCATION ${LIBNODE}/bin/${ANDROID_ABI}/libnode.so)

add_library(kotatsunode SHARED kotatsu-node.cpp)
target_include_directories(kotatsunode PRIVATE ${LIBNODE}/include/node)
find_library(log-lib log)
target_link_libraries(kotatsunode libnode ${log-lib})
