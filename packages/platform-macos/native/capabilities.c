/*
 * Purpose: Checks filesystem guarantees before an operation relies on atomic publication or exchange.
 * Used by:
 *   - packages/platform-macos/src/native-helper-sources.cjs
 */
#include "internal.h"

/* Feature availability is evidence about the mounted filesystem, not an assumption derived from the operating-system version. */
int read_capabilities(int root_fd, struct capability_result *result) {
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

/* Reject unsupported atomic primitives before a caller can mistake an ordinary filesystem operation for the required safety guarantee. */
int require_capability(int root_fd, const char *operation, bool require_swap) {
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

int operation_capability_check(const char *root_path) {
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
