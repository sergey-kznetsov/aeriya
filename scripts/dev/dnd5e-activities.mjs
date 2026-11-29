// D&D 5e 5.3 source-derived features. No global combat hooks.
import crypto from 'node:crypto';
const id=s=>crypto.createHash('sha256').update(s).digest('hex').slice(0,16);
const esc=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const dm=[['колющ','piercing'],['рубящ','slashing'],['режущ','slashing'],['прокол','piercing'],['дробящ','bludgeoning'],['огн','fire'],['кислот','acid'],['некрот','necrotic'],['психич','psychic'],['молни','lightning'],['электр','lightning'],['яд','poison'],['отрав','poison'],['холод','cold'],['силов','force'],['излуч','radiant'],['звуков','thunder'],['гром','thunder']];
const ability={сил:'str',силы:'str',лов:'dex',ловкости:'dex',тел:'con',телосложения:'con',инт:'int',интеллекта:'int',мдр:'wis',муд:'wis',мудрости:'wis',хар:'cha',харизмы:'cha'};
const ft=v=>String(Math.round(Number(v.replace(',','.'))*10/3));
const sectionType={'черты':'','особенности':'','действия':'action','бонусные действия':'bonus','бонусное действие':'bonus','реакции':'reaction','реакция':'reaction','легендарные действия':'legendary'};
function damageParts(text){
  const found=[];
  const rx=/(\d+)\s*\(\s*(\d+\s*[кkd]\s*\d+(?:\s*[+−–-]\s*\d+)?)\s*\)\s*(?:урона\s+)?([а-яё]+)/giu;
  for(const m of text.matchAll(rx)){
    const type=dm.find(([prefix])=>m[3].toLowerCase().startsWith(prefix))?.[1];
    if(!type)continue;
    const formula=m[2].replace(/[кk]/gi,'d').replace(/[−–]/g,'-').replace(/\s/g,'');
    found.push({number:null,denomination:null,bonus:'',types:[type],custom:{enabled:true,formula}});
  }
  return found;
}
function extract(body){
  let mode=null,current=null;const result=[];
  for(const raw of body.split('\n')){
    const l=raw.trim();if(!l)continue;
    const h=l.match(/^##\s+(.+)$/);
    if(h){mode=Object.hasOwn(sectionType,h[1].toLowerCase())?sectionType[h[1].toLowerCase()]:null;current=null;continue;}
    if(mode===null)continue;
    const line=l.replace(/^\*\*([^*]+)\*\*\s*/,'$1 ').replace(/^[*-]\s+/,'');
    const m=line.match(/^([А-ЯЁA-Z][^.!?]{1,95}?)\.\s+(.+)$/u);
    // A continuation with a sentence-ending abbreviation is not a named feature.
    if(m&&!/^(?:цель|при |если |попадание|спасбросок|кажд|до |после |все |существ[оа]|урон|на |в |мастер |затем |он |она |это )/i.test(m[1])){
      current={name:m[1],text:m[2],activation:mode};result.push(current);
    }else if(current)current.text+=' '+line;
  }
  return result;
}
export function buildActivities(body,key){
  const items=[],counts={features:0,attack:0,save:0,utility:0,recharge:0,manual:0};const manual=[];
  for(const [index,f] of extract(body).entries()){
    const itemId=id(key+':feature:'+index+':'+f.name),actId=id(itemId+':activity');
    const text=f.text.replace(/−/g,'-');
    const system={description:{value:'<p>'+esc(f.text)+'</p>'},type:{value:'monster',subtype:''},activities:{}};
    const base={_id:actId,name:f.name,activation:{type:f.activation||'special',value:1,override:true},consumption:{targets:[],spellSlot:false},range:{units:'self',override:true},target:{override:true},description:{chatFlavor:''}};
    let activity;
    // Explicit attack bonus followed by hit text; only immediate hit damage, not conditional riders.
    const hit=text.match(/([+-]\d+)\s*(?:к попаданию|,\s*(?:дист|дальност|досягаемость))/i);
    const hitClause=text.match(/Попадание:\s*([^;.!?]+(?:\.(?=\d))?)/i);
    const save=text.match(/(?:спасбросок\s+)?(Силы|Сил|Ловкости|Лов|Телосложения|Тел|Интеллекта|Инт|Мудрости|Мдр|Муд|Харизмы|Хар)\s+СЛ\s*(\d+)/i);
    if(f.activation&&hit){
      const simple=(hitClause?.[1]??'').split(/(?:;\s*|,\s*(?:цель|при |если |затем)|\s+и\s+(?:цель|должен|должна|восстанавливает))/i)[0];
      const parts=damageParts(simple);
      {
        const dist=text.match(/(?:дист\.?|дальность|досягаемость)\s*(\d+(?:[,.]\d+)?)\s*м/i);
        const ranged=/дальнобойн|дистанционн|дальняя атака/i.test(text);
        activity={...base,type:'attack',attack:{ability:'none',bonus:hit[1],flat:true,type:{value:ranged?'ranged':'melee',classification:/атака заклинанием/i.test(text)?'spell':'weapon'}},damage:{includeBase:false,parts}};
        if(dist)activity.range={units:'ft',value:ft(dist[1]),override:true};
        if(/цель одна|одна цель/i.test(text))activity.target={override:true,affects:{type:'creature',count:'1'}};
        counts.attack++;
      }
    }else if(f.activation&&save&&!hit){
      const parts=damageParts(text.split(/(?:при успехе|при успешном|в случае успеха)/i)[0]);
      const half=/при успехе[^.!?;]{0,80}(?:половин|вдвое меньше)|при успешном[^.!?;]{0,80}половин/i.test(text);
      activity={...base,type:'save',save:{ability:[ability[save[1].toLowerCase()]],dc:{calculation:'',formula:save[2]}},damage:{onSave:half?'half':'none',parts}};
      const area=text.match(/(конус|радиус|линия)\s*(\d+(?:[,.]\d+)?)\s*м/i);
      if(area)activity.target={override:true,template:{type:{конус:'cone',радиус:'radius',линия:'line'}[area[1].toLowerCase()],size:ft(area[2]),units:'ft'}};
      counts.save++;
    }
    if(f.activation&&!activity){activity={...base,type:'utility'};counts.utility++;manual.push(f.name);}
    if(activity){
      // Explicit recharge thresholds use native D&D 5e recovery and consumption.
      const recharge=f.name.match(/перезарядка\s*([2-6])(?:\s*[–−-]\s*6)?/i);
      if(recharge){
        activity.uses={max:'1',spent:0,recovery:[{period:'recharge',type:'recoverAll',formula:recharge[1]}]};
        activity.consumption.targets.push({type:'activityUses',target:'',value:'1'});
        counts.recharge++;
      }
      // Conditional and secondary effects remain explicit in text pending QA.
      system.activities[actId]=activity;
      if(/перезаряд|схвачен|скован|отравлен|состояни|спасбросок|при провале|опрокид|ослеп|оглуш|мультиатак|легендарн|восстанавлива|при попадании|при успехе/i.test(f.name+' '+text)&&!manual.includes(f.name))manual.push(f.name);
    }else counts.features++;
    items.push({_id:itemId,name:f.name,type:'feat',img:'icons/svg/book.svg',system,flags:{aeriya:{manualReview:manual.includes(f.name)}}});
  }
  counts.manual=manual.length;
  return {items,counts,manual};
}
export function explicitActorFields(body,rec){
  const out={attributes:{senses:{}},details:{alignment:rec.subtitle.split(',').slice(1).join(',').trim()},traits:{},skills:{}};
  const line=key=>body.match(new RegExp('^\\s*'+key+'\\s{2,}([^\\n]+)','mi'))?.[1]?.trim()||'';
  const senses=line('Чувства');
  for(const [key,rx] of [['darkvision',/т[её]мное зрение\s*(\d+(?:[,.]\d+)?)\s*м/i],['blindsight',/слепое зрение\s*(\d+(?:[,.]\d+)?)\s*м/i],['tremorsense',/чувство вибрации\s*(\d+(?:[,.]\d+)?)\s*м/i],['truesight',/истинное зрение\s*(\d+(?:[,.]\d+)?)\s*м/i]]){
    const m=senses.match(rx);if(m)out.attributes.senses[key]=Number(ft(m[1]));
  }
  if(senses)Object.assign(out.attributes.senses,{units:'ft',special:senses});
  // Only unconditional, explicitly stated damage types. Conditional vulnerabilities stay in the feature text.
  for(const feature of extract(body)){
    if(feature.activation)continue;
    for(const sentence of feature.text.split(/[.;](?:\s|$)/)){
      const m=sentence.match(/(?:^|\s)(Иммунитет|Сопротивление|Уязвимость)(?:\s+к)?[:\s]+(.+)$/i);
      if(!m||/\b(?:если|при|кроме|только)\b|немагическ|магическ|в темнот|в полной|в вод|в туман|в огн|от оруж/i.test(m[2]))continue;
      const parts=m[2].toLowerCase().split(/[,;]|\s+и\s+/);
      const values=[];
      for(const part of parts){
        const word=part.trim().replace(/^урон[ауом]?\s+/,'');
        const found=dm.find(([prefix])=>word.startsWith(prefix));
        if(found)values.push(found[1]);
      }
      if(!values.length)continue;
      const key=/иммунитет/i.test(m[1])?'di':/сопротивление/i.test(m[1])?'dr':'dv';
      out.traits[key]??={value:[],custom:''};
      out.traits[key].value=[...new Set([...out.traits[key].value,...values])];
    }
  }
  const langs=line('Языки');if(langs&&langs!=='—')out.traits.languages={value:[],custom:langs};
  // Keep exact listed skill modifiers as flat bonus corrections relative to ability.
  const skills=line('Навыки');
  const map=[['Внимательность','prc','wis'],['Восприятие','prc','wis'],['Скрытность','ste','dex'],['Выживание','sur','wis'],['Атлетика','ath','str'],['Акробатика','acr','dex'],['Обман','dec','cha'],['Проницательность','ins','wis'],['Запугивание','itm','cha'],['Убеждение','per','cha'],['Магия','arc','int'],['История','his','int'],['Расследование','inv','int'],['Природа','nat','int'],['Религия','rel','int'],['Медицина','med','wis'],['Ловкость рук','slt','dex'],['Выступление','prf','cha'],['Уход за животными','ani','wis']];
  for(const [label,k,a] of map){
    const m=skills.match(new RegExp(label+'\\s*([+-]\\d+)','i'));
    if(m&&Number.isFinite(rec.abilities[a]?.value)){
      const mod=Math.floor((rec.abilities[a].value-10)/2);
      out.skills[k]={value:0,ability:a,bonuses:{check:String(Number(m[1])-mod)}};
    }
  }
  return out;
}
