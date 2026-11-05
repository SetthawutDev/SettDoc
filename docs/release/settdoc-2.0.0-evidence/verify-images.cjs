'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {verifyTree,verifyCliResources,verifySignatures}=require('../../../code/apps/desktop/packaging/verify.cjs');
(async()=>{for(const arch of ['arm64','x64']){
 const mount=await fs.mkdtemp(path.join(os.tmpdir(),'settdoc-image-'));
 const image=path.resolve(process.argv[2] ?? "code/apps/desktop/release", `SettDoc-2.0.0-${arch}-local.dmg`);
 let attached=false;
 try{
 execFileSync('/usr/bin/hdiutil',['attach',image,'-readonly','-nobrowse','-mountpoint',mount]);attached=true;
 const app=await fs.realpath(path.join(mount,'SettDoc.app'));
 await verifyTree(path.join(app,'Contents/Resources/app'));
 await verifyCliResources(app,arch);await verifySignatures(app);
 console.log(`PASS mounted ${arch} installer: SettDoc.app, both CLI launchers, runtime, helper and signatures`);
 }finally{if(attached)execFileSync('/usr/bin/hdiutil',['detach',mount]);await fs.rmdir(mount);}
}})().catch(e=>{console.error(e);process.exitCode=1;});
