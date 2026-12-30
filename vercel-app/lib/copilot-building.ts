import type { Input,Result,Source } from '../../lib/copilot/contracts';
import { fold } from '../../lib/copilot/retrieval';
import { clean,say } from './copilot-evidence';
import type { Row,Snapshot } from './copilot-data';
import { coverageLine,incomplete,surveyPlans,type SurveyLoader } from './copilot-survey';
import { bedroomEvidence } from './copilot-bedrooms';
import { inventoryScope,numberedOnly,quantityRequest,requestedScope,restrictedCount } from './copilot-room-intent';
import { roomRegister } from './copilot-rooms';
import { gridOf,type Grid } from './copilot-grid';
import { auditBedrooms,roomAlignment,type FloorEvidence } from './copilot-bedroom-audit';
import type { ModelInput,ModelResult } from './copilot-model';

const inventory=/\b(chambres?|pieces?|rooms?|bedrooms?|habitacion(?:es)?|cuartos?|dormitorios?|espacios?|estancias?|recamaras?)\b/;
const entire=/\b(batiment|immeuble|edifice|edificio|inmueble|building|bloc|block|bloque|tower|tour|torre|tous (?:les )?(?:etages|niveaux)|tout le bloc|all (?:floors|levels)|todos los (?:niveles|pisos))\b/;
const normal=(s:string)=>fold(s.replace(/-/g,' minus ').replace(/\+/g,' plus '));
const key=(row:Row)=>typeof row.building==='string'?normal(row.building):'';
const levelKey=(row:Row)=>typeof row.level==='string'?normal(row.level):'';
// Match only a complete known type + direction, and never resolve collisions
// by order. The catalogue still supplies the exact building and drawing IDs.
const kinds:Record<string,string>={
  tour:'tower',torre:'tower',tower:'tower',bloc:'block',block:'block',bloque:'block',
  batiment:'building',immeuble:'building',edificio:'building',building:'building',
};
const directions:Record<string,string>={
  est:'east',east:'east',este:'east',ouest:'west',west:'west',oeste:'west',
  nord:'north',north:'north',norte:'north',sud:'south',south:'south',sur:'south',
};
function aliases(label:string){
  const words=label.split(' ');
  if(words.length!==2)return [];
  const [a,b]=words;
  const type=kinds[a]||kinds[b],direction=directions[kinds[a]?b:a];
  if(!type||!direction)return [];
  const aliases:string[]=[];
  for(const [name,kind] of Object.entries(kinds))if(kind===type){
    const lang=['tour','bloc','batiment','immeuble'].includes(name)?0:['tower','building','block'].includes(name)?1:2;
    const points=[['nord','sud','est','ouest'],['north','south','east','west'],['norte','sur','este','oeste']];
    const point=points[lang].find(s=>directions[s]===direction)!;
    aliases.push(lang===1?point+' '+name:name+' '+point);
    if(lang===1)aliases.push(point+'ern '+name);
  }
  return aliases;
}

function namesIn(q:string,names:Map<string,string>){
  const words=(s:string)=>s.replace(/([a-z])(\d)/g,'$1 $2').replace(/(\d)([a-z])/g,'$1 $2');
  const haystack=' '+words(q)+' ';
  const found=[...names].filter(([,label])=>{
    const term=fold(label);
    if(term.length<2)return Object.keys(kinds).some(noun=>haystack.includes(' '+noun+' '+term+' '));
    return [term,...aliases(term)].some(name=>haystack.includes(' '+words(name)+' '));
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
const bedrooms=/\b(chambres?|bedrooms?|habitacion(?:es)?|dormitorios?|recamaras?|guest rooms?)\b/;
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
    // Two copies of an overview may point to the same parent floor.
    // Credit the detail once there, but do not choose between buildings.
    if(candidates.length && candidates.every(p=>key(p.row)===key(candidates[0].row)))return candidates[0];
  }
}

// This tool receives an authorized catalogue and an authorized single-sheet
// loader. Retain only label sets while iterating, never a building of rasters.
export async function buildingInventory(input:Input,d:Snapshot,focus:Row|undefined,
    load:SurveyLoader,signal:AbortSignal,generate?:(input:ModelInput)=>Promise<ModelResult>):Promise<Result|undefined>{
  const started=Date.now();
  const {lang}=input;
  const t=(fr:string,en:string,es:string)=>say(lang,fr,en,es);
  // The plan shortcut prefixes its current page. An explicit page in
  // the question itself still wins over a project or building name.
  const raw=input.question||'';
  let q=requestedScope(raw,text=>d.plans.some(p=>{
    const term=typeof p.building==='string'?fold(p.building):'';
    return term.length>=3&&(' '+text+' ').includes(' '+term+' ');
  }));
  const prev=fold(input.history?.filter(h=>h.role==='user').at(-1)?.text||'');
  const short=q.split(' ').length<=12;
  // In a short question the user may put a named building first.
  // Only accept that form with a separately grounded inventory scope.
  const nominal=q.split(' ').length<=10&&/\b(?:bedrooms|rooms|chambres|dormitorios|habitaciones) (?:on |sur |en )?(?:all|tous|toutes|todos|todas)\b/.test(q);
  const priorCount=short&&inventory.test(prev)&&quantityRequest(prev)&&!restrictedCount(prev);
  if(!priorCount&&!inventory.test(q))return;
  const buildings:Row[]=Array.isArray(d.site.buildings)?d.site.buildings.filter((b:Row)=>typeof b?.name==='string'):[];
  const names=new Map<string,string>();
  for(const plan of d.plans)if(key(plan))names.set(key(plan),clean(plan.building,100));
  for(const b of buildings)if(normal(b.name))names.set(normal(b.name),clean(b.name,100));
  const named=namesIn(q,names);
  // A multi-word proper name can contain a room type, trade or floor.
  // Mask only a unique, exact catalogue term, leaving actual filters and
  // a separate counted noun intact. Never infer a name from partial text.
  if(named.length===1){
    const term=fold(named[0][1]);
    if(term.includes(' ')){
      const masked=(' '+q+' ').replace(' '+term+' ',' buildingalias ').trim();
      if(inventory.test(masked)&&quantityRequest(masked))q=masked;
    }
  }
  const countRequested=quantityRequest(q)||nominal;
  const repeat=priorCount&&wholeSite.test(q)&&!inventory.test(q)&&!countRequested;
  if(restrictedCount(q))return;
  const following=priorCount&&!inventory.test(q)&&!countRequested&&
    (repeat||entire.test(q)||(entire.test(prev)&&named.length===1));
  if(following&&!repeat&&/\b(plan|drawing|plano|page|pagina)\b/.test(prev)&&named.length===1)return;
  if(!following&&!(countRequested&&inventory.test(q)))return;
  const intent=inventoryScope(q,named.length>0,fold(d.site.name||''));
  if(intent==='local')return;
  const scopedPlans=(named.length===1||entire.test(q))&&/\b(plans|planos|drawings)\b/.test(q)&&
    !/\b(tous (?:les )?batiments|batiments confondus|all buildings|todos los edificios)\b/.test(q);
  const enumerated=named.length>1&&named.length===names.size&&d.plans.every(p=>key(p))&&
    /\b(et|and|y|ensemble|combined|juntas|juntos)\b/.test(q);
  const across=enumerated||!named.length&&!scopedPlans&&(wholeSite.test(q)||intent==='site'||
    !input.focus&&/\b(au total|in total|en total)\b/.test(q)&&!entire.test(q));
  if(!across&&!entire.test(q)&&!named.length&&intent!=='building')return;
  if(!across&&!scopedPlans&&d.plans.some(p=>typeof p.name==='string'&&fold(p.name).length>=4&&
    (' '+q+' ').includes(' '+fold(p.name)+' ')&&fold(p.name)!==fold(p.building||'')))return;
  const useCurrent=/\b((ce|cet|cette|le|du|la|ce meme|l|tout ce|toute cette) (batiment|bloc|immeuble|tour)|(?:batiment|immeuble|bloc) entier|tour entiere|(?:this|the|that) (?:(?:entire|whole|current|selected) )?(?:building|tower|block)|(?:este|esta|ese|esa|el|del|la) (?:(?:mismo|misma) )?(?:edificio|bloque|torre|inmueble)|tous (?:les )?(?:niveaux|etages)|all (?:floors|levels)|todos los (?:niveles|pisos)|todas las plantas)\b/.test(q);
  if(following)q=prev+' '+q;
  const unknownCode=/\b(?:batiment|bloc|tour|immeuble|block|building|tower|edificio|torre|bloque) (?:[a-z]?\d+|[a-z]$|[b-hj-z]|nord|sud|est|ouest|north|south|east|west|norte|sur$|este|oeste)\b/.test(q);
  const target=named.length===1?named[0][0]:!named.length&&focus&&useCurrent&&!unknownCode?key(focus):'';
  const ask=():Result=>({mode:'rules',sources:[],text:t('Quel bâtiment dois-je compter ?','Which building should I count?','¿Qué edificio debo contar?')+
    '\n'+[...names.values()].slice(0,20).join(' · ')});
  if(!across&&(!target||!names.has(target)))return ask();
  const catalog=buildings.filter(b=>normal(b.name)===target);
  if(!across&&catalog.length>1)return ask();
  const name=across?t('Chantier entier','Entire project','Toda la obra'):names.get(target)!;
  const rows=across?d.plans:d.plans.filter(p=>key(p)===target);
  if(!rows.length)return {mode:'rules',sources:[],text:name+' — '+t('Aucun plan actif accessible.','No accessible active drawing.','No hay planos activos accesibles.')};
  const onlyBeds=bedrooms.test(q)&&!/\b(pieces?|rooms?|espacios?|cuartos?|estancias?)\b/.test(q.replace(/\bguest rooms?\b/g,'bedrooms'));
  const numbered=numberedOnly.test(q);
  const pages:RecordPage[]=[];
  const suiteSources:Source[]=[];
  let graphical=0,unclassified=0;
  const coverage=await surveyPlans(input,rows,load,signal,(row,sheet)=>{
    if(sheet.input.analysis)graphical++;
    const reg=onlyBeds?undefined:roomRegister(sheet.input,sheet.memory,true);
    const beds=bedroomEvidence(sheet);
    if(beds.suites?.length)suiteSources.push(sheet.source);
    const other=!!reg&&reg.numberedRooms!==reg.numberedBedrooms;
    // On a detail, a bedroom sub-code can already be represented by
    // its parent room on the overview. Add each physical bedroom once.
    const normalized=new Set(reg?.bedroomIds);
    const ids=other?[...new Set([...reg.identifiers.filter(id=>!normalized.has(id)),...beds.ids])]:beds.ids;
    if(reg?.uses.unknown)unclassified++;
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
      const inferred=numbered?0:Math.max(0,floor.suggested-floor.ids.size);
      extra+=inferred;
      if(floor.ids.size||inferred)floorEvidence.push({building:names.get(block)!,level:floor.name,
        labels:[...floor.ids],estimated:inferred});
      if(!across){
        const labels=list(floor.ids,lang);
        details.push('• '+floor.name+' — '+(floor.files?(floor.ids.size+inferred)+(labels?' ('+labels+')':''):
          t('à vérifier','not verified','pendiente de revisión')));
      }
    }
    total+=subtotal;
    estimated+=extra;
    if(across&&subtotal+extra)details.push('• '+names.get(block)+' — '+(subtotal+extra)+(extra?' ≈':''));
  }
  partial||=!!(unknown||unlabelled||estimated||overlaps||unclassified||suiteSources.length);
  const unit=total===1?(other?t('pièce numérotée','numbered room','espacio numerado'):t('chambre numérotée','numbered bedroom','habitación numerada')):
    other?t('pièces numérotées','numbered rooms','espacios numerados'):t('chambres numérotées','numbered bedrooms','habitaciones numeradas');
  const spaces=total+estimated===1?(other?t('pièce','room','espacio'):t('chambre','bedroom','habitación')):
    other?t('pièces','rooms','espacios'):t('chambres','bedrooms','habitaciones');
  const title=estimated?name+' — '+t('environ ','about ','aprox. ')+(total+estimated)+' '+spaces:
    total?name+' — '+total+' '+unit+(partial?t(' relevées à ce stade',' identified so far',' identificadas hasta ahora'):''):
      name+' — '+t('Aucun décompte fiable.','No reliable count.','No hay un recuento fiable.');
  const lines=[title,coverageLine(coverage,lang)];
  if(suiteSources.length)lines.push(t(
    'Vérifier la distribution des suites. Un numéro de suite ne donne pas le nombre de chambres. Pages concernées',
    'Check suite layouts. A suite number does not establish a bedroom count. Pages to check',
    'Verificar la distribución de las suites. El número de suite no indica cuántos dormitorios contiene. Páginas a revisar')+
    ' — '+suiteSources.length+'.');
  const missingGraphics=onlyBeds&&!numbered&&coverage.pages>graphical;
  if(missingGraphics){
    partial=true;
    lines.push(t('Pages sans analyse graphique','Pages without graphical analysis','Páginas sin análisis gráfico')+' — '+(coverage.pages-graphical)+'.');
  }
  if(estimated)lines.push((total?total+' '+unit+' + ':'')+estimated+' '+(estimated===1?
    t('estimée d’après le mobilier (≈).','estimated from furniture (≈).','estimada por el mobiliario (≈).'):
    t('estimées d’après le mobilier (≈).','estimated from furniture (≈).','estimadas por el mobiliario (≈).')));
  if(duplicates)lines.push(t('Numéros répétés au même niveau comptés une seule fois',
    'Repeated labels on the same level counted once','Números repetidos en la misma planta contados una vez')+' — '+duplicates+'.');
  if(overlaps)lines.push(t('Recoupements probables entre plans, à vérifier','Likely drawing overlaps to check','Posibles solapamientos por revisar')+' — '+overlaps+'.');
  if(unclassified)lines.push(t('Pages avec des repères non classés à vérifier',
    'Pages with unclassified labels to check','Páginas con etiquetas sin clasificar por verificar')+' — '+unclassified+'.');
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
  if(suiteSources.length){
    const seen=new Set(sources.map(s=>JSON.stringify([s.id,s.page])));
    for(const s of suiteSources){
      const key=JSON.stringify([s.id,s.page]);
      if(!seen.has(key))sources.push(s);
      seen.add(key);
    }
  }
  const baseline:Result={text:lines.join('\n'),sources:sources.slice(0,12),mode:'rules',warning:partial?t(
    'Relevé partiel ou estimatif. Vérifier les niveaux couverts et les espaces sans numéro avant de retenir un total.',
    'Partial or estimated count. Verify floor coverage and unnumbered spaces before confirming the total.',
    'Recuento parcial o estimado. Verifica las plantas y los espacios sin número antes de confirmar el total.'):undefined};
  if(across&&onlyBeds&&generate){
    const geometry=numbered||missingGraphics||incomplete(coverage)?undefined:roomAlignment(floorEvidence,pages.filter(p=>key(p.row)&&levelKey(p.row)).map(p=>({
      building:names.get(key(p.row))!,level:clean(p.row.level,80),label:clean(p.row.name,160),labels:p.ids,
      grid:p.grid,source:p.source,
    })));
    return auditBedrooms(input,baseline,floorEvidence,geometry,sources,generate,
      !missingGraphics&&!incomplete(coverage)&&!signal.aborted&&Date.now()-started<40_000);
  }
  return baseline;
}
