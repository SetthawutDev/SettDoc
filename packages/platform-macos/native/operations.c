/*
 * Purpose: Executes native checked inspection and namespace operations while reporting mutation separately from durability.
 * Used by:
 *   - packages/platform-macos/src/native-helper-sources.cjs
 */
#include "internal.h"

/* Open beneath the retained root descriptor and compare object identity so a path replacement cannot masquerade as the inspected file. */
int operation_inspect(const char *root_path, const char *relative_path) {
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

/* Validate both participants and expected identities before the single checked namespace operation; uncertainty is reported instead of falling back to copy/delete. */
int operation_mutate(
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

/* A managed directory may contain unrelated files; only an anchored empty-directory operation can remove it without extending cleanup authority. */
int operation_remove_empty_directory(const char *root_path, const char *relative_path) {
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
