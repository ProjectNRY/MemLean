#include <lean/lean.h>

#ifdef _WIN32
#define MEMLEAN_API __declspec(dllexport)
#else
#define MEMLEAN_API __attribute__((visibility("default")))
#endif

extern lean_obj_res initialize_memlean_MemLean_Bridge(uint8_t builtin);
extern lean_obj_res memlean_check_json(lean_obj_arg input);

// Synchronous, single-threaded ABI. All storage crossing the boundary belongs
// to the caller. Return bytes required (including NUL) or zero on init failure.
MEMLEAN_API size_t memlean_check(const char *input, uint8_t *output, size_t capacity) {
    static int initialized = 0;
    if (!initialized) {
        // The initializer emitted by the pinned Lean compiler initializes the runtime.
        lean_object *init = initialize_memlean_MemLean_Bridge(1);
        lean_io_mark_end_initialization();
        initialized = lean_io_result_is_ok(init) ? 1 : -1;
        lean_dec(init);
    }
    if (initialized < 0 || !input) return 0;

    // An @[export] function consumes the argument and returns an owned object.
    lean_object *result = memlean_check_json(lean_mk_string(input));
    size_t size = lean_string_size(result);
    if (output && capacity >= size)
        __builtin_memcpy(output, lean_string_cstr(result), size);
    lean_dec(result);
    return size;
}
