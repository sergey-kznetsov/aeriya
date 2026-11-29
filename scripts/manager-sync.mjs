// Field-level reconciliation. Baselines are serialized to prevent dotted-key expansion.
export const stable=v=>JSON.stringify(v===undefined?null:v);
export const encodeBaseline=v=>JSON.stringify(v);
export function decodeBaseline(v){try{return typeof v==='string'?JSON.parse(v):v??null;}catch{return null;}}
export function compareManaged(baseline,local,upstream){
  const changes=[],conflicts=[];
  for(const field of Object.keys(upstream)){
    if(!Object.hasOwn(baseline||{},field))continue;
    if(stable(local[field])===stable(upstream[field]))continue;
    if(stable(local[field])===stable(baseline[field]))changes.push(field);
    else conflicts.push(field);
  }
  return {changes,conflicts};
}
const real=src=>typeof src==='string'&&src.startsWith('modules/aeriya/assets/');
const get=(doc,path)=>path.split('.').reduce((v,k)=>v?.[k],doc);
const pageId=p=>p.flags?.aeriya?.syncPageId??p._id;
export function managedFields(type,doc,{capture=false}={}){
  const fields={name:doc.name};
  if(type==='Actor'){
    fields['system.details.biography.value']=get(doc,'system.details.biography.value')??'';
    if(capture||real(doc.img))fields.img=doc.img??'';
    const token=get(doc,'prototypeToken.texture.src');if(capture||real(token))fields['prototypeToken.texture.src']=token??'';
  }else if(type==='Item'){
    fields['system.description.value']=get(doc,'system.description.value')??'';
    if(capture||real(doc.img))fields.img=doc.img??'';
  }else if(type==='JournalEntry'){
    for(const p of doc.pages??[]){
      const key='page.'+pageId(p)+'.';
      fields[key+'name']=p.name;
      if(p.type==='text')fields[key+'text.content']=get(p,'text.content')??'';
      if(p.type==='image'&&(capture||real(p.src)))fields[key+'src']=p.src??'';
    }
  }
  return fields;
}
export function localFields(doc,keys){
  return Object.fromEntries(keys.map(k=>{
    if(k.startsWith('page.')){
      const [,id,...parts]=k.split('.');
      const p=doc.pages?.find(p=>p.flags?.aeriya?.syncPageId===id);
      return [k,p?get(p,parts.join('.')):undefined];
    }
    return [k,get(doc,k)];
  }));
}
