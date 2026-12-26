/*
 * Purpose: Supports r03 add project requests verification using synthetic inputs and explicit test boundaries.
 * Used by:
 *   No direct maintained consumer identified.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Module = require('node:module');
// Compare only the Add Project entrypoint against the approved review snapshot.
// Uses synthetic data and temporary storage; never contacts Notion.
const assert = require('node:assert/strict');
const os = require('node:os');
const root = path.resolve(__dirname, '../..');
const filename = path.join(root, 'apps/desktop/main/src/add-project-ipc.cjs');
const baseline = new Module(filename, module);
baseline.filename = filename;
baseline.paths = Module._nodeModulePaths(path.dirname(filename));
baseline._compile(execFileSync('git', ['show', '4fb55bd1069bce855d87999ce070249ca7691271:apps/desktop/main/src/add-project-ipc.cjs'], { cwd: root, encoding: 'utf8' }), filename);
const current = require(filename);
const { SettingsRepository } = require(path.join(root, 'packages/storage/src/settings-repository.cjs'));
const { NotionReader } = require(path.join(root, 'packages/sync-core/src/notion-reader.cjs'));
const { NotionHierarchyDiscovery } = require(path.join(root, 'packages/sync-core/src/notion-hierarchy-discovery.cjs'));
const ids = ['a','b','c'].map(c => c.repeat(32));
const nested = new Map(Array.from({length:30000}, (_,i) => [i === 0 ? ids[0] : `block-${i-1}`, {id:`block-${i}`, type:'paragraph', has_children:i < 29999}]));
(async () => {
  for (const [label, implementation] of [['before',baseline.exports], ['after',current]]) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docnest-r03-count-'));
    try {
      const repository = new SettingsRepository({stateDirectory:path.join(dir,'state')});
      const storage = path.join(dir, 'storage'); await fs.mkdir(storage);
      await repository.setMainFolder(storage);
      await repository.setConnectionMetadata({status:'connected',workspaceId:'fixture'});
      for (const id of ids.slice(1)) await repository.addProject({rootPageId:id,rootPageUrl:`https://notion.so/${id}`,displayTitle:'Existing',relativeMirrorFolder:id,paused:false});
      const counts = {metadata:0,blockLists:0,traversals:0};
      const original = NotionHierarchyDiscovery.prototype.discover;
      NotionHierarchyDiscovery.prototype.discover = function(...args) { counts.traversals++; return original.apply(this,args); };
      const reader = new NotionReader({api:{
        async retrievePage({pageId}) {counts.metadata++;return {object:'page',id:pageId,properties:{title:{type:'title',title:[{plain_text:'Large root'}]}}};},
        async listBlockChildren({blockId}) {counts.blockLists++; return {results:nested.has(blockId)?[nested.get(blockId)]:[],has_more:false};}
      }});
      const service = implementation.createAddProjectService({repository,credentialStore:{readToken:async ()=>'fixture-token'},createReader:()=>reader,syncCoordinator:{}});
      const url = `https://notion.so/${ids[0]}`;
      const validated = await service.perform({type:'validateRoot',notionRootUrl:url});
      const validationCounts = {...counts};
      const registered = await service.perform({type:'registerValidatedProject',notionRootUrl:url,firstSync:'syncLater'});
      assert.equal(validated.phase, 'validated');
      assert.equal(registered.phase, 'default');
      if (label === 'after') assert.deepEqual(counts, {metadata:1,blockLists:0,traversals:0});
      console.log(JSON.stringify({label,validationPhase:validated.phase,registrationPhase:registered.phase,validationCounts,totalCounts:counts}));
      NotionHierarchyDiscovery.prototype.discover = original;
    } finally {await fs.rm(dir,{recursive:true,force:true});}
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
