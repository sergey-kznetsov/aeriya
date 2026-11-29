import {compareManaged,managedFields,localFields,stable,encodeBaseline,decodeBaseline} from './manager-sync.mjs';
const MOD='aeriya';
let busy=false;
const gm=()=>{if(!game.user?.isGM)throw Error('Доступно только мастеру.');};
const esc=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
const ownPacks=()=>[...game.packs].filter(p=>p.metadata.packageName===MOD||p.collection.startsWith(MOD+'.'));
const collectionFor=type=>({Actor:game.actors,JournalEntry:game.journal,Scene:game.scenes,Item:game.items,RollTable:game.tables}[type]);
const docType=pack=>pack.documentName??pack.metadata.type;
const origin=d=>d.getFlag(MOD,'sync')?.uuid??d._stats?.compendiumSource??d.getFlag('core','sourceId');
const sourceFlag=d=>d.getFlag(MOD,'edition')==='2.0'||d.getFlag(MOD,'edition')==='approved-media';
const dialog=()=>foundry.applications.api.DialogV2;
async function choosePack(){
  const packs=ownPacks();
  if(!packs.length){ui.notifications.warn('Компендиумы Аэрии отсутствуют. Установите собранный модуль.');return null;}
  return dialog().wait({window:{title:'Аэрия — выбрать компендиум'},content:'<div class="form-group"><label>Компендиум</label><select name="pack">'+packs.map(p=>'<option value="'+esc(p.collection)+'">'+esc(p.metadata.label)+'</option>').join('')+'</select></div><label><input type="checkbox" name="drafts"> Включить непроверенные черновики</label>',buttons:[{action:'ok',label:'Проверить',default:true,callback:(_e,b)=>({id:b.form.elements.pack.value,drafts:b.form.elements.drafts.checked})},{action:'cancel',label:'Отмена',callback:()=>null}],rejectClose:false});
}
async function inspectPack(packId,{drafts=false}={}){
  gm();const pack=ownPacks().find(p=>p.collection===packId);if(!pack)throw Error('Компендиум не найден');
  const type=docType(pack),world=collectionFor(type);if(!world)throw Error('Тип не поддерживается');
  const sources=await pack.getDocuments(),rows=[];
  for(const source of sources){
    if(!drafts&&!sourceFlag(source))continue;
    const matches=world.filter(d=>origin(d)===source.uuid);
    if(matches.length>1){rows.push({source,type,status:'duplicate',changes:[],conflicts:[]});continue;}
    if(!matches.length){rows.push({source,type,status:'new',changes:[],conflicts:[]});continue;}
    const local=matches[0],baseline=decodeBaseline(local.getFlag(MOD,'sync')?.baseline);
    if(!baseline){rows.push({source,local,type,status:'unmanaged',changes:[],conflicts:[]});continue;}
    const upstream=managedFields(type,source.toObject()),snapshot=localFields(local.toObject(),Object.keys(upstream));
    const {changes,conflicts}=compareManaged(baseline,snapshot,upstream);
    rows.push({source,local,type,upstream,baseline,snapshot,changes,conflicts,status:changes.length?'update':conflicts.length?'conflict':'unchanged'});
  }
  return rows;
}
async function worldFolder(type,source){
  const chain=[];let f=source.folder;const seen=new Set();
  while(f&&!seen.has(f.id)&&chain.length<3){seen.add(f.id);chain.unshift(f.name);f=f.folder;}
  // Foundry world-folder depth limit; use root plus at most two levels.
  let parent=null;
  const shard=String(source.compendium?.metadata?.label??'').split(' — ')[0]||'Общие материалы';
  for(const name of ['Аэрия',shard,...chain.slice(-1)]){
    let target=game.folders.find(x=>x.type===type&&x.name===name&&(x.folder?.id??null)===(parent?.id??null)&&x.getFlag(MOD,'managedFolder')===true);
    if(!target)target=await Folder.create({name,type,folder:parent?.id??null,sorting:'a',flags:{aeriya:{managedFolder:true}}});
    parent=target;
  }
  return parent?.id??null;
}
async function importOne(row){
  gm();const world=collectionFor(row.type);
  if(world.some(d=>origin(d)===row.source.uuid))return false;
  const raw=row.source.toObject();delete raw._id;delete raw._stats;delete raw.ownership;delete raw._key;
  raw.folder=await worldFolder(row.type,row.source);
  if(row.type==='JournalEntry')for(const page of raw.pages??[])page.flags={...page.flags,aeriya:{...page.flags?.aeriya,syncPageId:page._id}};
  raw.flags={...raw.flags,aeriya:{...raw.flags?.aeriya,sync:{uuid:row.source.uuid,baseline:encodeBaseline(managedFields(row.type,raw,{capture:true})),version:game.modules.get(MOD)?.version}}};
  const cls=CONFIG[row.type].documentClass;
  await cls.create(raw,{renderSheet:false});return true;
}
async function applyUpdate(row){
  gm();const local=collectionFor(row.type).get(row.local.id);
  if(!local||origin(local)!==row.source.uuid)return false;
  const baseline=local.getFlag(MOD,'sync')?.baseline;
  if(stable(baseline)!==stable(row.baseline))return false;
  const now=localFields(local.toObject(),Object.keys(row.upstream));
  const update={};const next={...baseline};const pageUpdates=new Map();
  for(const field of row.changes){
    if(stable(now[field])!==stable(row.snapshot[field]))continue;
    if(field.startsWith('page.')){
      const [,sourceId,...parts]=field.split('.');
      const page=local.pages?.find(p=>p.getFlag(MOD,'syncPageId')===sourceId);
      if(!page)continue;
      if(!pageUpdates.has(page.id))pageUpdates.set(page.id,{page,fields:[]});
      pageUpdates.get(page.id).fields.push({key:parts.join('.'),field,value:row.upstream[field]});
    }else{
      update[field]=row.upstream[field];next[field]=row.upstream[field];
    }
  }
  if(!Object.keys(update).length&&!pageUpdates.size)return false;
  for(const {page,fields} of pageUpdates.values()){
    const current=page.toObject();
    const patch={};
    for(const f of fields){
      const value=f.key.split('.').reduce((v,k)=>v?.[k],current);
      if(stable(value)!==stable(row.snapshot[f.field]))continue;
      patch[f.key]=f.value;
    }
    if(!Object.keys(patch).length)continue;
    await page.update(patch);
    for(const f of fields)if(Object.hasOwn(patch,f.key))next[f.field]=f.value;
  }
  update['flags.aeriya.sync.baseline']=encodeBaseline(next);
  update['flags.aeriya.sync.version']=game.modules.get(MOD)?.version;
  await local.update(update);return true;
}
async function run(){
  gm();if(busy)return;busy=true;
  try{
    const choice=await choosePack();if(!choice)return;
    const rows=await inspectPack(choice.id,{drafts:choice.drafts});
    const counts={};for(const r of rows)counts[r.status]=(counts[r.status]||0)+1;
    const labels={new:'Новый',update:'Доступно обновление',conflict:'Изменено мастером',unmanaged:'Импорт без истории — вручную',duplicate:'Дубли — вручную',unchanged:'Без изменений'};
    const summary=Object.entries(counts).map(([k,n])=>esc(labels[k])+': '+n).join(' · ');
    const details=rows.filter(r=>r.status!=='unchanged').map((r,i)=>'<tr><td>'+esc(r.source.name)+'</td><td>'+esc(labels[r.status])+'</td><td>'+esc([...r.changes,...r.conflicts.map(x=>x+' (конфликт)')].join(', '))+'</td></tr>').join('');
    const action=await dialog().wait({window:{title:'Аэрия — предварительная проверка'},position:{width:720},content:'<p>'+summary+'</p><p>Импорт создаёт только отсутствующие документы. Синхронизация меняет лишь незатронутые мастером названия, описания Actor/Item, существующие неизменённые страницы журналов и авторские изображения. Боевые параметры, HP, предметы, карты, токены на сценах и удалённые мастером страницы не перезаписываются. Новые страницы существующих журналов пока добавляются вручную.</p><div style="max-height:45vh;overflow:auto"><table><thead><tr><th>Карточка</th><th>Статус</th><th>Поля</th></tr></thead><tbody>'+details+'</tbody></table></div>',buttons:[{action:'import',label:'Импортировать новые',callback:()=> 'import'},{action:'update',label:'Обновить безопасные поля',callback:()=> 'update'},{action:'close',label:'Закрыть',default:true,callback:()=>null}],rejectClose:false});
    if(!action)return;
    const ok=await dialog().confirm({window:{title:'Подтверждение Аэрии'},content:'<p>Применить выбранное действие к компендиуму? Изменённые мастером поля останутся без изменений.</p>',rejectClose:false});
    if(!ok)return;
    let done=0,failed=[];
    for(const r of rows){
      try{if(action==='import'&&r.status==='new'&&await importOne(r))done++;if(action==='update'&&r.status==='update'&&await applyUpdate(r))done++;}
      catch(e){failed.push({name:r.source.name,error:String(e)});}
    }
    if(failed.length)console.error('Aeriya sync',failed);
    const history=game.settings.get(MOD,'managerHistory');
    await game.settings.set(MOD,'managerHistory',[{at:new Date().toISOString(),version:game.modules.get(MOD)?.version,pack:choice.id,action,done,failed:failed.length},...history].slice(0,100));
    ui.notifications.info('Аэрия: обработано '+done+', ошибок '+failed.length);
  }catch(e){console.error('Aeriya manager',e);ui.notifications.error('Аэрия: '+e.message);}
  finally{busy=false;}
}
async function showAudit(){
  gm();
  try{
    const response=await fetch('modules/aeriya/audit.json',{cache:'no-store'});
    if(!response.ok)throw Error('Отчёт не найден');
    const audit=await response.json();
    const history=game.settings.get(MOD,'managerHistory');
    const lines=Object.entries(audit.counts??{}).map(([k,v])=>'<tr><td>'+esc(k)+'</td><td>'+Number(v.documents)+'</td></tr>').join('');
    const events=history.map(e=>'<li>'+esc(e.at)+' — '+esc(e.pack)+' — '+esc(e.action)+': '+e.done+'; ошибок '+e.failed+'</li>').join('');
    await dialog().wait({window:{title:'Аэрия — целостность сборки и история'},position:{width:720},content:'<p>Версия: '+esc(game.modules.get(MOD)?.version)+'</p><p>Записей из редакции 2.0: '+Number(audit.edition2Cards??0)+'; черновиков: '+Number(audit.legacyCards??0)+'; одобренных изображений: '+Number(audit.approvedMedia??0)+'; записей о недостающей графике: '+Number(audit.missingMedia?.length??0)+'</p><p>Действий для ручной проверки: '+Number(audit.activities?.manual??0)+'</p><div style="max-height:45vh;overflow:auto"><table><thead><tr><th>Компендиум</th><th>Документов</th></tr></thead><tbody>'+lines+'</tbody></table><h3>История операций</h3><ul>'+events+'</ul></div>',buttons:[{action:'close',label:'Закрыть',default:true}],rejectClose:false});
  }catch(e){ui.notifications.error('Аэрия: '+e.message);}
}
Hooks.once('init',()=>game.settings.register(MOD,'managerHistory',{scope:'world',config:false,type:Array,default:[]}));
Hooks.once('ready',()=>{
  game.aeriya??={};game.aeriya.openManager=run;
  if(game.user?.isGM){game.aeriya.inspectPack=inspectPack;game.aeriya.showAudit=showAudit;}
});
Hooks.on('renderSettings',(_app,html)=>{
  if(!game.user?.isGM)return;
  const root=html instanceof HTMLElement?html:html?.[0];
  if(!root||root.querySelector('[data-aeriya-manager]'))return;
  const button=document.createElement('button');button.type='button';button.dataset.aeriyaManager='true';button.textContent='Аэрия — управление библиотекой';
  button.addEventListener('click',run);root.append(button);
  const audit=document.createElement('button');audit.type='button';audit.textContent='Аэрия — состояние и история';audit.addEventListener('click',showAudit);root.append(audit);
});
