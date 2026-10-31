import { spawn } from 'node:child_process';
import { access, mkdir, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
if(process.argv.includes('--help')) {
  console.log('Usage: node scripts/release-macos.mjs [--unsigned]\nSigned release requires APPLE_SIGNING_IDENTITY and OMP_GUI_NOTARY_PROFILE. The profile must already exist in the macOS keychain. --unsigned creates only an ad-hoc local app, not a notarized release.');
  process.exit(0);
}
if(process.platform!=='darwin')throw new Error('macOS release packaging must run on macOS');
const unsigned=process.argv.includes('--unsigned');
const identity=process.env.APPLE_SIGNING_IDENTITY;
const profile=process.env.OMP_GUI_NOTARY_PROFILE;
if(!unsigned&&(!identity||!profile))throw new Error('Set APPLE_SIGNING_IDENTITY and OMP_GUI_NOTARY_PROFILE, or explicitly choose --unsigned for local verification');
function run(command,args,env=process.env){return new Promise((resolve,reject)=>{const child=spawn(command,args,{cwd:root,env,stdio:'inherit'});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(new Error(command+' failed with exit '+code)));});}
await run('npm',['run','fetch:omp']);
await run('npm',['run','tauri','--','build','--bundles','app'],{...process.env,APPLE_SIGNING_IDENTITY:'-'});
const app=join(root,'src-tauri','target','release','bundle','macos','OMP GUI.app');
const sidecar=join(app,'Contents','MacOS','omp');
await access(sidecar);
const signingIdentity=unsigned?'-':identity;
const timestamp=unsigned?[]:['--timestamp'];
await run('codesign',['--force','--options','runtime',...timestamp,'--sign',signingIdentity,'--entitlements',join(root,'src-tauri','entitlements.plist'),sidecar]);
await run('codesign',['--force','--options','runtime',...timestamp,'--sign',signingIdentity,app]);
await run('codesign',['--verify','--deep','--strict','--verbose=2',app]);
// --version returns before OMP loads its native addon; help exercises real startup.
await run(sidecar,['--help']);
if(unsigned){console.log('Local ad-hoc app created at '+app+'. Developer ID signing and notarization were NOT performed.');process.exit(0);}
const output=join(root,'release');await mkdir(output,{recursive:true});
const archive=join(output,'OMP-GUI-macos-'+process.arch+'.zip');
await rm(archive,{force:true});
await run('ditto',['-c','-k','--keepParent',app,archive]);
await run('xcrun',['notarytool','submit',archive,'--keychain-profile',profile,'--wait']);
await run('xcrun',['stapler','staple',app]);
await run('spctl',['--assess','--type','execute','--verbose=2',app]);
await rm(archive,{force:true});
await run('ditto',['-c','-k','--keepParent',app,archive]);
console.log('Notarized archive: '+archive+'\nRun the actual signed app and exercise a real OMP tool before publishing; signature verification alone is not runtime proof.');
