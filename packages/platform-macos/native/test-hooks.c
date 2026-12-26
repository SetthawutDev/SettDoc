/*
 * Purpose: Provides deterministic fault/race injection in test builds and inert hooks in production.
 * Used by:
 *   - packages/platform-macos/src/native-helper-sources.cjs
 */
#include "internal.h"

#ifdef DOCNEST_SAFEFS_TEST_HOOKS
int parse_test_fd(const char *name) {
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

/* Separate file-descriptor handshakes make race tests deterministic; production builds never activate these injected delays. */
int test_pause(const char *ready_name, const char *continue_name) {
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

int test_pause_before_inspection(void) {
    return test_pause(
        "DOCNEST_SAFEFS_TEST_READY_FD",
        "DOCNEST_SAFEFS_TEST_CONTINUE_FD"
    );
}

int test_pause_after_inspection(void) {
    return test_pause(
        "DOCNEST_SAFEFS_TEST_AFTER_INSPECT_READY_FD",
        "DOCNEST_SAFEFS_TEST_AFTER_INSPECT_CONTINUE_FD"
    );
}

int test_errno_named(const char *name) {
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

int test_openat_errno(void) {
    return test_errno_named("DOCNEST_SAFEFS_TEST_OPENAT_ERRNO");
}

int test_rename_errno(void) {
    return test_errno_named("DOCNEST_SAFEFS_TEST_RENAME_ERRNO");
}

int test_fsync_errno(void) {
    return test_errno_named("DOCNEST_SAFEFS_TEST_FSYNC_ERRNO");
}
#else
int test_pause_before_inspection(void) {
    return 0;
}

int test_pause_after_inspection(void) {
    return 0;
}

int test_openat_errno(void) {
    return 0;
}

int test_rename_errno(void) {
    return 0;
}

int test_fsync_errno(void) {
    return 0;
}
#endif
