"use strict";
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs/promises');
(async()=>{const results=[];for(const arch of ['arm64','x64']){
 const modulePath=path.resolve(`code/apps/desktop/release/${arch==='arm64'?'mac-arm64':'mac'}/SettDoc.app/Contents/Resources/app/apps/desktop/main/src/update-checker.cjs`);
 const {createUpdateChecker}=require(modulePath);
 for(const currentVersion of ['1.0.3','2.0.0']){
  const opened=[],checker=createUpdateChecker({currentVersion,platform:'darwin',arch,openExternal:async url=>opened.push(url)});
  const result=await checker.check();assert.equal(result.status,currentVersion==='1.0.3'?'available':'upToDate');assert.equal(result.availableVersion,'2.0.0');assert.equal(result.releaseUrl,'https://github.com/SetthawutDev/SettDoc-Releases/releases/tag/v2.0.0');assert.equal(result.downloadAvailable,currentVersion==='1.0.3'&&arch==='arm64');
  assert.deepEqual(opened,[]);await checker.openRelease();assert.deepEqual(opened,[result.releaseUrl]);checker.stop();results.push({arch,...result});
 }
}await fs.writeFile(path.join(__dirname,'live-update-results.json'),JSON.stringify(results,null,2)+'\n');console.log('PASS live official update endpoint: v1.0.3 detects v2.0.0; v2.0.0 up to date; both architectures retain their existing download behavior and validated release link');
})().catch(e=>{console.error(e);process.exitCode=1;});
