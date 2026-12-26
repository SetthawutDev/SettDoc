/*
 * Purpose: Checks scheduling metadata behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { nativeFilesystem } = require('../helpers/native-storage.cjs');
const { SyncProjectStorage } = require('../../packages/storage/src/sync-project-storage.cjs');
const { createPageCandidate } = require('../../packages/sync-core/src/page-candidate.cjs');
const { createSourceMap } = require('../../packages/sync-core/src/source-map.cjs');

test('native five-page / three-project scheduling reads: committed coverage, restart, no writer locks or page inspection', async t => {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'docnest-scheduling-')));
  t.after(() => fs.rm(directory, { recursive:true, force:true }));
  let calls = 0;
  const factory = root => {
    const native = nativeFilesystem(root);
    return new Proxy(native, { get(target, key) {
      const value = target[key];
      return typeof value === 'function' ? (...args) => { calls++; return value.apply(target,args); } : value;
    }});
  };
  const store = () => new SyncProjectStorage({ safeFilesystemFactory:factory, notionAuthoritative:true });
  const storage = store();
  const inputs = [];
  const content = Array.from({length:5},(_,i)=>({pageId:`page${i}`,revision:null,pageReferenceIds:[]}));
  for (let p=0;p<3;p++) {
    const input = {storageRoot:path.join(directory, `p${p}`),projectId:`p${p}`,rootPageId:`p${p}`};
    await fs.mkdir(input.storageRoot);
    for(let i=0;i<5;i++) {
      const markdown = `# Synthetic ${i}\n`;
      const pageId = `page${i}`;
      const candidate = createPageCandidate({projectId:input.projectId,pageId,targetRelativePath:`page${i}.md`,markdown,
        sourceMap:createSourceMap({notionPageId:pageId,markdown,blocks:[]})});
      assert.equal((await storage.committer.commit({storageRoot:input.storageRoot,candidate})).status,'committed');
    }
    await storage.saveProjectState({storageRoot:input.storageRoot,project:{...input,content,lastSuccessfulSyncAt:`2026-10-0${p+1}T00:00:00.000Z`}});
    inputs.push(input);
  }
  async function measure(label, operation, repeats) {
    calls=0; const cpu=process.cpuUsage(), start=performance.now();
    for(let i=0;i<repeats;i++) await operation();
    t.diagnostic(JSON.stringify({label,repeats,elapsedMs:performance.now()-start,cpuMicros:process.cpuUsage(cpu),helperCalls:calls}));
    return calls;
  }
  await measure('full-load-one-project',()=>storage.load(inputs[0]),1);
  await measure('full-load-repeated',()=>storage.load(inputs[0]),20);
  await measure('full-load-three-projects',()=>Promise.all(inputs.map(x=>storage.load(x))),10);
  assert.equal(await measure('metadata-one-project',()=>storage.readSchedulingState(inputs[0]),1),2);
  assert.equal(await measure('metadata-repeated',()=>storage.readSchedulingState(inputs[0]),20),40);
  assert.equal(await measure('metadata-three-projects',()=>Promise.all(inputs.map(x=>storage.readSchedulingState(x))),10),60);
  for(const input of inputs) {
    const state=await store().readSchedulingState(input);
    assert.equal(state.lastSuccessfulSyncAt,`2026-10-0${inputs.indexOf(input)+1}T00:00:00.000Z`);
  }
  // Manual and automatic modes publish through the same existing state commit.
  const newer = '2026-11-01T00:00:00.000Z';
  await Promise.all([
    storage.saveProjectState({storageRoot:inputs[0].storageRoot, project:{...inputs[0],content,
      lastSuccessfulSyncAt:newer, lastHierarchyDiscovery:{complete:true,completedAt:newer},
      lastFullReconciliationAt:newer}}),
    ...Array.from({length:10},()=>storage.readSchedulingState(inputs[0]).catch(error => {
      assert.equal(error.code,'SNAPSHOT_CHANGED');
    })),
  ]);
  const updated = await store().readSchedulingState(inputs[0]);
  assert.equal(updated.lastSuccessfulSyncAt,newer);
  assert.equal(updated.lastFullReconciliationAt,newer);
  assert.equal(updated.lastHierarchyDiscovery.completedAt,newer);
  // Exercise real committed metadata through the scheduler and navbar projection.
  const { SyncScheduler, SCHEDULER_INTERVALS:I } = require('../../packages/sync-core/src/sync-scheduler.cjs');
  const { readSyncSchedule } = require('../../apps/desktop/main/src/sync-schedule.cjs');
  let now=Date.parse(newer)+1000, timerCallback, timerStarts=0;
  const modes=[];
  const scheduler=new SyncScheduler({
    projectProvider:{async listProjects(){return [inputs[0]];},getCommittedState:input=>store().readSchedulingState(input)},
    pauseStateProvider:{async getGlobalAutomaticPaused(){return false;},async getProjectAutomaticPaused(){return false;},
      async setGlobalAutomaticPaused(){},async setProjectAutomaticPaused(){}},
    syncRunner:{async run({mode}){
      modes.push(mode);
      const previous=await storage.readSchedulingState(inputs[0]);
      const stamp=new Date(now).toISOString();
      await storage.saveProjectState({storageRoot:inputs[0].storageRoot,project:{...previous,content,
        lastSuccessfulSyncAt:stamp,
        lastHierarchyDiscovery:mode==='full'?{complete:true,completedAt:stamp}:previous.lastHierarchyDiscovery,
        lastFullReconciliationAt:mode==='full'?stamp:previous.lastFullReconciliationAt}});
      return {mode,outcome:'success'};
    }},removalExecutor:{async applyRemovalCandidate(){}},clock:()=>now,
    timer:{setInterval(callback){timerStarts++;timerCallback=callback;return 1;},clearInterval(){}}});
  const available=await readSyncSchedule(scheduler);
  assert.equal(available.status,'running');
  assert.equal(available.schedules[0].eligibleAt,Date.parse(newer)+I.incrementalMs);
  await scheduler.start();
  assert.equal(timerStarts,1);
  const committedPath=path.join(inputs[0].storageRoot,'.docnest/manifest.json');
  const committedBytes=await fs.readFile(committedPath);
  const inconsistent=JSON.parse(committedBytes);
  inconsistent.projects[0].content.push({pageId:'uncommitted',revision:null,pageReferenceIds:[]});
  await fs.writeFile(committedPath,JSON.stringify(inconsistent));
  await assert.rejects(store().readSchedulingState(inputs[0]),{code:'INVALID_MANIFEST'});
  assert.equal((await readSyncSchedule(scheduler)).status,'unavailable');
  now+=I.fullMs;
  await timerCallback();
  assert.equal(scheduler.getProjectState(inputs[0].projectId).evaluationFailure.category,'INVALID_MANIFEST');
  assert.deepEqual(modes,[]);
  await fs.writeFile(committedPath,committedBytes);
  await timerCallback(); await scheduler.whenIdle();
  assert.deepEqual(modes,['full']);
  assert.equal(scheduler.getProjectState(inputs[0].projectId).evaluationFailure,null);
  now+=1234;
  await scheduler.requestManual(inputs[0].projectId,'incremental'); await scheduler.whenIdle();
  assert.deepEqual(modes,['full','incremental']);
  const manualCoverage=await store().readSchedulingState(inputs[0]);
  assert.equal(manualCoverage.lastSuccessfulSyncAt,new Date(now).toISOString());
  assert.equal((await readSyncSchedule(scheduler)).schedules[0].eligibleAt,now+I.incrementalMs);
  scheduler.stop();
  const restarted=new SyncScheduler({projectProvider:scheduler.projectProvider,
    pauseStateProvider:scheduler.pauseStateProvider,syncRunner:scheduler.syncRunner,
    removalExecutor:scheduler.removalExecutor,clock:()=>now,timer:scheduler.timer});
  await restarted.start();
  assert.equal((await readSyncSchedule(restarted)).schedules[0].eligibleAt,now+I.incrementalMs);
  assert.deepEqual(modes,['full','incremental']);
  restarted.stop();
  // Reopening storage restores published coverage without a scheduling cache.
  assert.equal((await store().readSchedulingState(inputs[0])).lastSuccessfulSyncAt,manualCoverage.lastSuccessfulSyncAt);
  // An unsuccessful attempt that publishes no coverage leaves the deadline intact.
  assert.deepEqual(await storage.readSchedulingState(inputs[0]),manualCoverage);
  const manifestPath=path.join(inputs[1].storageRoot,'.docnest/manifest.json');
  const bytes=await fs.readFile(manifestPath);
  await fs.writeFile(manifestPath,'{invalid');
  await assert.rejects(storage.readSchedulingState(inputs[1]));
  await fs.writeFile(manifestPath,bytes);
  storage.committer.withProjectLock = () => { throw Error('schedule must not lock'); };
  storage.committer.recoverLocked = () => { throw Error('schedule must not recover'); };
  await storage.readSchedulingState(inputs[0]);
  await fs.rename(inputs[0].storageRoot,inputs[0].storageRoot+'-unavailable');
  await assert.rejects(storage.readSchedulingState(inputs[0]));
});

test('runtime scheduling waits for startup recovery instead of recovering during polling', async () => {
  const { createSyncRuntime } = require('../../apps/desktop/main/src/sync-runtime.cjs');
  let projectReads=0;
  const runtime=createSyncRuntime({stateDirectory:'/synthetic-state',repository:{
    async load(){return {projects:[]};},async getProject(){projectReads++;return null;}}});
  await assert.rejects(runtime.getSchedulingState('p0'),{code:'STORAGE_UNAVAILABLE'});
  assert.equal(projectReads,0);
  await runtime.recoverStartup();
  await assert.rejects(runtime.getSchedulingState('p0'),{code:'PROJECT_NOT_FOUND'});
  assert.equal(projectReads,1);
});
