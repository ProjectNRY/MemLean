#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef _WIN32
#ifdef MEMLEAN_BUILD
#define MEMLEAN_API __declspec(dllexport)
#else
#define MEMLEAN_API __declspec(dllimport)
#endif
#else
#define MEMLEAN_API __attribute__((visibility("default")))
#endif

#ifdef __cplusplus
extern "C" {
#endif

// Call synchronously on one thread. Input and output are NUL-terminated UTF-8 JSON.
// Returns the required bytes including NUL, or 0 on failure. If the buffer is too
// small, call again with that many bytes. Both buffers belong to the caller.
MEMLEAN_API size_t memlean_check(const char *input, uint8_t *output, size_t capacity);

#ifdef __cplusplus
}
#endif
