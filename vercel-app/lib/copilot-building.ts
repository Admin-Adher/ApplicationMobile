import type { Input,Result,Source } from '../../lib/copilot/contracts';
import { fold } from '../../lib/copilot/retrieval';
import { clean,evidence,say } from './copilot-evidence';
import type { Row,Snapshot } from './copilot-data';
import type { Sheet } from './copilot-compare';
import { roomRegister } from './copilot-rooms';
import { check } from './copilot-input';

const inventory=/\b(chambres?|pieces?|rooms?|bedrooms?|habitacion(?:es)?|cuartos?|dormitorios?|espacios?)\b/;
const count=/\b(combien|nombre|compte|compter|denombr\w*|recense\w*|total|how many|count|number of|cuant[oa]s|cantidad|numero de)\b/;
const entire=/\b(batiment|immeuble|edifice|edificio|building|tous (?:les )?(?:etages|niveaux)|tout le bloc|all (?:floors|levels)|todos los (?:niveles|pisos))\b/;
const normal=(s:string)=>fold(s.replace(/-/g,' minus ').replace(/\+/g,' plus '));
const key=(row:Row)=>typeof row.building==='string'?normal(row.building):'';
const levelKey=(row:Row)=>typeof row.level==='string'?normal(row.level):'';
function namesIn(q:string,names:Map<string,string>){
  const found=[...names].filter(([,label])=>{
    const term=fold(label);
    if(term.length<2)return (' '+q+' ').includes(' batiment '+term+' ')||(' '+q+' ').includes(' building '+term+' ');
    const words=(s:string)=>s.replace(/([a-z])(\d)/g,'$1 $2').replace(/(\d)([a-z])/g,'$1 $2');
    return (' '+words(q)+' ').includes(' '+words(term)+' ');
  });
  return found.filter(([,a])=>!found.some(([,b])=>b.length>a.length&&(' '+fold(b)+' ').includes(' '+fold(a)+' ')));
}

function list(ids:Set<string>,lang:Input['lang']){
  const values=[...ids].sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
  if(values.length>2&&values.every((id,i)=>/^\d+$/.test(id)&&id.length===values[0].length&&Number(id)===Number(values[0])+i)){
    return values[0]+' '+say(lang,'à','to','a')+' '+values[values.length-1];
  }
  return values.length<=12?values.join(', '):'';
}

// This tool receives an authorized catalogue and an authorized single-sheet
// loader. Retain only label sets while iterating, never a building of rasters.
export async function buildingInventory(input:Input,d:Snapshot,focus:Row|undefined,
    load:(plan:Row)=>Promise<Sheet|Result>,signal:AbortSignal):Promise<Result|undefined>{
  const {lang}=input;
  const t=(fr:string,en:string,es:string)=>say(lang,fr,en,es);
  const q=fold(input.question||'');
  const prev=fold(input.history?.filter(h=>h.role==='user').at(-1)?.text||'');
  if(/\b(jointes?|froides?|reserves?|issues?|incidencias?|avec|sans|seulement|par type|pmr|ada|king|queen|suites?|bains?|sanitaires?|surface\w*|dimension\w*|mesur\w*|m2|techniques?|compare\w*|conform\w*|accessibles?|with|without|con bano|sin bano)\b/.test(q))return;
  const buildings:Row[]=Array.isArray(d.site.buildings)?d.site.buildings.filter((b:Row)=>typeof b?.name==='string'):[];
  const names=new Map<string,string>();
  for(const plan of d.plans)if(key(plan))names.set(key(plan),clean(plan.building,100));
  for(const b of buildings)if(normal(b.name))names.set(normal(b.name),clean(b.name,100));
  const named=namesIn(q,names);
  const following=count.test(prev)&&inventory.test(prev)&&q.split(' ').length<=12&&
    (entire.test(q)||(entire.test(prev)&&named.length===1));
  if(!following&&!(count.test(q)&&inventory.test(q)))return;
  const all=/\b(entier|ensemble|tout ce|tout le|tous (?:les )?(?:etages|niveaux)|whole|entire|all floors|all levels|todo el|todos los|completo)\b/.test(q);
  if(!entire.test(q)&&!named.length)return;
  if(!all&&(/\b(plan|drawing|plano|rdc|r \d+|niveau \d+|etage \d+|floor \d+|piso \d+)\b/.test(q)||
    d.plans.some(p=>typeof p.name==='string'&&fold(p.name).length>=4&&q.includes(fold(p.name)))))return;
  const useCurrent=/\b(ce batiment|cet immeuble|batiment entier|tout le bloc|this (?:entire )?building|the (?:whole )?building|este edificio|todo el edificio|tous (?:les )?(?:niveaux|etages)|all (?:floors|levels)|todos los (?:niveles|pisos))\b/.test(q)||
    /\b(?:le|du) batiment$/.test(q);
  const target=named.length===1?named[0][0]:!named.length&&focus&&useCurrent?key(focus):'';
  const ask=():Result=>({mode:'rules',sources:[],text:t('Quel bâtiment dois-je compter ?','Which building should I count?','¿Qué edificio debo contar?')+
    '\n'+[...names.values()].slice(0,20).join(' · ')});
  if(!target||!names.has(target))return ask();
  const catalog=buildings.filter(b=>normal(b.name)===target);
  if(catalog.length>1)return ask();
  const name=names.get(target)!;
  const rows=d.plans.filter(p=>key(p)===target);
  if(!rows.length)return {mode:'rules',sources:[],text:name+' — '+t('Aucun plan actif accessible.','No accessible active drawing.','No hay planos activos accesibles.')};
  const floors=new Map<string,{name:string;ids:Set<string>;files:number}>();
  const declared=catalog[0]?.levels;
  if(Array.isArray(declared))for(const level of declared){
    if(typeof level?.name==='string'&&normal(level.name))floors.set(normal(level.name),{name:clean(level.name,80),ids:new Set(),files:0});
  }
  const known=floors.size>0;
  let partial=!known,duplicates=0,unreadable=0,unknown=0,other=false;
  const sources:Source[]=[];
  // Bound private opens to 12 pages and two simultaneous downloads. Report
  // uncovered sheets and levels explicitly rather than extrapolating.
  const limit=12;
  const ordered=[...rows].sort((a,b)=>Number(b.file_type==='pdf')-Number(a.file_type==='pdf'));
  const first=new Set<string>();
  const priority:Row[]=[],repeat:Row[]=[];
  for(const row of ordered){
    const floor=levelKey(row);
    if(!floor){unknown++;continue;}
    if(!floors.has(floor))floors.set(floor,{name:clean(row.level,80),ids:new Set(),files:0});
    (first.has(floor)?repeat:priority).push(row);
    first.add(floor);
  }
  const queue=[...priority,...repeat];
  const started=Date.now();
  let examined=0;
  for(let i=0;i<Math.min(limit,queue.length)&&Date.now()-started<35000;i+=2){
    check(!signal.aborted,'NETWORK');
    const batch=queue.slice(i,i+2);
    const outputs=await Promise.all(batch.map(row=>load(row)));
    for(const [j,out] of outputs.entries()){
      const row=batch[j],floor=floors.get(levelKey(row))!;
      examined++;
      if('mode' in out){unreadable++;continue;}
      check(out.source.id===row.id&&out.source.kind==='plan'&&out.input.planId===row.id&&
        out.input.projectId===input.projectId&&out.input.page===1,'FORBIDDEN');
      const register=roomRegister(out.input,out.memory);
      if(!register){unreadable++;continue;}
      if(register.partial||out.input.pageCount!==1||register.identifiers.length!==register.numberedRooms)partial=true;
      if(register.numberedBedrooms!==register.numberedRooms)other=true;
      floor.files++;
      sources.push({...evidence('plan',row,lang),page:1});
      for(const id of register.identifiers){
        if(floor.ids.has(id))duplicates++;
        floor.ids.add(id);
      }
    }
  }
  const skipped=queue.length-examined;
  const missing=[...floors.values()].filter(f=>!f.files);
  const total=[...floors.values()].reduce((n,f)=>n+f.ids.size,0);
  partial=partial||!!(skipped||unknown||unreadable||missing.length);
  const unit=other?t('pièces numérotées','numbered rooms','espacios numerados'):t('chambres numérotées','numbered bedrooms','habitaciones numeradas');
  const title=total?name+' — '+total+' '+unit+(partial?t(' relevées à ce stade',' identified so far',' identificadas hasta ahora'):''):
    name+' — '+t('Aucun décompte fiable.','No reliable count.','No hay un recuento fiable.');
  const lines=[title];
  for(const floor of [...floors.values()].slice(0,24)){
    const labels=list(floor.ids,lang);
    lines.push('• '+floor.name+' — '+(floor.files?floor.ids.size+(labels?' ('+labels+')':''):
      t('à vérifier','not verified','pendiente de revisión')));
  }
  lines.push(t('Comptage par niveau et numéro. Les espaces sans numéro sont exclus.',
    'Counted by level and number. Unnumbered spaces are excluded.',
    'Recuento por planta y número. Se excluyen espacios sin número.'));
  if(duplicates)lines.push(t('Numéros répétés au même niveau comptés une seule fois',
    'Repeated labels on the same level counted once','Números repetidos en la misma planta contados una vez')+' — '+duplicates+'.');
  if(!known)lines.push(t('Liste complète des niveaux à confirmer.','Full floor list unconfirmed.','Lista de plantas sin confirmar.'));
  if(unknown||skipped||unreadable)lines.push(t('Plans sans niveau, ignorés ou sans numéros lisibles',
    'Drawings with missing levels, skipped or without legible numbers','Planos sin planta, omitidos o sin números legibles')+' — '+(unknown+skipped+unreadable)+'.');
  return {text:lines.join('\n'),sources,mode:'rules',warning:partial?t(
    'Relevé partiel sur les premières pages accessibles. Le total du bâtiment reste à confirmer.',
    'Partial inventory of accessible first pages. Building total unconfirmed.',
    'Recuento parcial de primeras páginas accesibles. Total del edificio sin confirmar.'):undefined};
}
