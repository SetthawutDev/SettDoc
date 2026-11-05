"use strict";
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {filesIn}=require('../../../code/apps/desktop/packaging/verify.cjs');
(async()=>{const results=[];for(const arch of ['arm64','x64']){
 const mount=await fs.mkdtemp(path.join(os.tmpdir(),'settdoc-v103-compare-'));let attached=false;
 try {
  execFileSync('/usr/bin/hdiutil',['attach',path.resolve(`code/apps/desktop/release/SettDoc-1.0.3-${arch}-local.dmg`),'-readonly','-nobrowse','-mountpoint',mount]);attached=true;
  const old=path.join(mount,'SettDoc.app/Contents/Resources'),next=path.resolve(`code/apps/desktop/release/${arch==='arm64'?'mac-arm64':'mac'}/SettDoc.app/Contents/Resources`);
  const files=await filesIn(path.join(old,'app'));assert.deepEqual(await filesIn(path.join(next,'app')),files);
  for(const file of files){
   const a=await fs.readFile(path.join(old,'app',file)),b=await fs.readFile(path.join(next,'app',file));
   if(file==='package.json'){const x=JSON.parse(a),y=JSON.parse(b);assert.equal(x.version,'1.0.3');assert.equal(y.version,'2.0.0');y.version=x.version;assert.deepEqual(y,x);}
   else assert.deepEqual(b,a,`Unchanged runtime: ${arch}/${file}`);
  }
  for(const launcher of ['docnest','settdoc'])assert.deepEqual(await fs.readFile(path.join(next,'bin',launcher)),await fs.readFile(path.join(old,'bin',launcher)));
  results.push({arch,runtimeFiles:files.length,onlyRuntimeChange:'package.json version 1.0.3 -> 2.0.0',launchersIdentical:true});
 }finally{if(attached)execFileSync('/usr/bin/hdiutil',['detach',mount]);await fs.rmdir(mount);}
}await fs.writeFile(path.join(__dirname,'runtime-comparison.json'),JSON.stringify(results,null,2)+'\n');console.log('PASS both packaged runtimes are byte-identical to v1.0.3 except package.json version; CLI launchers unchanged');
})().catch(e=>{console.error(e);process.exitCode=1;});
