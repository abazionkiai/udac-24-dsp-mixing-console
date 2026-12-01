# Pure-CMake binary asset embedder (zero Python/Node build dependency).
# Inputs: -DIN_FILE=... -DOUT_CPP=... -DOUT_H=... -DSYM_NAME=...
if(NOT DEFINED IN_FILE OR NOT DEFINED OUT_CPP OR NOT DEFINED OUT_H OR NOT DEFINED SYM_NAME)
  message(FATAL_ERROR "embed_binary.cmake requires IN_FILE, OUT_CPP, OUT_H, SYM_NAME")
endif()

file(READ "${IN_FILE}" HEX_DATA HEX)
string(LENGTH "${HEX_DATA}" HEX_LEN)
math(EXPR BYTE_LEN "${HEX_LEN} / 2")

string(REGEX REPLACE "([0-9a-f][0-9a-f])" "0x\\1," BYTE_LIST "${HEX_DATA}")
# Break lines every ~16 bytes (80 chars) so MSVC/GCC compile quickly.
string(REGEX REPLACE "(0x[0-9a-f][0-9a-f],0x[0-9a-f][0-9a-f],0x[0-9a-f][0-9a-f],0x[0-9a-f][0-9a-f],0x[0-9a-f][0-9a-f],0x[0-9a-f][0-9a-f],0x[0-9a-f][0-9a-f],0x[0-9a-f][0-9a-f],0x[0-9a-f][0-9a-f],0x[0-9a-f][0-9a-f],0x[0-9a-f][0-9a-f],0x[0-9a-f][0-9a-f],0x[0-9a-f][0-9a-f],0x[0-9a-f][0-9a-f],0x[0-9a-f][0-9a-f],0x[0-9a-f][0-9a-f],)" "\\1\n  " BYTE_LINES "${BYTE_LIST}")

get_filename_component(OUT_H_DIR "${OUT_H}" DIRECTORY)
get_filename_component(OUT_CPP_DIR "${OUT_CPP}" DIRECTORY)
file(MAKE_DIRECTORY "${OUT_H_DIR}" "${OUT_CPP_DIR}")

file(WRITE "${OUT_H}"
"// Auto-generated from ${IN_FILE} — do not edit.\n"
"#pragma once\n"
"#include <cstddef>\n"
"#include <cstdint>\n\n"
"namespace udac::assets {\n"
"extern const uint8_t ${SYM_NAME}_data[];\n"
"extern const size_t ${SYM_NAME}_size;\n"
"}  // namespace udac::assets\n")

file(WRITE "${OUT_CPP}"
"// Auto-generated from ${IN_FILE} — do not edit.\n"
"#include \"${OUT_H}\"\n\n"
"namespace udac::assets {\n"
"const uint8_t ${SYM_NAME}_data[] = {\n  ${BYTE_LINES}\n};\n"
"const size_t ${SYM_NAME}_size = ${BYTE_LEN};\n"
"}  // namespace udac::assets\n")
