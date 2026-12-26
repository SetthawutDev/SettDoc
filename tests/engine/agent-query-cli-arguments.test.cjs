/*
 * Purpose: Checks agent query cli arguments behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseArguments: parse, identifyInvocation, helpText, CliError } = require("../../apps/cli/src/arguments.cjs");
const { display, classifyError, exitCode } = require("../../apps/cli/src/output.cjs");
const PAGE = "AbCdEf01-2345-6789-abcd-ef0123456789";

for (const command of ["projects", "page", "search"]) test(`parses ${command}, common option positions and equals forms`, () => {
  const operand = command === "projects" ? [] : [command === "page" ? PAGE : " release  notes "];
  for (const args of [["--state-dir", "/Profile 文", "--json", command, ...operand],
    [command, ...operand, "--json", "--state-dir=/Profile 文"]]) {
    const p = parse(args);
    assert.equal(p.command, command); assert.equal(p.stateDirectory, "/Profile 文"); assert.equal(p.json, true);
    if (command === "search") assert.equal(p.query, " release  notes ");
  }
});
test("project aliases, opaque IDs, numeric boundaries and terminator", () => {
  for (const id of [PAGE, PAGE.replace(/-/g, ""), "legacy-project", "-opaque-id", "a".repeat(256)]) {
    assert.equal(parse(["page", PAGE, `--project=${id}`]).projectId, id);
  }
  for (const [raw, limit] of [["1", 1], ["100", 100], ["00020", 20]]) {
    assert.equal(parse(["--limit", raw, "search", "query"]).limit, limit);
  }
  assert.equal(parse(["search", "--", "--json"]).query, "--json");
  assert.equal(parse(["search", "--", "--json"]).json, false);
  assert.equal(parse(["search", "--", "-keyword"]).query, "-keyword");
  assert.equal(parse(["page", PAGE, "--path"]).path, true);
  assert.equal(parse(["search", "query"]).limit, 20);
});
for (const args of [[], ["--help"], ["page", "--help"], ["search", "--help"], ["projects", "--help"],
  ["page", "not-an-id", "--help"], ["search", "\n", "--limit=bad", "--state-dir=relative", "--help"]]) {
  test(`help bypasses domain/profile validation ${JSON.stringify(args)}`, () => {
    assert.equal(parse(args).action, "help");
    for (const word of ["projects", "page", "search", "--json", "--state-dir", "--project", "--limit", "--path", "--qa", "stderr", "production", "incomplete", "userData"]) assert.ok(helpText(parse(args).command).includes(word));
  });
}
test("standalone version", () => assert.equal(parse(["--version"]).action, "version"));

const badSyntax = [["sync"], ["PROJECTS"], ["proj"], ["--json"], ["--unknown", "--help"], ["-h"],
  ["page"], ["search"], ["projects", "extra"], ["search", "a", "b"], ["projects", "--project=x"],
  ["projects", "--limit=1"], ["search", "a", "--path"], ["page", PAGE, "--limit=1"],
  ["page", PAGE, "--path", "--json"], ["--help", "--json"], ["--version", "--json"], ["--help", "--version"],
  ["projects", "--version"], ["--version", "--state-dir=/tmp"], ["--qa", "projects"],
  ["projects", "--json=true"], ["page", PAGE, "--path=false"], ["projects", "--json", "--json"],
  ["search", "x", "--project=a", "--project=a"], ["projects", "--state-dir=/tmp", "--state-dir=/tmp"],
  ["search", "x", "--limit=1", "--limit=1"], ["--help", "--help"], ["--version", "--version"],
  ["page", PAGE, "--path", "--path"], ["search", "x", "--project"], ["projects", "--state-dir="],
  ["search", "x", "--project="], ["search", "x", "--limit="], ["search", "--json", "--project", "--json"],
  ["projects", "extra", "--help"], ["page", PAGE, "extra", "--help"], ["projects", "--project=x", "--help"]];
for (const args of badSyntax) test(`rejects syntax ${JSON.stringify(args)}`, () => {
  assert.throws(() => parse(args), { code: "INVALID_ARGUMENTS" });
});
for (const value of ["", "abc", ` ${PAGE}`, `${PAGE}\n`, "https://notion.so/" + PAGE, "../" + PAGE, PAGE + "f", "z".repeat(32)]) {
  test(`invalid page ${JSON.stringify(value)}`, () => assert.throws(() => parse(["page", value]), { code: "INVALID_PAGE_ID" }));
}
for (const value of [" ", " a", "a ", ".", "..", "a/b", "a\\b", "a\n", "a\x85", "\ud800", "a".repeat(257)]) {
  test(`invalid project ${JSON.stringify(value)}`, () => assert.throws(() => parse(["search", "a", `--project=${value}`]), { code: "INVALID_IDENTITY" }));
}
for (const value of ["", " ", "\n", "x\x1b", "x\x85", "x\u2028", "x\u2029", "\udfff", "😀".repeat(513), " " + "a".repeat(512)]) {
  test(`invalid query ${JSON.stringify(value.slice(0, 20))}`, () => assert.throws(() => parse(["search", value]), { code: "INVALID_QUERY" }));
}
test("query limit counts Unicode code points before trim", () => {
  assert.equal(parse(["search", "😀".repeat(512)]).query.length, 1024);
  assert.equal(parse(["search", "  a  b  "]).query, "  a  b  ");
});
for (const value of ["0", "101", "-1", "+1", "1.0", "1e1", "0x10", " 1", "1 ", "1\n", "NaN", "9".repeat(400)]) {
  test(`invalid limit ${JSON.stringify(value.slice(0, 20))}`, () => assert.throws(() => parse(["search", "x", `--limit=${value}`]), { code: "INVALID_LIMIT" }));
}
for (const value of ["relative", "~/Library", " /absolute", "/absolute ", "/a/../b", "/a/./b", "/a\x00", "/a\x85", "/a\ud800"]) {
  test(`invalid profile ${JSON.stringify(value)}`, () => assert.throws(() => parse(["projects", `--state-dir=${value}`]), { code: "INVALID_STATE_DIR" }));
}
test("error JSON detection respects values and terminator", () => {
  for (const args of [["search", "--", "--json"], ["search", "x", "--project=--json"], ["--state-dir=--json", "projects"], ["projects", "--json=true"]]) assert.equal(identifyInvocation(args).json, false);
  assert.deepEqual(identifyInvocation(["--unknown", "page", PAGE, "--json"]), { command: "page", json: true });
  assert.deepEqual(identifyInvocation(["unknown", "--json"]), { command: null, json: true });
});
test("display escapes terminal controls/bidi/backslash unambiguously", () => {
  assert.equal(display("x\\u001b\x1b\x85\u2028\u202e\u2066文"), "x\\\\u001b\\u001b\\u0085\\u2028\\u202e\\u2066文");
});
test("private errors and fake codes are never trusted; CLI messages reconstructed", () => {
  const privateError = Object.assign(new Error("PRIVATE_TOKEN"), { code: "SNAPSHOT_CHANGED", cause: "PRIVATE_TOKEN", details: { path: "PRIVATE_TOKEN" } });
  const result = classifyError(privateError);
  assert.deepEqual(result, { code: "CLI_FAILED", message: "The command could not be completed safely.", retryable: false, details: null });
  const own = new CliError("INVALID_ARGUMENTS"); own.message = "PRIVATE_TOKEN";
  assert.doesNotMatch(JSON.stringify(classifyError(own)), /PRIVATE_TOKEN/);
  for (const [code, status] of [["CLI_FAILED", 1], ["OUTPUT_FAILED", 1], ["PROFILE_REQUIRED", 2], ["INVALID_IDENTITY", 2],
    ["PAGE_NOT_FOUND", 3], ["PAGE_NOT_SYNCED", 3], ["PROJECT_NOT_FOUND", 3], ["AMBIGUOUS_PAGE", 4], ["INCOMPLETE_QUERY", 5], ["SEARCH_RESOURCE_LIMIT", 5]]) assert.equal(exitCode({ code }), status);
  assert.equal(exitCode(null), 0);
});
