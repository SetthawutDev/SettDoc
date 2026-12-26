/*
 * Purpose: Checks macos keychain credential store behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const {
  CREDENTIAL_ERROR_CODES,
  assertNotionCredentialStore,
} = require("../../packages/platform-macos/src/notion-credential-store.cjs");
const {
  KEYCHAIN_IDENTITY,
  MacOSKeychainCredentialStore,
  SECURITY_ITEM_NOT_FOUND_EXIT_CODE,
} = require("../../packages/platform-macos/src/macos-keychain-credential-store.cjs");
const {
  SECURITY_EXECUTABLE,
} = require("../../packages/platform-macos/src/security-command-executor.cjs");

function runtimeCredential() {
  return randomBytes(24).toString("hex");
}

function fakeKeychainExecutor(options = {}) {
  let credential = options.credential ?? null;
  const calls = [];
  let expectedStoredCredential = null;
  let receivedExpectedCredential = false;

  return {
    calls,
    expectStoredCredential(value) {
      expectedStoredCredential = value;
    },
    replaceCredential(value) {
      credential = value;
    },
    get receivedExpectedCredential() {
      return receivedExpectedCredential;
    },
    executor: {
      async execute(request) {
        const sensitive = new Set(request.sensitiveArgumentIndexes || []);
        calls.push(Object.freeze({
          executable: request.executable,
          command: request.args[0],
          args: Object.freeze(request.args.map((argument, index) =>
            sensitive.has(index) ? "<redacted>" : argument)),
          shell: request.shell,
          maxOutputBytes: request.maxOutputBytes,
          sensitiveArgumentIndexes: Object.freeze([...(request.sensitiveArgumentIndexes || [])]),
        }));

        if (typeof options.execute === "function") return options.execute(request);
        if (request.args[0] === "add-generic-password") {
          const credentialIndex = request.args.indexOf("-w") + 1;
          credential = request.args[credentialIndex];
          receivedExpectedCredential = credential === expectedStoredCredential;
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        if (request.args[0] === "find-generic-password") {
          return credential === null
            ? { exitCode: SECURITY_ITEM_NOT_FOUND_EXIT_CODE, stdout: "", stderr: "" }
            : { exitCode: 0, stdout: `${credential}\n`, stderr: "" };
        }
        if (request.args[0] === "delete-generic-password") {
          if (credential === null) {
            return { exitCode: SECURITY_ITEM_NOT_FOUND_EXIT_CODE, stdout: "", stderr: "" };
          }
          credential = null;
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        return { exitCode: 1, stdout: "", stderr: "" };
      },
    },
  };
}

function storeFor(fake) {
  return new MacOSKeychainCredentialStore({ executor: fake.executor });
}

test("the Notion credential-store contract is exactly store, read, and delete", () => {
  const fake = fakeKeychainExecutor();
  const store = storeFor(fake);

  assert.strictEqual(assertNotionCredentialStore(store), store);
  assert.equal(typeof store.storeToken, "function");
  assert.equal(typeof store.readToken, "function");
  assert.equal(typeof store.deleteToken, "function");
  assert.equal(Object.hasOwn(store, "hasToken"), false);
});

test("empty credential input is rejected before process execution", async () => {
  const fake = fakeKeychainExecutor();

  await assert.rejects(
    storeFor(fake).storeToken(""),
    (error) => error.code === CREDENTIAL_ERROR_CODES.INVALID_INPUT
      && error.operation === "store_token",
  );
  assert.equal(fake.calls.length, 0);
});

test("whitespace-only credential input is rejected before process execution", async () => {
  const fake = fakeKeychainExecutor();

  await assert.rejects(
    storeFor(fake).storeToken(" \t\n "),
    (error) => error.code === CREDENTIAL_ERROR_CODES.INVALID_INPUT,
  );
  assert.equal(fake.calls.length, 0);
});

test("store passes the credential only to the injected secure execution boundary", async () => {
  const credential = runtimeCredential();
  const fake = fakeKeychainExecutor();
  fake.expectStoredCredential(credential);

  await storeFor(fake).storeToken(credential);

  assert.equal(fake.receivedExpectedCredential, true);
  assert.equal(JSON.stringify(fake.calls).includes(credential), false);
  assert.deepEqual(fake.calls[0].sensitiveArgumentIndexes, [7]);
  assert.equal(fake.calls[0].args[7], "<redacted>");
});

test("store succeeds without returning the credential", async () => {
  const fake = fakeKeychainExecutor();
  const result = await storeFor(fake).storeToken(runtimeCredential());

  assert.equal(result, undefined);
});

test("read returns the credential supplied by the fake executor", async () => {
  const credential = runtimeCredential();
  const fake = fakeKeychainExecutor({ credential });
  const returned = await storeFor(fake).readToken();

  assert.equal(returned === credential, true);
  assert.equal(fake.calls[0].command, "find-generic-password");
});

test("a missing credential maps to the structured not-found error", async () => {
  const fake = fakeKeychainExecutor();

  await assert.rejects(
    storeFor(fake).readToken(),
    (error) => error.code === CREDENTIAL_ERROR_CODES.NOT_FOUND
      && error.operation === "read_token",
  );
});

test("delete targets only the deterministic DocNest Notion credential", async () => {
  const fake = fakeKeychainExecutor({ credential: runtimeCredential() });

  assert.equal(await storeFor(fake).deleteToken(), true);
  assert.deepEqual(fake.calls[0].args, [
    "delete-generic-password",
    "-s",
    KEYCHAIN_IDENTITY.service,
    "-a",
    KEYCHAIN_IDENTITY.account,
  ]);
});

test("deleting an already-missing credential deterministically returns false", async () => {
  const fake = fakeKeychainExecutor();

  assert.equal(await storeFor(fake).deleteToken(), false);
  assert.equal(fake.calls.length, 1);
});

test("executor operational failure maps to a safe structured error", async () => {
  const fake = fakeKeychainExecutor({
    async execute() { return { exitCode: 1, stdout: "", stderr: "failure" }; },
  });

  await assert.rejects(
    storeFor(fake).readToken(),
    (error) => error.code === CREDENTIAL_ERROR_CODES.OPERATION_FAILED
      && error.operation === "read_token",
  );
});

test("an unavailable execution boundary maps separately from operation failure", async () => {
  const unavailable = new Error("executable unavailable");
  unavailable.code = "ENOENT";
  const fake = fakeKeychainExecutor({
    async execute() { throw unavailable; },
  });

  await assert.rejects(
    storeFor(fake).readToken(),
    (error) => error.code === CREDENTIAL_ERROR_CODES.KEYCHAIN_UNAVAILABLE
      && error.operation === "read_token",
  );
});

test("unexpected executor response shapes fail safely", async () => {
  const fake = fakeKeychainExecutor({
    async execute() { return { code: 0, output: runtimeCredential() }; },
  });

  await assert.rejects(
    storeFor(fake).readToken(),
    (error) => error.code === CREDENTIAL_ERROR_CODES.OPERATION_FAILED,
  );
});

test("raw credentials and command output are absent from error messages and safe call records", async () => {
  const credential = runtimeCredential();
  const fake = fakeKeychainExecutor({
    async execute() { return { exitCode: 2, stdout: credential, stderr: credential }; },
  });
  let failure;
  try {
    await storeFor(fake).storeToken(credential);
  } catch (error) {
    failure = error;
  }

  assert.equal(failure.code, CREDENTIAL_ERROR_CODES.OPERATION_FAILED);
  assert.equal(failure.message.includes(credential), false);
  assert.equal(JSON.stringify(failure).includes(credential), false);
  assert.equal(JSON.stringify(fake.calls).includes(credential), false);
  assert.equal(Object.hasOwn(failure, "cause"), false);
});

test("every command uses an argument array and explicitly disables shell execution", async () => {
  const fake = fakeKeychainExecutor({ credential: runtimeCredential() });
  const store = storeFor(fake);
  await store.storeToken(runtimeCredential());
  await store.readToken();
  await store.deleteToken();

  assert.equal(fake.calls.length, 3);
  assert.equal(fake.calls.every((call) => Array.isArray(call.args)), true);
  assert.equal(fake.calls.every((call) => call.shell === false), true);
  assert.equal(fake.calls.every((call) => call.executable === SECURITY_EXECUTABLE), true);
});

test("service and account identity are deterministic, centralized, and immutable", () => {
  assert.deepEqual(KEYCHAIN_IDENTITY, {
    service: "DocNest",
    account: "Notion Integration Token",
  });
  assert.equal(Object.isFrozen(KEYCHAIN_IDENTITY), true);
});

test("adapter operations do not write settings or modify project manifests", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-keychain-boundary-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const settingsPath = path.join(root, "state", "settings.json");
  const manifestPath = path.join(root, "mirror", ".docnest", "manifest.json");
  await fs.mkdir(path.dirname(settingsPath), { recursive: true });
  await fs.mkdir(path.dirname(manifestPath), { recursive: true });
  const settingsBefore = '{"schemaVersion":1,"marker":"settings-unchanged"}\n';
  const manifestBefore = '{"version":1,"marker":"manifest-unchanged"}\n';
  await fs.writeFile(settingsPath, settingsBefore, "utf8");
  await fs.writeFile(manifestPath, manifestBefore, "utf8");

  const fake = fakeKeychainExecutor();
  const store = storeFor(fake);
  await store.storeToken(runtimeCredential());
  await store.readToken();
  await store.deleteToken();

  assert.equal(await fs.readFile(settingsPath, "utf8"), settingsBefore);
  assert.equal(await fs.readFile(manifestPath, "utf8"), manifestBefore);
});

test("adapter source has no Notion, settings, manifest, logging, or environment dependency", async () => {
  const source = await fs.readFile(
    path.join(__dirname, "../../packages/platform-macos/src/macos-keychain-credential-store.cjs"),
    "utf8",
  );

  assert.doesNotMatch(source, /@notionhq|fetch\s*\(|settings\.json|manifest\.json|process\.env|console\./i);
});

test("automated adapter operations execute only the injected fake boundary", async () => {
  const fake = fakeKeychainExecutor();
  const store = storeFor(fake);
  await store.storeToken(runtimeCredential());
  await store.readToken();
  await store.deleteToken();

  assert.deepEqual(fake.calls.map((call) => call.command), [
    "add-generic-password",
    "find-generic-password",
    "delete-generic-password",
  ]);
});

test("multiple adapter instances keep independent executor-backed credentials", async () => {
  const firstCredential = runtimeCredential();
  const secondCredential = runtimeCredential();
  const firstFake = fakeKeychainExecutor();
  const secondFake = fakeKeychainExecutor();
  const first = storeFor(firstFake);
  const second = storeFor(secondFake);
  await first.storeToken(firstCredential);
  await second.storeToken(secondCredential);

  assert.equal((await first.readToken()) === firstCredential, true);
  assert.equal((await second.readToken()) === secondCredential, true);
});

test("the adapter does not cache a credential globally or per instance", async () => {
  const firstCredential = runtimeCredential();
  const replacementCredential = runtimeCredential();
  const fake = fakeKeychainExecutor({ credential: firstCredential });
  const store = storeFor(fake);
  assert.equal((await store.readToken()) === firstCredential, true);

  fake.replaceCredential(replacementCredential);
  assert.equal((await store.readToken()) === replacementCredential, true);
  assert.equal(fake.calls.filter((call) => call.command === "find-generic-password").length, 2);
});
