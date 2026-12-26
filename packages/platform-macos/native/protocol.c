/*
 * Purpose: Keeps native response/error encoding separate from path inspection and filesystem mutation.
 * Used by:
 *   - packages/platform-macos/src/native-helper-sources.cjs
 */
#include "internal.h"

const char *mutation_state_name(enum mutation_state state) {
    if (state == MUTATION_APPLIED) {
        return "applied";
    }
    if (state == MUTATION_UNKNOWN) {
        return "unknown";
    }
    return "not_applied";
}

const char *durability_state_name(enum durability_state state) {
    if (state == DURABILITY_UNKNOWN) {
        return "unknown";
    }
    if (state == DURABILITY_FAILED) {
        return "failed";
    }
    return "not_attempted";
}

void emit_error(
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

const char *error_code_for_errno(int system_error, enum error_context context) {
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

/* Translate platform failures without exposing paths or promoting a partially applied operation to success. */
int fail_errno(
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

int invalid_request(const char *operation) {
    emit_error(
        operation,
        "INVALID_ARGUMENT",
        0,
        MUTATION_NOT_APPLIED,
        DURABILITY_NOT_ATTEMPTED
    );
    return DOCNEST_EXIT_INVALID_REQUEST;
}
