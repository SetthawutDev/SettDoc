/*
 * Purpose: Declares the private native cross-file interface; the executable request/response protocol remains stable.
 * Used by:
 *   - packages/platform-macos/native/capabilities.c
 *   - packages/platform-macos/native/docnest-safe-filesystem.c
 *   - packages/platform-macos/native/operations.c
 *   - packages/platform-macos/native/paths.c
 *   - packages/platform-macos/native/protocol.c
 *   - packages/platform-macos/native/test-hooks.c
 *   - packages/platform-macos/src/native-helper-sources.cjs
 */
#ifndef DOCNEST_SAFEFS_INTERNAL_H
#define DOCNEST_SAFEFS_INTERNAL_H
#if !defined(__APPLE__)
#error "DocNest SafeFilesystem requires macOS."
#endif

/*
 * This helper provides atomic namespace primitives only. A successful syscall
 * is reported separately from durability because path resolution races mean a
 * retained directory descriptor cannot prove it names the directory mutated by
 * renameatx_np. Storage owns staging, durable intent, and recovery.
 */

#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/attr.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

#ifndef PATH_MAX
#define PATH_MAX 1024
#endif

enum {
    DOCNEST_EXIT_OK = 0,
    DOCNEST_EXIT_OPERATION_FAILED = 1,
    DOCNEST_EXIT_INVALID_REQUEST = 64
};

enum error_context {
    ERROR_CONTEXT_GENERAL,
    ERROR_CONTEXT_REQUIRED_FILESYSTEM_PRIMITIVE
};

enum mutation_state {
    MUTATION_APPLIED,
    MUTATION_NOT_APPLIED,
    MUTATION_UNKNOWN
};

enum durability_state {
    DURABILITY_NOT_ATTEMPTED,
    DURABILITY_UNKNOWN,
    DURABILITY_FAILED
};

struct capability_result {
    bool exclusive_rename;
    bool atomic_swap;
};

struct capability_buffer {
    uint32_t length;
    vol_capabilities_attr_t value;
};


// Private translation-unit interface; the executable JSON protocol is unchanged.
const char *mutation_state_name(enum mutation_state state);
const char *durability_state_name(enum durability_state state);
void emit_error(
    const char *operation,
    const char *code,
    int system_error,
    enum mutation_state mutation,
    enum durability_state durability
);
const char *error_code_for_errno(int system_error, enum error_context context);
int fail_errno(
    const char *operation,
    int system_error,
    enum error_context context,
    enum mutation_state mutation,
    enum durability_state durability
);
bool has_control_character(const char *value);
bool is_ascii_alpha(char value);
bool is_ascii_scheme_character(char value);
bool has_scheme_absolute_prefix(const char *value);
bool valid_root_path(const char *root_path);
bool valid_relative_path(const char *relative_path);
int open_root(const char *root_path, const char *operation);
int read_capabilities(int root_fd, struct capability_result *result);
int require_capability(int root_fd, const char *operation, bool require_swap);
int parse_test_fd(const char *name);
int test_pause(const char *ready_name, const char *continue_name);
int test_pause_before_inspection(void);
int test_pause_after_inspection(void);
int test_errno_named(const char *name);
int test_openat_errno(void);
int test_rename_errno(void);
int test_fsync_errno(void);
int inspect_mutation_entry(int root_fd, const char *relative_path, struct stat *status);
bool same_entry_identity(const struct stat *left, const struct stat *right);
int operation_capability_check(const char *root_path);
int operation_inspect(const char *root_path, const char *relative_path);
bool expected_identity_matches(const struct stat *status, char *const expected[]);
int operation_mutate(
    const char *operation,
    const char *root_path,
    const char *source_path,
    const char *destination_path,
    unsigned int rename_flags,
    bool require_swap,
    char *const expected[]
);
int operation_remove_empty_directory(const char *root_path, const char *relative_path);
int invalid_request(const char *operation);
#endif
