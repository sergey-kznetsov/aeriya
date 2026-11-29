import test from 'node:test';
import assert from 'node:assert/strict';
import {buildActivities,explicitActorFields} from './dnd5e-activities.mjs';
import {compareManaged,managedFields,localFields,encodeBaseline,decodeBaseline} from '../manager-sync.mjs';
test('flat hit bonus and damage without double proficiency',()=>{
  const result=buildActivities('## Черты\n\n Зоркость. Преимущество на проверки.\n\n## Действия\n\n Клюв. +4 к попаданию, дист. 1,5 м, цель одна. Попадание: 4 (1к4+2) колющего урона.','bird');
  assert.equal(result.items.length,2);
  const a=Object.values(result.items[1].system.activities)[0];
  assert.equal(a.attack.bonus,'+4');assert.equal(a.attack.flat,true);
  assert.equal(a.damage.parts[0].custom.formula,'1d4+2');assert.equal(a.range.value,'5');
});
test('save and conditional effects retain manual review',()=>{
  const r=buildActivities('## Действия\n Споровый выброс (перезарядка 5–6). Конус 3 м — спасбросок Тел СЛ 11, при провале 5 (2к4) урона ядом и отравлены.','mushroom');
  const a=Object.values(r.items[0].system.activities)[0];
  assert.equal(a.type,'save');assert.deepEqual(a.save.ability,['con']);assert.equal(a.save.dc.formula,'11');assert.equal(a.damage.parts[0].types[0],'poison');assert.equal(r.manual.length,1);
});
test('never overwrite local edits, new fields or HP',()=>{
  assert.deepEqual(compareManaged({name:'Old',img:'a'},{name:'Custom',img:'a'},{name:'New',img:'b',hp:5}),{changes:['img'],conflicts:['name']});
  assert.deepEqual(managedFields('Actor',{name:'X',img:'icons/svg/mystery-man.svg',system:{attributes:{hp:{value:1}},details:{biography:{value:'text'}}}}),{name:'X','system.details.biography.value':'text'});
});
test('parse original senses and skill total',()=>{
  const r=explicitActorFields(' Навыки                    Внимательность +3\n Чувства                   тёмное зрение 18 м, пасс. 13\n Языки                     Общий',{subtitle:'Малый зверь, нейтральный',abilities:{wis:{value:12}}});
  assert.equal(r.attributes.senses.darkvision,60);assert.equal(r.skills.prc.bonuses.check,'2');assert.equal(r.traits.languages.custom,'Общий');
});

test('real art may replace untouched placeholder but not custom portrait',()=>{
  const base=managedFields('Actor',{name:'X',img:'icons/svg/mystery-man.svg',prototypeToken:{texture:{src:'icons/svg/mystery-man.svg'}}},{capture:true});
  const newFields=managedFields('Actor',{name:'X',img:'modules/aeriya/assets/portrait.webp',prototypeToken:{texture:{src:'modules/aeriya/assets/token.webp'}}});
  assert.deepEqual(compareManaged(base,{...base,img:'custom.webp'},newFields),{changes:['prototypeToken.texture.src'],conflicts:['img']});
  assert.deepEqual(decodeBaseline(encodeBaseline(base)),base);
});
test('journal pages matched by import origin, never by display name',()=>{
  const source={name:'Book',pages:[{_id:'abcd',type:'text',name:'Page',text:{content:'New'}}]};
  const local={name:'Book',pages:[{_id:'efgh',flags:{aeriya:{syncPageId:'abcd'}},type:'text',name:'Page',text:{content:'Old'}}]};
  const upstream=managedFields('JournalEntry',source);
  const old=localFields(local,Object.keys(upstream));
  assert.deepEqual(compareManaged(old,old,upstream).changes,['page.abcd.text.content']);
  local.pages[0].text.content='Custom';
  assert.deepEqual(compareManaged(old,localFields(local,Object.keys(upstream)),upstream).conflicts,['page.abcd.text.content']);
});

test('native recharge and long-form save ability',()=>{
 const r=buildActivities('## Действия\n Вопль (перезарядка 6). Одно существо совершает спасбросок Мудрости СЛ 12. При провале испугано.','ghost');
 const act=Object.values(r.items[0].system.activities)[0];
 assert.equal(act.type,'save');assert.deepEqual(act.save.ability,['wis']);
 assert.equal(act.uses.recovery[0].formula,'6');assert.equal(act.consumption.targets[0].type,'activityUses');
});
test('unconditional damage immunity and resistance, no conditional vulnerability',()=>{
 const r=explicitActorFields('## Черты\n Тело. Иммунитет к огню. В полной тьме — уязвим ко всем атакам.\n Рой. Сопротивление дробящему, колющему, рубящему урону.',{subtitle:'Большая аномалия, нейтральная',abilities:{}});
 assert.deepEqual(r.traits.di.value,['fire']);assert.deepEqual(r.traits.dr.value,['bludgeoning','piercing','slashing']);assert.equal(r.traits.dv,undefined);
});
