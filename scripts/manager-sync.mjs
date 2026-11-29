// Pure reconciliation. No mutation unless a GM explicitly applies a preview.
export const stable=v=>JSON.stringify(v===undefined?null:v);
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
export function managedFields(type,doc){
  const get=path=>path.split('.').reduce((v,k)=>v?.[k],doc);
  const fields={name:doc.name};
  const real=src=>typeof src==='string'&&src.startsWith('modules/aeriya/assets/');
  if(type==='Actor'){
    fields['system.details.biography.value']=get('system.details.biography.value')??'';
    if(real(doc.img))fields.img=doc.img;
    const token=get('prototypeToken.texture.src');if(real(token))fields['prototypeToken.texture.src']=token;
  }else if(type==='Item'){
    fields['system.description.value']=get('system.description.value')??'';
    if(real(doc.img))fields.img=doc.img;
  }
  // Existing scenes, journal pages, statistics, items, HP, tokens, walls and ownership
  // are intentionally not overwritten in the first version.
  return fields;
}
export function localFields(doc,keys){
  return Object.fromEntries(keys.map(k=>[k,k.split('.').reduce((v,p)=>v?.[p],doc)]));
}
