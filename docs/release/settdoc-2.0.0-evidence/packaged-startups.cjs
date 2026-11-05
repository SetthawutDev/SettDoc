"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const assert = require("node:assert/strict");
const Module = require("node:module");
const root = "/Users/setthawut/Projects/SettDoc";
const architecture = process.argv[3] ?? "arm64";
const evidence = path.join(root, "docs/release/settdoc-2.0.0-evidence", architecture === "arm64" ? "" : architecture);
const harness = path.join(root, "code/apps/desktop/packaging/smoke.cjs");
const {seedSettingsFixture, fileInventory} = require(path.join(root, "tests/helpers/legacy-settings-fixture.cjs"));
const application = process.argv[2];
if (!application || !path.isAbsolute(application)) throw new Error("Supply the mounted DMG app");

async function launch(label, profile, expectedProjectIds) {
  let source = await fs.readFile(harness, "utf8");
  function replace(from, to) {
    if (source.split(from).length !== 2) throw new Error("External harness anchor mismatch: " + from.slice(0, 80));
    source = source.replace(from, to);
  }
  const paths = {userData:profile, sessionData:path.join(path.dirname(profile),'session'),
    logs:path.join(path.dirname(profile),'logs'), crashDumps:path.join(path.dirname(profile),'crashes')};
  for (const value of Object.values(paths)) await fs.mkdir(value, {recursive:true});
  replace('child = spawn(executable, [`--inspect-brk=127.0.0.1:${port}`], { env, stdio: "ignore" });', `
    const out = require('node:fs').openSync(${JSON.stringify(path.join(evidence,label+'.app.stdout.log'))}, 'w');
    const err = require('node:fs').openSync(${JSON.stringify(path.join(evidence,label+'.app.stderr.log'))}, 'w');
    child = spawn(executable, [\x60--inspect-brk=127.0.0.1:\x24{port}\x60, '--user-data-dir=' + profile], {env,stdio:['ignore',out,err]});
    require('node:fs').closeSync(out); require('node:fs').closeSync(err);`);
  replace("const defaultProfileMatches = app.getPath('userData') === require('node:path').join(app.getPath('appData'), 'SettDoc');\n        app.setPath('userData', ${JSON.stringify(profile)}); return defaultProfileMatches;", `
        const selected = ${JSON.stringify(paths)};
        const isolatedArgument = process.argv.includes('--user-data-dir=' + selected.userData);
        globalThis.__legacyCompatibility = {keychainCommands:[],loginWrites:0,requests:[]};
        for (const name of ['userData','sessionData','crashDumps']) app.setPath(name, selected[name]);
        app.setAppLogsPath(selected.logs);
        app.getLoginItemSettings = () => ({openAtLogin:false,wasOpenedAtLogin:false});
        app.setLoginItemSettings = () => { globalThis.__legacyCompatibility.loginWrites++; throw new Error('Native login writes blocked'); };
        const security = require(require('node:path').join(process.resourcesPath, 'app/packages/platform-macos/src/security-command-executor.cjs'));
        security.createSecurityCommandExecutor = () => ({execute: async request => {
          globalThis.__legacyCompatibility.keychainCommands.push(request.args[0]);
          throw new Error('Native Keychain access blocked by external QA harness');
        }});
        globalThis.fetch = async url => {
          globalThis.__legacyCompatibility.requests.push(String(url));
          if (String(url) !== 'https://api.github.com/repos/SetthawutDev/SettDoc-Releases/releases/latest') throw new Error('Unexpected network request blocked');
          return {ok:true,status:200,json:async()=>({tag_name:'v1.0.0',draft:false,prerelease:false,published_at:'2026-11-02T00:00:00Z',assets:[],html_url:'https://github.com/SetthawutDev/SettDoc-Releases/releases/tag/v1.0.0'})};
        };
        return isolatedArgument && Object.entries(selected).every(([name,value]) => app.getPath(name) === value);`);
  replace('assert.equal(setup.result.value, true, "Initial Electron profile follows SettDoc metadata");', 'assert.equal(setup.result.value, true, "All isolated profile paths selected before startup");');
  replace('await renderer("document.querySelector(\'button[aria-label=\\\"Settings\\\"]\').click(); true");', `
    if (options.expectedProjectIds?.length) {
      await waitForRenderer("document.body.innerText.includes('Preserved V1 Project')", 'preserved V1 project on Dashboard');
    }
    await renderer("document.querySelector('button[aria-label=\\\"Settings\\\"]').click(); true");`);
  replace('const settingsBefore = await fs.readFile(path.join(profile, "settings.json"));', `
    const settingsBefore = await fs.readFile(path.join(profile, "settings.json"));
    await waitForRenderer("Array.from(document.querySelectorAll('button')).some(node => node.textContent === 'Check for Updates')", 'Updates controls');
    await renderer("Array.from(document.querySelectorAll('button')).find(node => node.textContent === 'Check for Updates').click(); true");
    await waitForRenderer("window.docnest.settings.getSnapshot().then(snapshot => snapshot.updates?.status === 'upToDate' && snapshot.updates.currentVersion === '2.0.0')", 'Updates result');
    await waitForRenderer("document.body.innerText.includes('Up to date')", 'Updates result rendered');
    const settingsSnapshot = await renderer('window.docnest.settings.getSnapshot()');
    assert.equal(settingsSnapshot.appVersion, expectedVersion);
    assert.equal(settingsSnapshot.connectionStatus, options.expectedProjectIds?.length ? 'connected' : 'disconnected');
    if (options.expectedProjectIds?.length) assert.equal(settingsSnapshot.globallyPaused, true);
    const boundary = await evaluate('globalThis.__legacyCompatibility');
    assert.deepEqual(boundary.keychainCommands, []);
    assert.equal(boundary.loginWrites, 0);
    assert.ok(boundary.requests.length >= 1);
    assert.ok(boundary.requests.every(url => url === 'https://api.github.com/repos/SetthawutDev/SettDoc-Releases/releases/latest'));
    await fs.writeFile(${JSON.stringify(path.join(evidence,label+'.boundaries.json'))}, JSON.stringify({paths:${JSON.stringify(paths)},boundary,updates:settingsSnapshot.updates},null,2));`);
  replace('return "PASS";', 'return {result:"PASS",startup:result,updates:true};');
  const loaded = new Module(harness,module); loaded.filename=harness; loaded.paths=Module._nodeModulePaths(path.dirname(harness));
  loaded._compile(source,harness);
  const settings = await fs.readFile(path.join(profile,'settings.json'));
  const result = await loaded.exports.smoke(architecture,{application,profile,expectedVersion:'2.0.0',expectedProjectIds});
  assert.deepEqual(await fs.readFile(path.join(profile,'settings.json')),settings,'Startup preserves original settings bytes');
  return result;
}

(async () => {
  await fs.mkdir(evidence, {recursive:true});
  const results=[];
  const sessions = await fs.realpath(await fs.mkdtemp(path.join(require('node:os').tmpdir(),'docnest-v102-startups-')));
  const fresh = path.join(sessions,'fresh/profile'); await fs.mkdir(fresh,{recursive:true});
  const {defaultSettings} = require(path.join(application,'Contents/Resources/app/packages/storage/src/settings-repository.cjs'));
  await fs.writeFile(path.join(fresh,'settings.json'),JSON.stringify(defaultSettings()));
  results.push({profile:'fresh',...await launch('fresh',fresh,[])});
  for (const legacy of [false,true]) {
    const label = legacy ? 'legacy-v1' : 'canonical-v1';
    const original=await seedSettingsFixture(path.join(sessions,label+'-original'),legacy);
    const savedOriginal=await fileInventory(original.root);
    const copy=path.join(sessions,label); await fs.cp(original.root,copy,{recursive:true});
    const f={...original,stateDirectory:path.join(copy,'profile')};
    const before=await fileInventory(f.mirror);
    const result=await launch(label,f.stateDirectory,f.settings.projects.map(p=>p.rootPageId));
    assert.deepEqual(await fileInventory(f.mirror),before,'All Markdown, assets, manifest and local notes preserved');
    assert.deepEqual(await fileInventory(original.root),savedOriginal,'Original DocNest profile and mirrors untouched');
    results.push({profile:label,settingsBytesPreserved:true,mirrorBytesPreserved:true,...result});
  }
  const record={application,results,realKeychainAccess:false,liveNotionRequests:0};
  await fs.writeFile(path.join(evidence,'packaged-startups-result.json'),JSON.stringify(record,null,2));
  console.log('PASS packaged fresh, canonical V1 and retained legacy V1 startup; Settings/Updates 2.0.0, CLI coexistence and normal quit; settings and all mirror bytes preserved.');
})().catch(error=>{console.error(error);process.exitCode=1;});
