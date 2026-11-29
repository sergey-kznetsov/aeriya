// Builds a review-only, native LevelDB module. Never touches Foundry user data.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildActivities, explicitActorFields } from './dnd5e-activities.mjs';
import { compilePack, extractPack } from '@foundryvtt/foundryvtt-cli';
import { parseFrontmatter, extractH1Blocks, parseMetric, mdToHtml, buildActorData, actorFolderPath, NPC_BATCH_PATHS, BESTIARY_BATCH_PATHS } from './legacy-parser.mjs';
const root = process.cwd();
const out = path.join(root, 'build', 'preview');
const stage = path.join(out, 'source');
const target = path.join(out, 'aeriya');
const id = value => crypto.createHash('sha256').update(value).digest('hex').slice(0,16);
const canonical = value => String(value ?? '').toLocaleLowerCase('ru').replace(/ё/g,'е').replace(/[^a-zа-я0-9]+/g,' ').trim();
const read = p => fs.readFile(path.join(root,p),'utf8');
const readJSON = async p => JSON.parse(await read(p));
const exists = async p => { try { await fs.access(p); return true; } catch { return false; } };
const walk = async dir => {
  const entries = await fs.readdir(dir,{withFileTypes:true});
  const result = [];
  for(const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))) {
    const p = path.join(dir,entry.name);
    if(entry.isDirectory()) result.push(...await walk(p));
    else if(entry.isFile()) result.push(p);
  }
  return result;
};
const shardNames = {'middle-lands':'Срединные Земли','shadow-shard':'Теневой Осколок','scorching-shard':'Палящий Осколок','all':'Общие материалы','all-shards':'Общие материалы'};
const regionNames = {'ash-steppe':'Пепельная Степь','black-whisper-forest':'Лес Чёрного Шёпота','icy-limit':'Ледяной Предел','burning-wastes':'Выжженные пустоши','burned-wasteland':'Выжженные пустоши','salt-deserts':'Соляные пустыни','fire-canyons':'Огненные каньоны','underground':'Подземный Предел','common':'Общие','all':'Общие'};
const types = {'vehicle-reference':'Транспорт — справочник',lore:'Лор и правила мира', 'region-book':'Региональные книги', anomaly:'Аномалии', 'creature-reference':'Особые существа',city:'Города и поселения',region:'Регионы',faction:'Фракции',spirit:'Духи',npc:'НИПы — описания',monster:'Бестиарий — описания',item:'Предметы — описания',ritual:'Обычаи и ритуалы',rolltable:'Таблицы — описания',scene:'Локации — описания',handout:'Книги и материалы',adventure:'Приключения',statblock:'Блоки характеристик'};
const packTypes = {vehicles:['Actor','actors','Транспорт'],journals:['JournalEntry','journal','Журналы'],npcs:['Actor','actors','НИПы'],monsters:['Actor','actors','Бестиарий'],tables:['RollTable','tables','Таблицы'],scenes:['Scene','scenes','Карты и сцены'],items:['Item','items','Предметы']};
const groups = new Map(), report = {reviewOnly:true,counts:{},duplicates:[],skipped:[],missingMedia:[],source:'edition 2.0 sources and explicitly separated legacy draft content',edition2Cards:0,legacyCards:0};
function group(kind,shard) {
  shard=shardNames[shard]?shard:'all';
  const key=kind+'-'+shard;
  if(!groups.has(key)) groups.set(key,{kind,shard,key,docs:[],folders:new Map(),names:new Set()});
  return groups.get(key);
}
function folder(g,parts) {
  let parent=null;
  for(const name of parts.filter(Boolean).slice(0,3)){
    const key=id(g.key+':folder:'+parent+':'+name);
    if(!g.folders.has(key))g.folders.set(key,{_id:key,_key:'!folders!'+key,name,type:packTypes[g.kind][0],folder:parent,sorting:'a',sort:0,color:null});
    parent=key;
  }
  return parent;
}
function add(g,doc,parts,source){
  const k=canonical(doc.name)+'|'+parts.map(canonical).join('/');
  if(g.names.has(k)){report.duplicates.push({pack:g.key,name:doc.name,source});return;}
  g.names.add(k);
  doc._id=id(g.key+':'+source+':'+doc.name);
  doc._key='!'+packTypes[g.kind][1]+'!'+doc._id;
  doc.folder=folder(g,parts);
  doc.flags={...doc.flags,aeriya:{...doc.flags?.aeriya,sourcePath:source,edition:source.startsWith('content/edition-2/')?'2.0':'legacy',reviewRequired:true}};
  for(const field of ['pages','results','items','effects']){
    if(!Array.isArray(doc[field]))continue;
    doc[field]=doc[field].map((p,i)=>{
      const childId=p._id||id(doc._id+':'+field+':'+i);
      return {...p,_id:childId,_key:'!'+packTypes[g.kind][1]+'.'+field+'!'+doc._id+'.'+childId};
    });
  }
  g.docs.push(doc);
}
function journal(name,body){return {name,pages:[{name,type:'text',text:{format:1,content:mdToHtml(body,name)}}]};}
function getRegion(fm,source){return regionNames[fm.region]||regionNames[source.split('/')[3]]||'Без уточнения региона';}
function shardOf(fm,source){return shardNames[fm.shard]?fm.shard:(source.includes('scorching-shard')?'scorching-shard':source.includes('shadow-shard')?'shadow-shard':source.includes('middle-lands')?'middle-lands':'all');}
await fs.rm(out,{recursive:true,force:true});await fs.mkdir(stage,{recursive:true});await fs.mkdir(target,{recursive:true});
for(const p of await walk(path.join(root,'content'))){
  const source=path.relative(root,p).split(path.sep).join('/');
  if(!source.endsWith('.md')||/(?:\/_indexes\/|\/_templates\/|\/actor-statblocks\/|\/README\.md$)/.test(source))continue;
  const {fm,body,name}=parseFrontmatter(await read(source));
  if(!fm.type||!fm.name)continue;
  const shard=shardOf(fm,source), region=getRegion(fm,source);
  const edition2=source.startsWith('content/edition-2/');
  // The new city and spirit reference entirely supersedes old cards; do not silently mix versions.
  if(!edition2&&(['city','spirit'].includes(fm.type)||source.endsWith('/world-lore-master-guide.md'))){report.skipped.push({source,reason:'superseded by edition 2.0 reference; retained in source history'});continue;}
  if(edition2)report.edition2Cards++;else report.legacyCards++;
  add(group('journals',shard),journal(name,body),edition2?[types[fm.type]||'Другие материалы',region]:['Черновые материалы — сверить',types[fm.type]||'Другие материалы',region],source);
  if(fm.type==='rolltable'){
    const die=body.match(/\bd(\d+)\b/i);
    const rows=[...body.matchAll(/^\|\s*(\d+)(?:\s*[-–]\s*(\d+))?\s*\|\s*([^|\n]+)\s*\|\s*$/gm)];
    if(die&&rows.length){
      const size=Number(die[1]), covered=new Set(), results=[];
      for(const row of rows){
        const lo=Number(row[1]),hi=Number(row[2]||row[1]);
        if(lo<1||hi>size||hi<lo)continue;
        for(let i=lo;i<=hi;i++)covered.add(i);
        results.push({_id:id(source+':result:'+lo),type:'text',description:row[3].trim(),range:[lo,hi],weight:1,drawn:false});
      }
      if(covered.size===size&&results.reduce((n,r)=>n+r.range[1]-r.range[0]+1,0)===size)
        add(group('tables',shard),{name,formula:'1d'+size,replacement:true,displayRoll:true,results},edition2?[region]:['Черновые материалы — сверить',region],source);
      else report.skipped.push({source,reason:'incomplete or overlapping table; journal retained'});
    }
  }
}
// Current source-derived actors. No invented values or legacy attack schema.
const currentActorRecords=await readJSON('content/edition-2/bestiary/actor-data.json');
const currentActorKeys=new Set();
report.activities={features:0,attack:0,save:0,utility:0,recharge:0,manual:0,review:[]};
report.adaptations=[];
for(const rec of currentActorRecords){
  const kind=rec.kind==='npc'?'npcs':'monsters';
  currentActorKeys.add(rec.shard+'|'+canonical(rec.name));
  const {body}=parseFrontmatter(await read(rec.source));
  const g=group(kind,rec.shard);
  const region=regionNames[rec.region]||'Без уточнения региона';
  const data={name:rec.name,type:'npc',img:'icons/svg/mystery-man.svg',system:{
    abilities:rec.abilities,
    attributes:{ac:{flat:rec.ac,calc:'flat'},hp:{value:rec.hp,max:rec.hp,formula:rec.formula},movement:rec.movement},
    details:{cr:rec.cr,type:{value:rec.creatureType,custom:rec.creatureType==='custom'?'Аномалия':'',swarm:rec.swarm??''},biography:{value:mdToHtml(body,rec.name),public:''}},
    traits:{size:rec.size}
  },items:[],prototypeToken:{name:rec.name,actorLink:false,texture:{src:'icons/svg/mystery-man.svg'}},flags:{aeriya:{manualActionsRequired:true,sourceFile:rec.sourceFile,originalCreatureType:rec.subtitle,region:rec.region}}};
  const actions=buildActivities(body,rec.source);
  const extra=explicitActorFields(body,rec);
  data.items=actions.items;
  Object.assign(data.system.attributes,extra.attributes);
  Object.assign(data.system.details,extra.details);
  Object.assign(data.system.traits,extra.traits);
  data.system.skills=extra.skills;
  data.prototypeToken.disposition=rec.kind==='npc'?0:-1;
  data.prototypeToken.bar1={attribute:'attributes.hp'};
  const sizeGrid={tiny:0.5,sm:1,med:1,lg:2,huge:3,grg:4};
  data.prototypeToken.width=data.prototypeToken.height=sizeGrid[rec.size]||1;
  data.flags.aeriya.manualActionsRequired=actions.manual.length>0;
  for(const [k,v] of Object.entries(actions.counts))report.activities[k]+=v;
  if(actions.manual.length)report.activities.review.push({name:rec.name,source:rec.source,actions:actions.manual});
  if(rec.adaptation){data.flags.aeriya.adaptation=rec.adaptation;report.adaptations.push({name:rec.name,source:rec.source,note:rec.adaptation});}
  add(g,data,[region],rec.source);
  report.missingMedia.push({source:rec.source,name:rec.name,kind:'token/portrait'});
}
report.edition2ActorCandidates=currentActorRecords.length;
// Vehicle data comes from the source card. Unspecified crew/capacity/attributes remain unspecified.
const vehicleSource='content/edition-2/bestiary/scorching-shard/burning-wastes/creature-19.md';
const vehicleRef=parseFrontmatter(await read(vehicleSource));
const vehicleActions=buildActivities(vehicleRef.body,vehicleSource);
const v={name:vehicleRef.name,type:'vehicle',img:'icons/svg/mystery-man.svg',system:{
  abilities:{str:{value:22},dex:{value:8}},
  attributes:{ac:{flat:14,calc:'flat'},hp:{value:85,max:85},movement:{walk:0,fly:60,units:'ft'}},
  details:{type:'air',biography:{value:mdToHtml(vehicleRef.body,vehicleRef.name),public:''}},
  traits:{size:'grg',keel:{value:10,units:'m'},beam:{value:6,units:'m'},dimensions:'10 × 6 м'}
},items:vehicleActions.items,prototypeToken:{name:vehicleRef.name,actorLink:false,width:7,height:4,texture:{src:'icons/svg/mystery-man.svg'},bar1:{attribute:'attributes.hp'},disposition:0},flags:{aeriya:{manualActionsRequired:true,adaptation:'Source gives only STR/DEX; no crew, capacity or additional scores. Ram damage to the vessel and sail damage remain manual.'}}};
add(group('vehicles','scorching-shard'),v,['Выжженные пустоши'],vehicleSource);
report.edition2VehicleCandidates=1;
report.missingMedia.push({source:vehicleSource,name:v.name,kind:'token/portrait'});
report.adaptations.push({name:v.name,source:vehicleSource,note:'Транспорт D&D 5e; экипаж, вместимость, остальные характеристики не указаны. Условные повреждения и таран требуют ручной проверки.'});
for(const [k,val] of Object.entries(vehicleActions.counts))report.activities[k]+=val;
// Existing authored actor statblocks: retain text, never invent missing CR/HP/AC.
// Action automation is deliberately not generated from the old D&D 5e schema.
for(const [kind,sources] of [['npcs',NPC_BATCH_PATHS],['monsters',BESTIARY_BATCH_PATHS]]){
  for(const source of sources){
    const {fm,body,name}=parseFrontmatter(await read(source));
    const shard=shardOf(fm,source),region=getRegion(fm,source);
    for(const block of extractH1Blocks(body,name)){
      if(currentActorKeys.has(shard+'|'+canonical(block.name))){report.skipped.push({source,name:block.name,reason:'superseded by current region source'});continue;}
      const hp=parseMetric(block.markdown,'ХП'), ac=parseMetric(block.markdown,'КД'), cr=parseMetric(block.markdown,'CR','КО','КД опасности');
      if(!/\d/.test(hp)||!/\d/.test(ac)||!/\d/.test(cr)){
        report.skipped.push({source,name:block.name,reason:'missing explicit HP/AC/CR'});
        add(group('journals',shard),journal(block.name,block.markdown),['Черновые материалы — сверить',kind==='npcs'?'НИПы — описания':'Бестиарий — описания',region],source);
        continue;
      }
      const actor=buildActorData(block,source,fm,null,new Map(),kind==='npcs'?'npc':'bestiary');
      actor.items=[]; // source attacks remain in biography; no fabricated damage or bonuses
      actor.flags.aeriya.manualActionsRequired=true;
      report.missingMedia.push({source,name:block.name,kind:'token/portrait'});
      add(group(kind,shard),actor,['Черновые материалы — сверить',region],source);
    }
  }
}
// Approved donor images only. Relative paths, real image files and explicit scope are required.
const importedManifest='assets/manifests/imported-media.json';
const approvedImages=[];
if(await exists(path.join(root,importedManifest))){
  const donor=await readJSON(importedManifest);
  report.mediaReview={candidates:donor.images?.length??0,unapproved:0,copied:0,unmatched:[],ambiguous:[],otherFiles:donor.otherFiles?.length??0,errors:donor.errors??[]};
  const mediaRoot=await fs.realpath(path.join(root,'assets'));
  for(const rec of donor.images??[]){
    if(rec.approved!==true){report.mediaReview.unapproved++;continue;}
    const relative=String(rec.path??'');
    if(!/^assets\/imported\/[\w/-]+\.webp$/.test(relative)||relative.split('/').includes('..'))throw new Error('Invalid asset path '+relative);
    if(!Number.isInteger(rec.width)||!Number.isInteger(rec.height)||rec.width<=0||rec.height<=0)throw new Error('Invalid asset dimensions '+relative);
    const actual=await fs.realpath(path.join(root,relative));
    if(!actual.startsWith(mediaRoot+path.sep))throw new Error('Asset escapes directory '+relative);
    const dst=path.join(target,relative);await fs.mkdir(path.dirname(dst),{recursive:true});await fs.copyFile(actual,dst);
    const src='modules/aeriya/'+relative;
    const gShard=shardNames[rec.shard]?rec.shard:'all';
    const reg=regionNames[rec.region]||'Без уточнения региона';
    const n=canonical(rec.targetName||rec.name);
    const matches=[];
    const matchKind=['portrait','token'].includes(rec.kind)?['npcs','monsters','vehicles']:['journals'];
    for(const g of groups.values()){
      if(!matchKind.includes(g.kind))continue;
      if(gShard!=='all'&&g.shard!==gShard)continue;
      for(const doc of g.docs){
        if(canonical(doc.name)!==n)continue;
        if(rec.targetSource&&doc.flags.aeriya.sourcePath!==rec.targetSource)continue;
        if(rec.targetRegion&& !doc.flags.aeriya.sourcePath.includes('/'+rec.targetRegion+'/'))continue;
        matches.push(doc);
      }
    }
    if(['portrait','token'].includes(rec.kind)){
      if(matches.length===1){
        const doc=matches[0];
        if(rec.kind==='portrait')doc.img=src;
        else doc.prototypeToken={...doc.prototypeToken,texture:{...doc.prototypeToken?.texture,src}};
      }else report.mediaReview[matches.length?'ambiguous':'unmatched'].push({name:rec.name,kind:rec.kind,path:relative,matches:matches.map(d=>d.name)});
    }else if(!['battle-map','region-map','map'].includes(rec.kind)){
      if(matches.length===1){
        const doc=matches[0],pid=id(doc._id+':image:'+rec.id);
        if(!doc.pages.some(p=>p._id===pid))doc.pages.push({_id:pid,_key:'!journal.pages!'+doc._id+'.'+pid,name:'Иллюстрация — '+rec.name,type:'image',src});
      }else report.mediaReview[matches.length?'ambiguous':'unmatched'].push({name:rec.name,kind:rec.kind,path:relative,matches:matches.map(d=>d.name)});
    }
    if(['battle-map','region-map','map','city-scene'].includes(rec.kind)){
      const tactical=rec.kind==='battle-map';
      add(group('scenes',gShard),{name:rec.name,background:{src},width:rec.width,height:rec.height,padding:0,grid:{type:0,size:100,distance:5,units:'ft'},tokenVision:tactical,fogExploration:tactical,navigation:false,flags:{aeriya:{tacticalMap:tactical,needsGridAndWalls:tactical}}},[tactical?'Боевые карты':rec.kind==='city-scene'?'Иллюстрации локаций':'Карты мира и регионов',reg],'assets/imported/'+rec.id);
    }
    approvedImages.push(rec);report.mediaReview.copied++;
  }
}
report.approvedMedia=approvedImages.length;
for(const g of groups.values())if(g.kind==='scenes')for(const d of g.docs)if(d.flags.aeriya.sourcePath.startsWith('assets/imported/'))d.flags.aeriya.edition='approved-media';
const media=await readJSON('assets/manifests/old-world-assets.json');
for(const rec of media.cityScenes??[]){
  const relative=String(rec.path??'').replace(/^modules\/aeriya\//,'');
  if(rec.status!=='imported'||!relative.startsWith('assets/')||relative.includes('..')||!(await exists(path.join(root,relative)))){
    report.missingMedia.push({name:rec.name,path:rec.path,kind:'scene'});continue;
  }
  const src='modules/aeriya/'+relative;
  const dst=path.join(target,relative);await fs.mkdir(path.dirname(dst),{recursive:true});await fs.copyFile(path.join(root,relative),dst);
  add(group('scenes',rec.shard),{name:rec.name,background:{src},width:1600,height:900,padding:0,grid:{type:0,size:100,distance:5,units:'ft'},tokenVision:false,fogExploration:false,navigation:false},['Иллюстрации локаций'],rec.id||relative);
}
const manifest=await readJSON('module.json');
manifest.packs=[];const folders=new Map();
for(const g of groups.values()){
  if(!g.docs.length)continue;
  const [type,,label]=packTypes[g.kind];
  const src=path.join(stage,g.key),dst=path.join(target,'packs',g.key);
  await fs.mkdir(src,{recursive:true});await fs.mkdir(path.dirname(dst),{recursive:true});
  for(const doc of [...g.docs,...g.folders.values()])await fs.writeFile(path.join(src,doc._id+'.json'),JSON.stringify(doc,null,2));
  await compilePack(src,dst);
  const check=path.join(out,'roundtrip',g.key);
  await extractPack(dst,check,{documentType:type});
  const restored=(await walk(check)).filter(p=>p.endsWith('.json'));
  const keys=new Set();
  for(const p of restored){const doc=JSON.parse(await fs.readFile(p,'utf8'));keys.add(doc._id);}
  for(const doc of g.docs)if(!keys.has(doc._id))throw new Error('Roundtrip lost '+doc.name);
  manifest.packs.push({name:g.key,label:shardNames[g.shard]+' — '+label,path:'packs/'+g.key,type,system:type==='Actor'||type==='Item'?'dnd5e':undefined,private:true});
  if(!folders.has(g.shard))folders.set(g.shard,[]);
  folders.get(g.shard).push(g.key);
  report.counts[g.key]={documents:g.docs.length,folders:g.folders.size};
}
manifest.packFolders=[{name:'Аэрия — предварительная сборка',sorting:'a',folders:[...folders].map(([shard,packs])=>({name:shardNames[shard],sorting:'a',packs}))}];
await fs.writeFile(path.join(target,'module.json'),JSON.stringify(manifest,null,2));
await fs.copyFile('LICENSE',path.join(target,'LICENSE'));
await fs.mkdir(path.join(target,'scripts'),{recursive:true});
for(const p of ['aeriya-manager.mjs','manager-sync.mjs'])await fs.copyFile(path.join(root,'scripts',p),path.join(target,'scripts',p));
await fs.writeFile(path.join(out,'audit.json'),JSON.stringify(report,null,2));
await fs.copyFile(path.join(out,'audit.json'),path.join(target,'audit.json'));
console.log(JSON.stringify(report.counts,null,2));
console.log('Activity audit: '+JSON.stringify(Object.fromEntries(Object.entries(report.activities).filter(([k])=>k!=='review'))));
console.log('Edition 2.0 cards: '+report.edition2Cards+'; legacy draft cards: '+report.legacyCards);
console.log('Review-only output: '+target);
