import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const assets={
 'aarch64-apple-darwin':{name:'omp-darwin-arm64',sha:'608843959ab34295d52460dd09dd7d548b6c903c08a83c67954c2d4c36fd1f5a'},
 'x86_64-apple-darwin':{name:'omp-darwin-x64',sha:'fc119dff47f99569e32b0a2b10c25db9733ac6faef6ca005539b6e6f610e5984'}
};
const targetIndex=process.argv.indexOf('--target');
const target=targetIndex>=0?process.argv[targetIndex+1]:process.platform==='darwin'?(process.arch==='arm64'?'aarch64-apple-darwin':'x86_64-apple-darwin'):null;
if(!target||!assets[target]) throw new Error('Only the declared macOS targets can be bundled');
const asset=assets[target];
async function sha(path){const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);return hash.digest('hex');}
function gh(args){return new Promise((resolve,reject)=>{const child=spawn('gh',args,{stdio:['ignore','inherit','inherit']});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(new Error('GitHub download failed with exit '+code)));});}
const binaries=join(root,'src-tauri','binaries');await mkdir(binaries,{recursive:true});
const destination=join(binaries,'omp-'+target);
let verified=false;try{verified=await sha(destination)===asset.sha;}catch(error){if(error.code!=='ENOENT')throw error;}
if(!verified){
 if(process.argv.includes('--verify-only'))throw new Error('Missing or mismatched OMP executable');
 const staging=await mkdtemp(join(binaries,'.download-'));
 try{await gh(['release','download','v18.14.0','--repo','can1357/oh-my-pi','--pattern',asset.name,'--dir',staging]);const candidate=join(staging,asset.name);const digest=await sha(candidate);if(digest!==asset.sha)throw new Error('OMP SHA-256 mismatch: '+digest);await chmod(candidate,0o755);await rename(candidate,destination);}finally{await rm(staging,{recursive:true,force:true});}
}
const notice=join(root,'THIRD_PARTY_NOTICES');
try{await readFile(notice);}catch(error){if(error.code!=='ENOENT')throw error;const staging=await mkdtemp(join(binaries,'.license-'));try{await gh(['release','download','v18.14.0','--repo','can1357/oh-my-pi','--pattern','LICENSE','--dir',staging]);const license=await readFile(join(staging,'LICENSE'),'utf8');await writeFile(notice,'OMP GUI bundles OMP 18.14.0 and vendors its Rust RPC client.\nSource: https://github.com/can1357/oh-my-pi/tree/31147f9d1a76608549821c3759f8487b4d66c72d\n\n'+license);}finally{await rm(staging,{recursive:true,force:true});}}
console.log('Verified OMP 18.14.0 '+target+' SHA-256 '+asset.sha);
