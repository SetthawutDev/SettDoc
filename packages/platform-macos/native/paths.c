/*
 * Purpose: Validates contained paths and opens anchored objects without following unsafe links.
 * Used by:
 *   - packages/platform-macos/src/native-helper-sources.cjs
 */
#include "internal.h"

bool has_control_character(const char *value) {
    const unsigned char *cursor = (const unsigned char *)value;
    while (*cursor != '\0') {
        if (*cursor < 0x20U || *cursor == 0x7fU) {
            return true;
        }
        cursor += 1;
    }
    return false;
}

bool is_ascii_alpha(char value) {
    return (value >= 'A' && value <= 'Z') || (value >= 'a' && value <= 'z');
}

bool is_ascii_scheme_character(char value) {
    return is_ascii_alpha(value)
        || (value >= '0' && value <= '9')
        || value == '+'
        || value == '-'
        || value == '.';
}

bool has_scheme_absolute_prefix(const char *value) {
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

bool valid_root_path(const char *root_path) {
    size_t length;

    if (root_path == NULL || root_path[0] != '/' || has_control_character(root_path)) {
        return false;
    }
    length = strlen(root_path);
    return length > 1U && length < (size_t)PATH_MAX;
}

/* Reject escape and ambiguous path forms before crossing the native boundary rather than relying on string normalization after opening a file. */
bool valid_relative_path(const char *relative_path) {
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

/* The retained descriptor anchors subsequent path resolution; following a symlink here would invalidate every later containment check. */
int open_root(const char *root_path, const char *operation) {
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

/* Test hooks deliberately pause around inspection so races can be reproduced without weakening the production identity checks. */
int inspect_mutation_entry(int root_fd, const char *relative_path, struct stat *status) {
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

bool same_entry_identity(const struct stat *left, const struct stat *right) {
    return left->st_dev == right->st_dev
        && left->st_ino == right->st_ino
        && (left->st_mode & S_IFMT) == (right->st_mode & S_IFMT);
}

/* The caller supplies evidence about the intended inode; a newly created object at the same path is not an authorized replacement. */
bool expected_identity_matches(const struct stat *status, char *const expected[]) {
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
