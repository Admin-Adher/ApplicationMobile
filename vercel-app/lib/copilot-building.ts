import type { Input,Result,Source } from '../../lib/copilot/contracts';
import { fold } from '../../lib/copilot/retrieval';
import { clean,say } from './copilot-evidence';
import type { Row,Snapshot } from './copilot-data';
import { coverageLine,incomplete,surveyPlans,type SurveyLoader } from './copilot-survey';
import { bedroomEvidence } from './copilot-bedrooms';
import { roomRegister } from './copilot-rooms';
import { gridOf,type Grid } from './copilot-grid';
import { auditBedrooms,roomAlignment,type FloorEvidence } from './copilot-bedroom-audit';
import type { ModelInput,ModelResult } from './copilot-model';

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

export const wholeSite=/\b((?:les|the|los) \d+ (?:plans|pdfs?|drawings|planos)|tous (?:les )?(?:batiments|immeubles|blocs|plans|pdf)|(?:plans|batiments|blocs) confondus|(?:ensemble|totalite) des (?:plans|batiments)|(?:tout le|ensemble du|totalite du) (?:chantier|projet|site)|(?:chantier|projet) entier|all (?:project )?(?:plans|buildings|drawings|blocks|pdfs)|(?:whole|entire) (?:site|project)|toda la obra|todo el proyecto|todos los (?:planos|edificios|bloques))\b/;
const bedrooms=/\b(chambres?|bedrooms?|habitacion(?:es)?|dormitorios?)\b/;
const titleLevel=(row:Row)=>Number(fold(row.name||'').match(/\b(?:nivel|niveau|level) (\d+)\b/)?.[1]);

type RecordPage={
  row:Row;source:Source;ids:string[];suggested:number;other:boolean;
  series?:string;references:Set<string>;grid?:Grid;
};
type Floor={name:string;ids:Set<string>;files:number;suggested:number};
const emptyFloor=(name:string):Floor=>({name,ids:new Set(),files:0,suggested:0});

// Do not infer identity from a shared PDF or a repeated room number. Some
// catalogues also file a discipline sheet under an undeclared "-level N"
// suffix. Require both the printed storey and the complete ID set to agree.
function overlapping(page:RecordPage,pages:RecordPage[],declared:Set<string>){
  const {row,ids}=page;
  const suffix=row.building?.match(/^(.+?)\s*[-_]\s*(?:niv(?:el|eau)?|level)\s*(\d+)$/i);
  if(suffix&&!declared.has(key(row))&&Number(suffix[2])===titleLevel(row)&&ids.length>1){
    const same=pages.find(p=>key(p.row)===normal(suffix[1])&&titleLevel(p.row)===titleLevel(row)&&
      p.ids.length===ids.length&&p.ids.every(id=>ids.includes(id)));
    if(same)return same;
  }
  // An apartment detail can be filed under its own name. Only reconcile a
  // unique reference to that drawing series, same level and parent name.
  if(page.series&&ids.length&&levelKey(row)){
    const candidates=pages.filter(p=>p!==page&&p.suggested>=ids.length&&
      key(p.row)&&fold(row.building||'').startsWith(fold(p.row.building)+' ')&&
      levelKey(p.row)===levelKey(row)&&p.references.has(page.series!));
    if(candidates.length===1)return candidates[0];
  }
}

// This tool receives an authorized catalogue and an authorized single-sheet
// loader. Retain only label sets while iterating, never a building of rasters.
export async function buildingInventory(input:Input,d:Snapshot,focus:Row|undefined,
    load:SurveyLoader,signal:AbortSignal,generate?:(input:ModelInput)=>Promise<ModelResult>):Promise<Result|undefined>{
  const started=Date.now();
  const {lang}=input;
  const t=(fr:string,en:string,es:string)=>say(lang,fr,en,es);
  let q=fold(input.question||'');
  const prev=fold(input.history?.filter(h=>h.role==='user').at(-1)?.text||'');
  if(wholeSite.test(q)&&!inventory.test(q)&&q.split(' ').length<=10&&inventory.test(prev)&&count.test(prev))q=prev+' '+q;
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
  const scopedPlans=(named.length===1||/\b(ce batiment|this building|este edificio)\b/.test(q))&&
    /\b(plans|planos|drawings)\b/.test(q)&&!/\b(tous (?:les )?batiments|batiments confondus|all buildings|todos los edificios)\b/.test(q);
  const across=(wholeSite.test(q)&&!scopedPlans)||(!named.length&&/\b(du chantier|du projet|sur le chantier|on site|de la obra)\b/.test(q)&&
    !/\b(ce plan|cet etage|ce batiment|this plan|this building|este plano|este edificio)\b/.test(q))||
    (!input.focus&&!named.length&&/\b(au total|in total|en total)\b/.test(q)&&!entire.test(q)&&!/\b(plan|page|drawing|plano)\b/.test(q));
  if(!across&&!entire.test(q)&&!named.length)return;
  if(!across&&!scopedPlans&&!all&&(/\b(plan|drawing|plano|rdc|r \d+|niveau \d+|etage \d+|floor \d+|piso \d+)\b/.test(q)||
    d.plans.some(p=>typeof p.name==='string'&&fold(p.name).length>=4&&q.includes(fold(p.name)))))return;
  const useCurrent=/\b(ce batiment|cet immeuble|batiment entier|tout le bloc|this (?:entire )?building|the (?:whole )?building|este edificio|todo el edificio|tous (?:les )?(?:niveaux|etages)|all (?:floors|levels)|todos los (?:niveles|pisos))\b/.test(q)||
    /\b(?:le|du) batiment$/.test(q);
  const target=named.length===1?named[0][0]:!named.length&&focus&&useCurrent?key(focus):'';
  const ask=():Result=>({mode:'rules',sources:[],text:t('Quel bâtiment dois-je compter ?','Which building should I count?','¿Qué edificio debo contar?')+
    '\n'+[...names.values()].slice(0,20).join(' · ')});
  if(!across&&(!target||!names.has(target)))return ask();
  const catalog=buildings.filter(b=>normal(b.name)===target);
  if(!across&&catalog.length>1)return ask();
  const name=across?t('Chantier entier','Entire project','Toda la obra'):names.get(target)!;
  const rows=across?d.plans:d.plans.filter(p=>key(p)===target);
  if(!rows.length)return {mode:'rules',sources:[],text:name+' — '+t('Aucun plan actif accessible.','No accessible active drawing.','No hay planos activos accesibles.')};
  const onlyBeds=bedrooms.test(q)&&!/\b(pieces?|rooms?|espacios?|cuartos?)\b/.test(q);
  const pages:RecordPage[]=[];
  const coverage=await surveyPlans(input,rows,load,signal,(row,sheet)=>{
    const reg=onlyBeds?undefined:roomRegister(sheet.input,sheet.memory,true);
    const beds=bedroomEvidence(sheet);
    const other=!!reg&&reg.numberedRooms!==reg.numberedBedrooms;
    const ids=other?[...new Set([...reg.identifiers,...beds.ids])]:beds.ids;
    const text=sheet.input.pages?.[0]?.text||'';
    const series=/\b(\d+\.[a-z]\d+\.\d+[a-z])\.\d+\b/gi;
    const references=new Set(Array.from(text.matchAll(series),m=>m[1].toUpperCase()));
    const title=String(row.name||'').matchAll(series).next().value;
    pages.push({row,source:sheet.source,ids,suggested:beds.suggested,other,references,grid:onlyBeds?gridOf(sheet.input):undefined,series:title?.[1].toUpperCase()});
  });
  const grouped=new Map<string,Map<string,Floor>>();
  const declared=new Set(buildings.map(b=>normal(b.name)));
  const floorsFor=(building:string)=>{
    if(!grouped.has(building))grouped.set(building,new Map());
    return grouped.get(building)!;
  };
  let unknown=0,duplicates=0,overlaps=0,other=false,unlabelled=0;
  let partial=incomplete(coverage)||!(across?buildings:catalog).length;
  for(const b of across?buildings:catalog){
    if(!Array.isArray(b.levels)||!b.levels.length){partial=true;continue;}
    const floors=floorsFor(normal(b.name));
    for(const level of b.levels){
      if(typeof level?.name==='string'&&normal(level.name))floors.set(normal(level.name),emptyFloor(clean(level.name,80)));
    }
  }
  const sources:Source[]=[];
  for(const page of pages){
    const {row,ids,suggested}=page;
    if(!key(row)||!levelKey(row)){unknown++;continue;}
    const parent=overlapping(page,pages,declared);
    if(parent){
      overlaps++;
      if(!parent.suggested)continue;
      // Preserve the actual bedroom identifiers printed in a detail.
      // Credit them against, rather than in addition to, the overview.
    }
    const floors=floorsFor(key(parent?.row??row));
    if(!floors.has(levelKey(row)))floors.set(levelKey(row),emptyFloor(clean(row.level,80)));
    const floor=floors.get(levelKey(row))!;
    if(!ids.length&&!suggested){unlabelled++;continue;}
    other||=page.other;
    floor.files++;
    sources.push(page.source);
    // Graphical suggestions have no stable identity across disciplines.
    // Use the largest single-sheet estimate, never the sum of overlays.
    floor.suggested=Math.max(floor.suggested,ids.length+suggested);
    for(const id of ids){
      if(floor.ids.has(id))duplicates++;
      floor.ids.add(id);
    }
  }
  const details:string[]=[];
  let total=0,estimated=0;
  const floorEvidence:FloorEvidence[]=[];
  for(const [block,floors] of grouped){
    let subtotal=0,extra=0;
    for(const floor of floors.values()){
      if(!floor.files)partial=true;
      subtotal+=floor.ids.size;
      const inferred=Math.max(0,floor.suggested-floor.ids.size);
      extra+=inferred;
      if(floor.ids.size||inferred)floorEvidence.push({building:names.get(block)!,level:floor.name,
        labels:[...floor.ids],estimated:inferred});
      if(!across){
        const labels=list(floor.ids,lang);
        details.push('• '+floor.name+' — '+(floor.files?Math.max(floor.ids.size,floor.suggested)+(labels?' ('+labels+')':''):
          t('à vérifier','not verified','pendiente de revisión')));
      }
    }
    total+=subtotal;
    estimated+=extra;
    if(across&&subtotal+extra)details.push('• '+names.get(block)+' — '+(subtotal+extra)+(extra?' ≈':''));
  }
  partial||=!!(unknown||unlabelled||estimated||overlaps);
  const unit=total===1?(other?t('pièce numérotée','numbered room','espacio numerado'):t('chambre numérotée','numbered bedroom','habitación numerada')):
    other?t('pièces numérotées','numbered rooms','espacios numerados'):t('chambres numérotées','numbered bedrooms','habitaciones numeradas');
  const spaces=total+estimated===1?(other?t('pièce','room','espacio'):t('chambre','bedroom','habitación')):
    other?t('pièces','rooms','espacios'):t('chambres','bedrooms','habitaciones');
  const title=estimated?name+' — '+t('environ ','about ','aprox. ')+(total+estimated)+' '+spaces:
    total?name+' — '+total+' '+unit+(partial?t(' relevées à ce stade',' identified so far',' identificadas hasta ahora'):''):
      name+' — '+t('Aucun décompte fiable.','No reliable count.','No hay un recuento fiable.');
  const lines=[title,coverageLine(coverage,lang)];
  if(estimated)lines.push((total?total+' '+unit+' + ':'')+estimated+' '+(estimated===1?
    t('estimée d’après le mobilier (≈).','estimated from furniture (≈).','estimada por el mobiliario (≈).'):
    t('estimées d’après le mobilier (≈).','estimated from furniture (≈).','estimadas por el mobiliario (≈).')));
  if(duplicates)lines.push(t('Numéros répétés au même niveau comptés une seule fois',
    'Repeated labels on the same level counted once','Números repetidos en la misma planta contados una vez')+' — '+duplicates+'.');
  if(overlaps)lines.push(t('Recoupements probables entre plans, à vérifier','Likely drawing overlaps to check','Posibles solapamientos por revisar')+' — '+overlaps+'.');
  if(unknown||unlabelled)lines.push(t('Pages sans localisation ou sans repère exploitable',
    'Pages without location or usable labels','Páginas sin ubicación o identificación útil')+' — '+(unknown+unlabelled)+'.');
  if(!estimated)lines.push(t('Comptage par bâtiment, niveau et numéro. Les espaces sans numéro sont exclus.',
    'Counted by building, floor and number. Unnumbered spaces are excluded.',
    'Recuento por edificio, planta y número. Se excluyen espacios sin número.'));
  // Only presentation is shortened. The totals cover every surveyed row.
  let size=lines.join('\n').length;
  for(const line of details){
    if((size+=line.length+1)>7200){lines.push('…');break;}
    lines.push(line);
  }
  const baseline:Result={text:lines.join('\n'),sources:sources.slice(0,12),mode:'rules',warning:partial?t(
    'Relevé partiel ou estimatif. Vérifier les niveaux couverts et les espaces sans numéro avant de retenir un total.',
    'Partial or estimated count. Verify floor coverage and unnumbered spaces before confirming the total.',
    'Recuento parcial o estimado. Verifica las plantas y los espacios sin número antes de confirmar el total.'):undefined};
  if(across&&onlyBeds&&generate){
    const geometry=roomAlignment(floorEvidence,pages.filter(p=>key(p.row)&&levelKey(p.row)).map(p=>({
      building:names.get(key(p.row))!,level:clean(p.row.level,80),label:clean(p.row.name,160),labels:p.ids,
      grid:p.grid,source:p.source,
    })));
    return auditBedrooms(input,baseline,floorEvidence,geometry,sources,generate,
      !incomplete(coverage)&&!signal.aborted&&Date.now()-started<40_000);
  }
  return baseline;
}
