import {compareManaged,managedFields,localFields,stable} from './manager-sync.mjs';
const MOD='aeriya';
let busy=false;
const gm=()=>{if(!game.user?.isGM)throw Error('Доступно только мастеру.');};
const esc=s=>foundry.utils.escapeHTML(String(s??''));
const ownPacks=()=>[...game.packs].filter(p=>p.metadata.packageName===MOD||p.collection.startsWith(MOD+'.'));
const collectionFor=type=>({Actor:game.actors,JournalEntry:game.journal,Scene:game.scenes,Item:game.items,RollTable:game.tables}[type]);
const docType=pack=>pack.documentName??pack.metadata.type;
const origin=d=>d.getFlag(MOD,'sync')?.uuid??d._stats?.compendiumSource??d.getFlag('core','sourceId');
const sourceFlag=d=>d.getFlag(MOD,'edition')==='2.0'||d.getFlag(MOD,'edition')==='approved-media';
const dialog=()=>foundry.applications.api.DialogV2;
async function choosePack(){
  const packs=ownPacks();
  if(!packs.length){ui.notifications.warn('Компендиумы Аэрии отсутствуют. Установите собранный модуль.');return null;}
  return dialog().wait({window:{title:'Аэрия — выбрать компендиум'},content:'<form><div class="form-group"><label>Компендиум</label><select name="pack">'+packs.map(p=>'<option value="'+esc(p.collection)+'">'+esc(p.metadata.label)+'</option>').join('')+'</select></div><label><input type="checkbox" name="drafts"> Включить непроверенные черновики</label></form>',buttons:[{action:'ok',label:'Проверить',default:true,callback:(_e,b)=>({id:b.form.elements.pack.value,drafts:b.form.elements.drafts.checked})},{action:'cancel',label:'Отмена',callback:()=>null}],rejectClose:false});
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
    const local=matches[0],baseline=local.getFlag(MOD,'sync')?.baseline;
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
  for(const name of ['Аэрия',...chain.slice(-2)]){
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
  raw.flags={...raw.flags,aeriya:{...raw.flags?.aeriya,sync:{uuid:row.source.uuid,baseline:managedFields(row.type,raw),version:game.modules.get(MOD)?.version}}};
  const cls=CONFIG[row.type].documentClass;
  await cls.create(raw,{renderSheet:false});return true;
}
async function applyUpdate(row){
  gm();const local=collectionFor(row.type).get(row.local.id);
  if(!local||origin(local)!==row.source.uuid)return false;
  const baseline=local.getFlag(MOD,'sync')?.baseline;
  if(stable(baseline)!==stable(row.baseline))return false;
  const now=localFields(local.toObject(),Object.keys(row.upstream));
  const update={};const next={...baseline};
  for(const field of row.changes){
    if(stable(now[field])!==stable(row.snapshot[field]))continue;
    update[field]=row.upstream[field];next[field]=row.upstream[field];
  }
  if(!Object.keys(update).length)return false;
  update['flags.aeriya.sync.baseline']=next;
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
    const action=await dialog().wait({window:{title:'Аэрия — предварительная проверка'},position:{width:720},content:'<p>'+summary+'</p><p>Импорт создаёт только отсутствующие документы. Синхронизация меняет лишь незатронутые мастером названия, описания Actor/Item и авторские изображения. Боевые параметры, HP, предметы, страницы журналов, карты и токены на сценах не перезаписываются.</p><div style="max-height:45vh;overflow:auto"><table><thead><tr><th>Карточка</th><th>Статус</th><th>Поля</th></tr></thead><tbody>'+details+'</tbody></table></div>',buttons:[{action:'import',label:'Импортировать новые',callback:()=> 'import'},{action:'update',label:'Обновить безопасные поля',callback:()=> 'update'},{action:'close',label:'Закрыть',default:true,callback:()=>null}],rejectClose:false});
    if(!action)return;
    const ok=await dialog().confirm({window:{title:'Подтверждение Аэрии'},content:'<p>Применить выбранное действие к компендиуму? Изменённые мастером поля останутся без изменений.</p>',rejectClose:false});
    if(!ok)return;
    let done=0,failed=[];
    for(const r of rows){
      try{if(action==='import'&&r.status==='new'&&await importOne(r))done++;if(action==='update'&&r.status==='update'&&await applyUpdate(r))done++;}
      catch(e){failed.push({name:r.source.name,error:String(e)});}
    }
    if(failed.length)console.error('Aeriya sync',failed);
    ui.notifications.info('Аэрия: обработано '+done+', ошибок '+failed.length);
  }catch(e){console.error('Aeriya manager',e);ui.notifications.error('Аэрия: '+e.message);}
  finally{busy=false;}
}
Hooks.once('ready',()=>{
  game.aeriya??={};game.aeriya.openManager=run;
  if(game.user?.isGM)game.aeriya.inspectPack=inspectPack;
});
Hooks.on('renderSettings',(_app,html)=>{
  if(!game.user?.isGM)return;
  const root=html instanceof HTMLElement?html:html?.[0];
  if(!root||root.querySelector('[data-aeriya-manager]'))return;
  const button=document.createElement('button');button.type='button';button.dataset.aeriyaManager='true';button.textContent='Аэрия — управление библиотекой';
  button.addEventListener('click',run);root.append(button);
});
