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

static const char *mutation_state_name(enum mutation_state state) {
    if (state == MUTATION_APPLIED) {
        return "applied";
    }
    if (state == MUTATION_UNKNOWN) {
        return "unknown";
    }
    return "not_applied";
}

static const char *durability_state_name(enum durability_state state) {
    if (state == DURABILITY_UNKNOWN) {
        return "unknown";
    }
    if (state == DURABILITY_FAILED) {
        return "failed";
    }
    return "not_attempted";
}

static void emit_error(
    const char *operation,
    const char *code,
    int system_error,
    enum mutation_state mutation,
    enum durability_state durability
) {
    (void)printf(
        "{\"ok\":false,\"operation\":\"%s\",\"code\":\"%s\","
        "\"systemError\":%d,\"mutationState\":\"%s\",\"durability\":\"%s\"}\n",
        operation,
        code,
        system_error,
        mutation_state_name(mutation),
        durability_state_name(durability)
    );
}

static const char *error_code_for_errno(int system_error, enum error_context context) {
    if (system_error == ENOTSUP || system_error == EOPNOTSUPP || system_error == EXDEV) {
        return "UNSUPPORTED_FILESYSTEM";
    }
    if (system_error == EINVAL && context == ERROR_CONTEXT_REQUIRED_FILESYSTEM_PRIMITIVE) {
        return "UNSUPPORTED_FILESYSTEM";
    }
    if (system_error == ENOENT) {
        return "NOT_FOUND";
    }
    if (system_error == EEXIST) {
        return "ALREADY_EXISTS";
    }
    if (system_error == ELOOP) {
        return "PATH_UNSAFE";
    }
#ifdef ESTALE
    if (system_error == ESTALE) {
        return "IDENTITY_CHANGED";
    }
#endif
    return "OPERATION_FAILED";
}

static int fail_errno(
    const char *operation,
    int system_error,
    enum error_context context,
    enum mutation_state mutation,
    enum durability_state durability
) {
    emit_error(
        operation,
        error_code_for_errno(system_error, context),
        system_error,
        mutation,
        durability
    );
    return DOCNEST_EXIT_OPERATION_FAILED;
}

static bool has_control_character(const char *value) {
    const unsigned char *cursor = (const unsigned char *)value;
    while (*cursor != '\0') {
        if (*cursor < 0x20U || *cursor == 0x7fU) {
            return true;
        }
        cursor += 1;
    }
    return false;
}

static bool is_ascii_alpha(char value) {
    return (value >= 'A' && value <= 'Z') || (value >= 'a' && value <= 'z');
}

static bool is_ascii_scheme_character(char value) {
    return is_ascii_alpha(value)
        || (value >= '0' && value <= '9')
        || value == '+'
        || value == '-'
        || value == '.';
}

static bool has_scheme_absolute_prefix(const char *value) {
    const char *cursor;

    if (!is_ascii_alpha(value[0])) {
        return false;
    }
    cursor = value + 1;
    while (*cursor != '\0' && is_ascii_scheme_character(*cursor)) {
        cursor += 1;
    }
    return cursor[0] == ':' && cursor[1] == '/';
}

static bool valid_root_path(const char *root_path) {
    size_t length;

    if (root_path == NULL || root_path[0] != '/' || has_control_character(root_path)) {
        return false;
    }
    length = strlen(root_path);
    return length > 1U && length < (size_t)PATH_MAX;
}

static bool valid_relative_path(const char *relative_path) {
    const char *segment;
    const char *cursor;
    size_t length;

    if (relative_path == NULL || relative_path[0] == '\0' || relative_path[0] == '/') {
        return false;
    }
    if (has_control_character(relative_path) || strchr(relative_path, '\\') != NULL) {
        return false;
    }
    length = strlen(relative_path);
    if (length >= (size_t)PATH_MAX || relative_path[length - 1U] == '/') {
        return false;
    }
    if ((length >= 3U
            && is_ascii_alpha(relative_path[0])
            && relative_path[1] == ':'
            && relative_path[2] == '/')
        || has_scheme_absolute_prefix(relative_path)) {
        return false;
    }

    segment = relative_path;
    cursor = relative_path;
    for (;;) {
        if (*cursor == '/' || *cursor == '\0') {
            size_t segment_length = (size_t)(cursor - segment);
            if (segment_length == 0U
                || (segment_length == 1U && segment[0] == '.')
                || (segment_length == 2U && segment[0] == '.' && segment[1] == '.')) {
                return false;
            }
            if (*cursor == '\0') {
                break;
            }
            segment = cursor + 1;
        }
        cursor += 1;
    }
    return true;
}

static int open_root(const char *root_path, const char *operation) {
    int root_fd;
    struct stat status;

    if (!valid_root_path(root_path)) {
        emit_error(
            operation,
            "INVALID_ARGUMENT",
            0,
            MUTATION_NOT_APPLIED,
            DURABILITY_NOT_ATTEMPTED
        );
        return -1;
    }

    root_fd = open(root_path, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW_ANY);
    if (root_fd < 0) {
        (void)fail_errno(
            operation,
            errno,
            ERROR_CONTEXT_REQUIRED_FILESYSTEM_PRIMITIVE,
            MUTATION_NOT_APPLIED,
            DURABILITY_NOT_ATTEMPTED
        );
        return -1;
    }
    if (fstat(root_fd, &status) != 0) {
        int saved_errno = errno;
        (void)close(root_fd);
        (void)fail_errno(
            operation,
            saved_errno,
            ERROR_CONTEXT_GENERAL,
            MUTATION_NOT_APPLIED,
            DURABILITY_NOT_ATTEMPTED
        );
        return -1;
    }
    if (!S_ISDIR(status.st_mode)) {
        (void)close(root_fd);
        emit_error(
            operation,
            "INVALID_ARGUMENT",
            ENOTDIR,
            MUTATION_NOT_APPLIED,
            DURABILITY_NOT_ATTEMPTED
        );
        return -1;
    }
    return root_fd;
}

static int read_capabilities(int root_fd, struct capability_result *result) {
    struct attrlist attributes;
    struct capability_buffer buffer;
    uint32_t valid;
    uint32_t capabilities;

    (void)memset(&attributes, 0, sizeof(attributes));
    (void)memset(&buffer, 0, sizeof(buffer));
    attributes.bitmapcount = ATTR_BIT_MAP_COUNT;
    attributes.volattr = ATTR_VOL_CAPABILITIES;

    if (fgetattrlist(root_fd, &attributes, &buffer, sizeof(buffer), 0U) != 0) {
        return -1;
    }
    if (buffer.length < sizeof(buffer)) {
        errno = ENOTSUP;
        return -1;
    }

    valid = buffer.value.valid[VOL_CAPABILITIES_INTERFACES];
    capabilities = buffer.value.capabilities[VOL_CAPABILITIES_INTERFACES];
    result->exclusive_rename = (valid & VOL_CAP_INT_RENAME_EXCL) != 0U
        && (capabilities & VOL_CAP_INT_RENAME_EXCL) != 0U;
    result->atomic_swap = (valid & VOL_CAP_INT_RENAME_SWAP) != 0U
        && (capabilities & VOL_CAP_INT_RENAME_SWAP) != 0U;
    return 0;
}

static int require_capability(int root_fd, const char *operation, bool require_swap) {
    struct capability_result result;

    if (read_capabilities(root_fd, &result) != 0) {
        return fail_errno(
            operation,
            errno,
            ERROR_CONTEXT_REQUIRED_FILESYSTEM_PRIMITIVE,
            MUTATION_NOT_APPLIED,
            DURABILITY_NOT_ATTEMPTED
        );
    }
    if ((require_swap && !result.atomic_swap) || (!require_swap && !result.exclusive_rename)) {
        emit_error(
            operation,
            "UNSUPPORTED_FILESYSTEM",
            ENOTSUP,
            MUTATION_NOT_APPLIED,
            DURABILITY_NOT_ATTEMPTED
        );
        return DOCNEST_EXIT_OPERATION_FAILED;
    }
    return DOCNEST_EXIT_OK;
}

#ifdef DOCNEST_SAFEFS_TEST_HOOKS
static int parse_test_fd(const char *name) {
    const char *value = getenv(name);
    char *end = NULL;
    long parsed;

    if (value == NULL || value[0] == '\0') {
        return -1;
    }
    errno = 0;
    parsed = strtol(value, &end, 10);
    if (errno != 0 || end == value || *end != '\0' || parsed < 3L || parsed > 1024L) {
        errno = EINVAL;
        return -2;
    }
    return (int)parsed;
}

static int test_pause(const char *ready_name, const char *continue_name) {
    int ready_fd = parse_test_fd(ready_name);
    int continue_fd = parse_test_fd(continue_name);
    char signal = '1';

    if (ready_fd == -1 && continue_fd == -1) {
        return 0;
    }
    if (ready_fd < 0 || continue_fd < 0) {
        errno = EINVAL;
        return -1;
    }
    if (write(ready_fd, &signal, 1U) != 1) {
        return -1;
    }
    if (read(continue_fd, &signal, 1U) != 1) {
        return -1;
    }
    return 0;
}

static int test_pause_before_inspection(void) {
    return test_pause(
        "DOCNEST_SAFEFS_TEST_READY_FD",
        "DOCNEST_SAFEFS_TEST_CONTINUE_FD"
    );
}

static int test_pause_after_inspection(void) {
    return test_pause(
        "DOCNEST_SAFEFS_TEST_AFTER_INSPECT_READY_FD",
        "DOCNEST_SAFEFS_TEST_AFTER_INSPECT_CONTINUE_FD"
    );
}

static int test_errno_named(const char *name) {
    const char *value = getenv(name);

    if (value == NULL || value[0] == '\0') {
        return 0;
    }
    if (strcmp(value, "ENOTSUP") == 0) {
        return ENOTSUP;
    }
    if (strcmp(value, "EOPNOTSUPP") == 0) {
        return EOPNOTSUPP;
    }
    if (strcmp(value, "EXDEV") == 0) {
        return EXDEV;
    }
    if (strcmp(value, "EIO") == 0) {
        return EIO;
    }
    return EINVAL;
}

static int test_openat_errno(void) {
    return test_errno_named("DOCNEST_SAFEFS_TEST_OPENAT_ERRNO");
}

static int test_rename_errno(void) {
    return test_errno_named("DOCNEST_SAFEFS_TEST_RENAME_ERRNO");
}

static int test_fsync_errno(void) {
    return test_errno_named("DOCNEST_SAFEFS_TEST_FSYNC_ERRNO");
}
#else
static int test_pause_before_inspection(void) {
    return 0;
}

static int test_pause_after_inspection(void) {
    return 0;
}

static int test_openat_errno(void) {
    return 0;
}

static int test_rename_errno(void) {
    return 0;
}

static int test_fsync_errno(void) {
    return 0;
}
#endif

static int inspect_mutation_entry(int root_fd, const char *relative_path, struct stat *status) {
    int entry_fd;
    int injected_errno = test_openat_errno();

    if (injected_errno != 0) {
        errno = injected_errno;
        return -1;
    }
    entry_fd = openat(
        root_fd,
        relative_path,
        O_RDONLY | O_NONBLOCK | O_CLOEXEC | O_NOFOLLOW_ANY | O_RESOLVE_BENEATH
    );
    if (entry_fd < 0) {
        return -1;
    }
    if (fstat(entry_fd, status) != 0) {
        int saved_errno = errno;
        (void)close(entry_fd);
        errno = saved_errno;
        return -1;
    }
    (void)close(entry_fd);
    if (!S_ISREG(status->st_mode) && !S_ISDIR(status->st_mode)) {
        errno = ELOOP;
        return -1;
    }
    return 0;
}

static bool same_entry_identity(const struct stat *left, const struct stat *right) {
    return left->st_dev == right->st_dev
        && left->st_ino == right->st_ino
        && (left->st_mode & S_IFMT) == (right->st_mode & S_IFMT);
}

static int operation_capability_check(const char *root_path) {
    const char *operation = "capability_check";
    struct capability_result result;
    int root_fd = open_root(root_path, operation);

    if (root_fd < 0) {
        return DOCNEST_EXIT_OPERATION_FAILED;
    }
    if (read_capabilities(root_fd, &result) != 0) {
        int saved_errno = errno;
        (void)close(root_fd);
        return fail_errno(
            operation,
            saved_errno,
            ERROR_CONTEXT_REQUIRED_FILESYSTEM_PRIMITIVE,
            MUTATION_NOT_APPLIED,
            DURABILITY_NOT_ATTEMPTED
        );
    }
    (void)close(root_fd);

    (void)printf(
        "{\"ok\":true,\"operation\":\"capability_check\",\"capabilities\":{"
        "\"exclusiveRename\":\"%s\",\"atomicSwap\":\"%s\","
        "\"noFollowAny\":\"unknown\",\"resolveBeneath\":\"unknown\","
        "\"rootAnchored\":\"supported\"}}\n",
        result.exclusive_rename ? "supported" : "unsupported",
        result.atomic_swap ? "supported" : "unsupported"
    );
    return DOCNEST_EXIT_OK;
}

static int operation_inspect(const char *root_path, const char *relative_path) {
    const char *operation = "inspect";
    const char *type = "other";
    struct stat status;
    int entry_fd;
    int root_fd;

    if (!valid_relative_path(relative_path)) {
        emit_error(
            operation,
            "INVALID_ARGUMENT",
            0,
            MUTATION_NOT_APPLIED,
            DURABILITY_NOT_ATTEMPTED
        );
        return DOCNEST_EXIT_INVALID_REQUEST;
    }
    root_fd = open_root(root_path, operation);
    if (root_fd < 0) {
        return DOCNEST_EXIT_OPERATION_FAILED;
    }
    entry_fd = openat(
        root_fd,
        relative_path,
        O_RDONLY | O_NONBLOCK | O_CLOEXEC | O_NOFOLLOW_ANY | O_RESOLVE_BENEATH
    );
    if (entry_fd < 0) {
        int saved_errno = errno;
        (void)close(root_fd);
        if (saved_errno == ENOENT) {
            (void)printf(
                "{\"ok\":true,\"operation\":\"inspect\",\"entry\":{"
                "\"exists\":false,\"type\":null,\"device\":null,\"inode\":null,"
                "\"size\":null,\"evidenceScope\":\"live_transaction\"}}\n"
            );
            return DOCNEST_EXIT_OK;
        }
        return fail_errno(
            operation,
            saved_errno,
            ERROR_CONTEXT_REQUIRED_FILESYSTEM_PRIMITIVE,
            MUTATION_NOT_APPLIED,
            DURABILITY_NOT_ATTEMPTED
        );
    }
    if (fstat(entry_fd, &status) != 0) {
        int saved_errno = errno;
        (void)close(entry_fd);
        (void)close(root_fd);
        return fail_errno(
            operation,
            saved_errno,
            ERROR_CONTEXT_GENERAL,
            MUTATION_NOT_APPLIED,
            DURABILITY_NOT_ATTEMPTED
        );
    }
    (void)close(entry_fd);
    (void)close(root_fd);

    if (S_ISREG(status.st_mode)) {
        type = "file";
    } else if (S_ISDIR(status.st_mode)) {
        type = "directory";
    }
    (void)printf(
        "{\"ok\":true,\"operation\":\"inspect\",\"entry\":{"
        "\"exists\":true,\"type\":\"%s\",\"device\":\"%" PRIuMAX "\","
        "\"inode\":\"%" PRIuMAX "\",\"size\":\"%" PRIdMAX "\","
        "\"evidenceScope\":\"live_transaction\"}}\n",
        type,
        (uintmax_t)status.st_dev,
        (uintmax_t)status.st_ino,
        (intmax_t)status.st_size
    );
    return DOCNEST_EXIT_OK;
}

static bool expected_identity_matches(const struct stat *status, char *const expected[]) {
    char device[64];
    char inode[64];
    char size[64];
    if (!S_ISREG(status->st_mode) || status->st_nlink != 1) return false;
    (void)snprintf(device, sizeof(device), "%ju", (uintmax_t)status->st_dev);
    (void)snprintf(inode, sizeof(inode), "%ju", (uintmax_t)status->st_ino);
    (void)snprintf(size, sizeof(size), "%jd", (intmax_t)status->st_size);
    return strcmp(device, expected[0]) == 0 && strcmp(inode, expected[1]) == 0
        && strcmp(size, expected[2]) == 0;
}

static int operation_mutate(
    const char *operation,
    const char *root_path,
    const char *source_path,
    const char *destination_path,
    unsigned int rename_flags,
    bool require_swap,
    char *const expected[]
) {
    struct stat source_before;
    struct stat source_after;
    struct stat destination_before;
    struct stat destination_after;
    int root_fd;
    int result;
    int injected_errno;

    if (!valid_relative_path(source_path)
        || !valid_relative_path(destination_path)
        || strcmp(source_path, destination_path) == 0) {
        emit_error(
            operation,
            "INVALID_ARGUMENT",
            0,
            MUTATION_NOT_APPLIED,
            DURABILITY_NOT_ATTEMPTED
        );
        return DOCNEST_EXIT_INVALID_REQUEST;
    }
    root_fd = open_root(root_path, operation);
    if (root_fd < 0) {
        return DOCNEST_EXIT_OPERATION_FAILED;
    }
    result = require_capability(root_fd, operation, require_swap);
    if (result != DOCNEST_EXIT_OK) {
        (void)close(root_fd);
        return result;
    }

    if (test_pause_before_inspection() != 0) {
        int saved_errno = errno;
        (void)close(root_fd);
        return fail_errno(
            operation,
            saved_errno,
            ERROR_CONTEXT_GENERAL,
            MUTATION_NOT_APPLIED,
            DURABILITY_NOT_ATTEMPTED
        );
    }

    if (inspect_mutation_entry(root_fd, source_path, &source_before) != 0) {
        int saved_errno = errno;
        (void)close(root_fd);
        return fail_errno(
            operation,
            saved_errno,
            ERROR_CONTEXT_REQUIRED_FILESYSTEM_PRIMITIVE,
            MUTATION_NOT_APPLIED,
            DURABILITY_NOT_ATTEMPTED
        );
    }
    if (require_swap
        && inspect_mutation_entry(root_fd, destination_path, &destination_before) != 0) {
        int saved_errno = errno;
        (void)close(root_fd);
        return fail_errno(
            operation,
            saved_errno,
            ERROR_CONTEXT_REQUIRED_FILESYSTEM_PRIMITIVE,
            MUTATION_NOT_APPLIED,
            DURABILITY_NOT_ATTEMPTED
        );
    }

    if (expected != NULL && (!expected_identity_matches(&source_before, expected)
        || (require_swap && !expected_identity_matches(&destination_before, &expected[3]))
        || (!require_swap && (strcmp(expected[3], "absent") != 0
            || strcmp(expected[4], "absent") != 0 || strcmp(expected[5], "absent") != 0)))) {
        (void)close(root_fd);
        emit_error(operation, "IDENTITY_CHANGED", ESTALE, MUTATION_NOT_APPLIED, DURABILITY_NOT_ATTEMPTED);
        return DOCNEST_EXIT_OPERATION_FAILED;
    }

    if (test_pause_after_inspection() != 0) {
        int saved_errno = errno;
        (void)close(root_fd);
        return fail_errno(
            operation,
            saved_errno,
            ERROR_CONTEXT_GENERAL,
            MUTATION_NOT_APPLIED,
            DURABILITY_NOT_ATTEMPTED
        );
    }

    injected_errno = test_rename_errno();
    if (injected_errno != 0) {
        errno = injected_errno;
        result = -1;
    } else {
        result = renameatx_np(
            root_fd,
            source_path,
            root_fd,
            destination_path,
            rename_flags | RENAME_NOFOLLOW_ANY
        );
    }
    if (result != 0) {
        int saved_errno = errno;
        (void)close(root_fd);
        return fail_errno(
            operation,
            saved_errno,
            ERROR_CONTEXT_REQUIRED_FILESYSTEM_PRIMITIVE,
            MUTATION_NOT_APPLIED,
            DURABILITY_NOT_ATTEMPTED
        );
    }

    errno = 0;
    if (inspect_mutation_entry(root_fd, destination_path, &destination_after) != 0
        || !same_entry_identity(&source_before, &destination_after)
        || (require_swap
            && (inspect_mutation_entry(root_fd, source_path, &source_after) != 0
                || !same_entry_identity(&destination_before, &source_after)))) {
        int saved_errno = errno;
        if (saved_errno == 0) {
            saved_errno = ESTALE;
        }
        (void)close(root_fd);
        emit_error(
            operation,
            "IDENTITY_CHANGED",
            saved_errno,
            MUTATION_APPLIED,
            DURABILITY_UNKNOWN
        );
        return DOCNEST_EXIT_OPERATION_FAILED;
    }

    injected_errno = test_fsync_errno();
    if (injected_errno != 0) {
        errno = injected_errno;
        result = -1;
    } else {
        result = fsync(root_fd);
    }
    if (result != 0) {
        int saved_errno = errno;
        (void)close(root_fd);
        return fail_errno(
            operation,
            saved_errno,
            ERROR_CONTEXT_REQUIRED_FILESYSTEM_PRIMITIVE,
            MUTATION_APPLIED,
            DURABILITY_FAILED
        );
    }

    (void)close(root_fd);
    (void)printf(
        "{\"ok\":true,\"operation\":\"%s\",\"atomic\":true,"
        "\"mutationState\":\"applied\",\"durability\":\"unknown\"}\n",
        operation
    );
    return DOCNEST_EXIT_OK;
}

/* Remove only an empty directory via a no-follow, root-anchored parent handle. */
static int operation_remove_empty_directory(const char *root_path, const char *relative_path) {
    const char *operation = "remove_empty_directory";
    char parent_path[PATH_MAX];
    char *separator;
    const char *basename;
    int root_fd;
    int parent_fd;
    int saved_errno;
    struct stat status;

    if (!valid_relative_path(relative_path)) {
        emit_error(operation, "INVALID_ARGUMENT", 0, MUTATION_NOT_APPLIED, DURABILITY_NOT_ATTEMPTED);
        return DOCNEST_EXIT_INVALID_REQUEST;
    }
    root_fd = open_root(root_path, operation);
    if (root_fd < 0) return DOCNEST_EXIT_OPERATION_FAILED;
    (void)strcpy(parent_path, relative_path);
    separator = strrchr(parent_path, '/');
    basename = relative_path;
    parent_fd = root_fd;
    if (separator != NULL) {
        *separator = '\0';
        basename = strrchr(relative_path, '/') + 1;
        parent_fd = openat(root_fd, parent_path,
            O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW_ANY | O_RESOLVE_BENEATH);
        if (parent_fd < 0) {
            saved_errno = errno;
            (void)close(root_fd);
            return fail_errno(operation, saved_errno, ERROR_CONTEXT_GENERAL,
                MUTATION_NOT_APPLIED, DURABILITY_NOT_ATTEMPTED);
        }
    }
    if (fstatat(parent_fd, basename, &status, AT_SYMLINK_NOFOLLOW) != 0) {
        saved_errno = errno;
        if (parent_fd != root_fd) (void)close(parent_fd);
        (void)close(root_fd);
        return fail_errno(operation, saved_errno, ERROR_CONTEXT_GENERAL,
            MUTATION_NOT_APPLIED, DURABILITY_NOT_ATTEMPTED);
    }
    if (!S_ISDIR(status.st_mode)) {
        if (parent_fd != root_fd) (void)close(parent_fd);
        (void)close(root_fd);
        emit_error(operation, "PATH_UNSAFE", 0, MUTATION_NOT_APPLIED, DURABILITY_NOT_ATTEMPTED);
        return DOCNEST_EXIT_OPERATION_FAILED;
    }
    if (unlinkat(parent_fd, basename, AT_REMOVEDIR) != 0) {
        saved_errno = errno;
        if (parent_fd != root_fd) (void)close(parent_fd);
        (void)close(root_fd);
        if (saved_errno == ENOTEMPTY || saved_errno == EEXIST) {
            emit_error(operation, "DIRECTORY_NOT_EMPTY", saved_errno, MUTATION_NOT_APPLIED, DURABILITY_NOT_ATTEMPTED);
            return DOCNEST_EXIT_OPERATION_FAILED;
        }
        return fail_errno(operation, saved_errno, ERROR_CONTEXT_GENERAL,
            MUTATION_NOT_APPLIED, DURABILITY_NOT_ATTEMPTED);
    }
    if (parent_fd != root_fd) (void)close(parent_fd);
    (void)close(root_fd);
    (void)printf("{\"ok\":true,\"operation\":\"remove_empty_directory\",\"atomic\":true,"
        "\"mutationState\":\"applied\",\"durability\":\"unknown\"}\n");
    return DOCNEST_EXIT_OK;
}

static int invalid_request(const char *operation) {
    emit_error(
        operation,
        "INVALID_ARGUMENT",
        0,
        MUTATION_NOT_APPLIED,
        DURABILITY_NOT_ATTEMPTED
    );
    return DOCNEST_EXIT_INVALID_REQUEST;
}

int main(int argc, char *argv[]) {
    if (argc < 2) {
        return invalid_request("request");
    }
    if (strcmp(argv[1], "remove-empty-directory") == 0) {
        if (argc != 4) return invalid_request("remove_empty_directory");
        return operation_remove_empty_directory(argv[2], argv[3]);
    }
    if (strcmp(argv[1], "capability") == 0) {
        if (argc != 3) {
            return invalid_request("capability_check");
        }
        return operation_capability_check(argv[2]);
    }
    if (strcmp(argv[1], "inspect") == 0) {
        if (argc != 4) {
            return invalid_request("inspect");
        }
        return operation_inspect(argv[2], argv[3]);
    }
    if (strcmp(argv[1], "publish-exclusive") == 0) {
        if (argc != 5 && argc != 11) {
            return invalid_request("publish_exclusive");
        }
        return operation_mutate(
            "publish_exclusive",
            argv[2],
            argv[3],
            argv[4],
            RENAME_EXCL,
            false,
            argc == 11 ? &argv[5] : NULL
        );
    }
    if (strcmp(argv[1], "exchange") == 0) {
        if (argc != 5 && argc != 11) {
            return invalid_request("exchange_entries");
        }
        return operation_mutate(
            "exchange_entries",
            argv[2],
            argv[3],
            argv[4],
            RENAME_SWAP,
            true,
            argc == 11 ? &argv[5] : NULL
        );
    }
    if (strcmp(argv[1], "move-exclusive") == 0) {
        if (argc != 5 && argc != 11) {
            return invalid_request("move_exclusive");
        }
        return operation_mutate(
            "move_exclusive",
            argv[2],
            argv[3],
            argv[4],
            RENAME_EXCL,
            false,
            argc == 11 ? &argv[5] : NULL
        );
    }
    return invalid_request("request");
}
