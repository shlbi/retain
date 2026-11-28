import {mkdtempSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
const main=JSON.parse(readFileSync('package.json','utf8'));
main.scripts.build='node scripts/check-build.mjs';
main.dependencies={'@vercel/functions':'3.12.0'};
const burst={name:'retain-burst',private:true,dependencies:{'embedded-postgres':'17.12.0-beta.19',pg:'8.23.1'}};
for(const [name,data] of Object.entries({main,burst})) {
 const dir=mkdtempSync(join(tmpdir(),'retain-verify-'));
 try {
  writeFileSync(join(dir,'package.json'),JSON.stringify(data));
  if(name==='main')writeFileSync(join(dir,'package-lock.json'),readFileSync('package-lock.json'));
  execFileSync('npm',['install','--package-lock-only','--ignore-scripts','--no-audit','--no-fund'],{cwd:dir,timeout:80000});
  const lock=readFileSync(join(dir,'package-lock.json')).toString('base64');
  for(let start=0;start<lock.length;start+=1600)console.log('LOCKFILE',name,start,lock.slice(start,start+1600));
 } finally {rmSync(dir,{recursive:true,force:true});}
}
