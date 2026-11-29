// Prepare the compiled module, never the source repository, for distribution.
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
const root=process.cwd();
const build=path.join(root,'build','preview');
const moduleDir=path.join(build,'aeriya');
const dest=path.join(root,'build','distribution');
const release=process.argv.includes('--release');
const read=async p=>JSON.parse(await fs.readFile(p,'utf8'));
const manifest=await read(path.join(moduleDir,'module.json'));
const audit=await read(path.join(moduleDir,'audit.json'));
if(manifest.id!=='aeriya'||!manifest.packs?.length)throw Error('Missing compiled packs');
const checkedPaths=new Set();
for(const pack of manifest.packs){
  const dir=path.resolve(moduleDir,pack.path);
  if(!dir.startsWith(moduleDir+path.sep)||checkedPaths.has(dir))throw Error('Invalid pack path '+pack.path);
  checkedPaths.add(dir);
  const files=await fs.readdir(dir);
  if(!files.includes('CURRENT')||!files.some(f=>/^MANIFEST-/.test(f)))throw Error('Invalid LevelDB '+pack.name);
}
for(const relative of manifest.esmodules??[]){
  const full=path.resolve(moduleDir,relative);
  if(!full.startsWith(moduleDir+path.sep))throw Error('Invalid script '+relative);
  await fs.access(full);
}
if(release){
  const gate=await read(path.join(root,'docs','release-readiness.json'));
  if(gate.version!==manifest.version||gate.approved!==true||gate.foundry13Tested!==true||gate.dnd5eTested!==true||gate.contentReviewed!==true||gate.mediaReviewed!==true||gate.distributionRightsReviewed!==true)
    throw Error('Stable release blocked: version-specific Foundry/content/media/rights acceptance required');
  if(audit.reviewOnly!==false||audit.legacyCards>0||audit.missingMedia?.length||audit.mediaReview?.unapproved||audit.mediaReview?.ambiguous?.length)
    throw Error('Stable release blocked: preview content, drafts, or unresolved media');
  if(process.env.GITHUB_REF_NAME!=='aeriya-v'+manifest.version)throw Error('Release tag does not match manifest version');
  manifest.manifest='https://github.com/sergey-kznetsov/aeriya/releases/latest/download/module.json';
  manifest.download='https://github.com/sergey-kznetsov/aeriya/releases/download/aeriya-v'+manifest.version+'/module.zip';
  await fs.writeFile(path.join(moduleDir,'module.json'),JSON.stringify(manifest,null,2)+'\n');
}
await fs.mkdir(dest,{recursive:true});
const zip=path.join(dest,release?'module.zip':'aeriya-'+manifest.version+'-preview.zip');
await fs.rm(zip,{force:true});
const args=release?['-q','-r',zip,'.','-x','*/LOCK','*/LOG','*/LOG.old']:['-q','-r',zip,'aeriya','-x','*/LOCK','*/LOG','*/LOG.old'];
const zipped=spawnSync('zip',args,{cwd:release?moduleDir:build,stdio:'inherit'});
if(zipped.status!==0)throw Error('ZIP packaging failed');
const tested=spawnSync('unzip',['-tq',zip],{stdio:'inherit'});
if(tested.status!==0)throw Error('ZIP validation failed');
if(release)await fs.copyFile(path.join(moduleDir,'module.json'),path.join(dest,'module.json'));
await fs.copyFile(path.join(moduleDir,'audit.json'),path.join(dest,'audit.json'));
console.log('Verified package: '+zip+'; '+manifest.packs.length+' compendium packs');
