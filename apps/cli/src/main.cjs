#!/usr/bin/env node
/*
 * Purpose: Runs read-only local queries and publishes one complete CLI result while respecting output-stream failures.
 * Used by:
 *   - apps/desktop/packaging/docnest
 *   - tests/integration/agent-query-cli.test.cjs
 */
"use strict";

const { parseArguments, identifyInvocation, helpText } = require("./arguments.cjs");
const { classifyError, commandData, incompleteError, prepareOutput } = require("./output.cjs");

function loadServices(command) {
  const storage = require("../../../packages/storage/src/read-only-project-storage.cjs");
  const platform = require("../../../packages/platform-macos/src/read-only-files.cjs");
  const modules = {
    projects: ["project-catalog", "createProjectCatalog", "listProjects"],
    page: ["page-retrieval", "createPageRetrieval", "retrievePage"], search: ["keyword-search", "createKeywordSearch", "search"]
  };
  const [file, factory, method] = modules[command];
  const service = require(`../../../packages/storage/src/${file}.cjs`);
  return {
    types: { ...storage, ...platform, ...service },
    execute(context, args) {
      const reader = storage.createReadOnlyProjectStorage(context);
      const selected = service[factory]({ storage: reader });
      if (command === "projects") return selected[method]();
      if (command === "page") return selected[method]({ pageId: args.pageId, projectId: args.projectId, mode: args.path ? "path" : "content" });
      return selected[method]({ query: args.query, projectId: args.projectId, limit: args.limit });
    }
  };
}

// A single buffered write waits for its callback, including when write returns
// false. Error listeners are installed before parsing or any async query work.
async function run(argv, dependencies = {}) {
  const stdout = dependencies.stdout ?? process.stdout, stderr = dependencies.stderr ?? process.stderr;
  const streamErrors = new Map();
  const onStdoutError = (error) => { streamErrors.set(stdout, error); };
  const onStderrError = (error) => { streamErrors.set(stderr, error); };
  stdout.on("error", onStdoutError); stderr.on("error", onStderrError);
  const write = (stream, value) => new Promise((resolve, reject) => {
    if (streamErrors.has(stream)) { reject(streamErrors.get(stream)); return; }
    if (value.length === 0) { resolve(); return; }
    try { stream.write(value, (error) => error ? reject(error) : resolve()); }
    catch (error) { reject(error); }
  });
  let args = identifyInvocation(argv), types = {}, profile = null, prepared;
  try {
    try {
      args = parseArguments(argv);
      if (args.action === "help") prepared = { code: 0, publish: () => ({ stdout: helpText(args.command), stderr: "" }) };
      else if (args.action === "version") {
        const runtime = dependencies.runtime ?? require("./runtime-context.cjs");
        const version = runtime.resolveLayout().version;
        prepared = { code: 0, publish: () => ({ stdout: `${version}\n`, stderr: "" }) };
      } else {
        const runtime = dependencies.runtime ?? require("./runtime-context.cjs");
        const selection = runtime.selectProfile(args);
        profile = { selection: selection.selection, stateDirectory: null };
        const context = await runtime.resolveRuntime();
        const services = (dependencies.loadServices ?? loadServices)(args.command);
        types = services.types;
        const snapshot = await services.execute({ stateDirectory: selection.stateDirectory, helperExecutable: context.helperExecutable }, args);
        const complete = args.command !== "search" || snapshot.complete === true;
        const error = complete ? null : incompleteError(snapshot.error);
        prepared = prepareOutput(args, {
          data: commandData(args.command, snapshot.data), complete, error,
          profile: { selection: selection.selection, stateDirectory: snapshot.stateDirectory }
        });
        await snapshot.assertCurrent();
      }
    } catch (error) {
      prepared = prepareOutput(args, { error: classifyError(error, types), profile });
    }
    const output = prepared.publish();
    await write(stdout, output.stdout);
    await write(stderr, output.stderr);
    return prepared.code;
  } catch (error) {
    if (error?.code === "EPIPE" || [...streamErrors.values()].some((failure) => failure.code === "EPIPE")) return 141;
    // Do not attempt a second envelope on a failed output stream.
    try { await write(stderr, "[OUTPUT_FAILED] Command output could not be written.\n"); } catch { /* unavailable diagnostic stream */ }
    return 1;
  } finally {
    // Keep listeners through pending stream error events (write callbacks run first).
    setImmediate(() => { stdout.removeListener("error", onStdoutError); stderr.removeListener("error", onStderrError); });
  }
}

module.exports = { run };
if (require.main === module) run(process.argv.slice(2)).then((code) => { process.exitCode = code; });
