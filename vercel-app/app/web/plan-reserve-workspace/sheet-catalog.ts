// Presentation only. Never change document ownership, references or the
// location persisted on a drawing, revision, or punch item.
type Entry = {
  id:string; project:string; buildingId:string; building:string; levelId:string; level:string;
  name:string; filename:string; source:string; type:string;
};
export type SheetKind = 'ceiling'|'room'|'detail'|'construction'|'slab'|'furniture'|'general'|'other';
const fold=(s:string)=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim()
  .toUpperCase().replace(/[_\s]+/g,' ');
const floorTag=(s:string)=>s.match(/\b(?:NIVEL|NIVEAU|LEVEL|NIV\.?)\s*0*(\d{1,2})\b/)?.[1];
const family=(s:string)=>s.match(/^(\d{1,4})[.-]A\d+\b/)?.[1];

function classify(s:string):SheetKind {
  if(/\b(?:MEP CEI?LING|CEILING|PLAFONDS?|CIELO RASO|FALSO TECHO)\b/.test(s))return 'ceiling';
  if(/\b(?:DETAILS?|DETALLES?|SECTIONS?|COUPES?|CORTES?|ELEVATIONS?)\b/.test(s))return 'detail';
  if(/\b(?:CONSTRUCTIVA|CONSTRUCTION|LAYOUT|PLANTA ARQUITECTONICA)\b/.test(s))return 'construction';
  if(/\b(?:LOSA|DALLE|SLAB)\b/.test(s))return 'slab';
  if(/\b(?:MOBILIARIO|MOBILIER|FURNITURE)\b/.test(s))return 'furniture';
  return 'other';
}

// An opaque media ID gives no discipline. Use only a verified file
// name once the authenticated reader has resolved the selected sheet.
export function openedSheetKind(kind:SheetKind,uri:string):SheetKind {
  if(kind!=='room'||!uri)return kind;
  try {
    const file=new URL(uri).pathname.split('/').pop()||'';
    if(classify(fold(decodeURIComponent(file)))==='ceiling')return 'ceiling';
  }catch{ /* Keep the neutral room label for an unrecognised source. */ }
  return kind;
}

export function sheetCaption(kind:SheetKind,lang:string) {
  const words={
    ceiling:['Plafonds techniques','Ceiling plans','Planos de techo'],
    room:['Détails par chambre','Room details','Detalles por habitación'],
    detail:['Détails','Details','Detalles'],
    construction:['Construction','Construction','Construcción'],
    slab:['Dalle','Slab','Losa'],
    furniture:['Mobilier','Furniture','Mobiliario'],
    general:['Plan d’ensemble','General plan','Plano general'],other:['','','']
  };
  return words[kind][lang==='en'?1:lang==='es'?2:0];
}

export function sheetCatalog(entries:Entry[]) {
  const docs=entries.map(e=>{
    const title=fold(e.name);
    const kind=classify(title+' '+fold(e.filename||''));
    return {...e,title,kind,tag:floorTag(title),family:family(title)};
  });
  const result=new Map<string,Pick<Entry,'building'|'buildingId'|'level'|'levelId'> & {kind:SheetKind;detail:boolean;room?:string}>();
  for(const doc of docs){
    if(!doc.project||!doc.id||doc.type!=='pdf')continue;
    let {building,buildingId,level,levelId,kind}=doc;
    const siblings=docs.filter(s=>s.project===doc.project&&s.type==='pdf'&&s.id!==doc.id);
    // A suffixed import must name the same printed floor AND sheet
    // series as an unambiguous general view in the parent building.
    const alias=fold(building).match(/^(.+?)\s*[-–]\s*(?:NIV(?:EL)?|LEVEL|NIVEAU)\.?\s*0*(\d{1,2})$/);
    if(alias&&doc.family&&doc.tag===alias[2]&&kind==='construction'&&buildingId){
      const parents=siblings.filter(s=>s.buildingId&&s.buildingId!==buildingId&&
        fold(s.building)===alias[1]&&s.level&&s.tag===doc.tag&&s.family===doc.family&&
        (s.kind==='furniture'||s.kind==='slab'||s.kind==='other'&&s.title.includes(alias[1].replace(/\s+\d+$/,''))));
      const base=parents[0];
      if(base&&parents.every(s=>s.buildingId===base.buildingId&&s.levelId===base.levelId&&s.level===base.level)){
        ({building,buildingId,level,levelId}=base);
      }
    }
    // Old media entries may carry only a room number. Require a series
    // AND a floor-wide drawing. Never infer a trade from a number alone.
    if(kind==='other'&&buildingId&&level&&/^\d{3,5}$/.test(doc.title)&&doc.source.startsWith('btmedia://')){
      const same=siblings.filter(s=>s.buildingId===buildingId&&s.level===level&&
        (!s.levelId||!levelId||s.levelId===levelId));
      if(same.some(s=>/^\d{3,5}$/.test(s.title)&&s.title!==doc.title&&s.source.startsWith('btmedia://'))&&
        same.some(s=>s.tag&&['slab','construction','furniture'].includes(s.kind)))kind='room';
    }
    // A numbered series with the building's own name and printed
    // level is an overview. A sheet code alone cannot establish a trade.
    const stem=fold(building).replace(/\s+\d+$/,'');
    if(kind==='other'&&doc.family&&doc.tag&&stem.length>=3&&
      doc.title.replace(/^\d+[.-]A[\d.]+\s+/,'').startsWith(stem+' ')&&
      /^(?:NIVEL|LEVEL|NIVEAU)\s*\d+$/.test(doc.title.replace(/^\d+[.-]A[\d.]+\s+/,'').slice(stem.length).trim()))kind='general';
    const explicit=doc.title.match(/^(?:CHAMBRE|HABITACION|ROOM)\s*#?\s*(\d{2,5}[A-Z]?)$/)?.[1];
    if(explicit&&kind==='other')kind='room';
    const room=explicit??((kind==='room'||kind==='ceiling'||kind==='detail')&&/^\d{3,5}$/.test(doc.title)?doc.title:undefined);
    const detail=kind==='room'||kind==='ceiling'||kind==='detail';
    result.set(doc.id,{building,buildingId,level,levelId,kind,detail,room});
  }
  return result;
}

type Row={
  id?:string; level_id?:string; levelId?:string; level_name?:string; level?:string;
  readerKind?:SheetKind; readerRoom?:string; readerDetail?:boolean;
};
const rank=(s:string)=>/^(RDC|GROUND FLOOR|PLANTA BAJA)$/.test(s)?0:
  /^(?:R|SS)\s*[+-]?\s*\d+$/.test(s)?Number(s.replace(/^SS/,'-').replace(/^R/,'').replace(/\s/g,'')):Infinity;

export function groupSheetLevels<T extends Row>(plans:readonly T[]){
  type Group={key:string;label:string;all:T[];general:T[];rooms:T[];details:T[]};
  const groups=new Map<string,Group>();
  for(const plan of plans){
    const label=String(plan.level_name||plan.level||'').trim();
    const id=plan.level_id||plan.levelId;
    const key=id?'id:'+id:'name:'+fold(label);
    let g=groups.get(key);
    if(!g){
      g={key,label,all:[],general:[],rooms:[],details:[]};
      groups.set(key,g);
    }
    g.all.push(plan);
    (plan.readerRoom?g.rooms:plan.readerDetail?g.details:g.general).push(plan);
  }
  const priority=(p:T)=>['furniture','general','construction','slab'].indexOf(p.readerKind||'other')+1||5;
  for(const g of groups.values()){
    g.general.sort((a,b)=>priority(a)-priority(b));
    g.rooms.sort((a,b)=>String(a.readerRoom).localeCompare(String(b.readerRoom),'fr',{numeric:true}));
  }
  return [...groups.values()].sort((a,b)=>rank(fold(a.label))-rank(fold(b.label))||
    a.label.localeCompare(b.label,'fr',{numeric:true}));
}

export function defaultSheet<T extends Row>(plans:readonly T[]){
  const groups=groupSheetLevels(plans);
  return groups.find(g=>g.general.length)?.general[0]??groups[0]?.all[0];
}

// Switch the whole reader, never reuse geometry or pins against a different PDF.
type Source={id:string;project:string;buildingId:string;levelId:string;source:string;type:string;kind?:SheetKind};
export function overviewFor<T extends Source>(selected:T|undefined,plans:readonly T[]){
  if(!selected?.project||!selected.buildingId||!selected.levelId||selected.kind!=='construction')return;
  const matches=plans.filter(p=>p.id!==selected.id&&p.project===selected.project&&
    p.buildingId===selected.buildingId&&p.levelId===selected.levelId&&
    p.type==='pdf'&&p.source&&p.source!==selected.source&&(p.kind==='furniture'||p.kind==='general'));
  return matches.length===1?matches[0]:undefined;
}

export type RoomHint={project:string;buildingId:string;levelId:string;room:string};
export function roomHintsFor(plans:readonly Pick<Entry,'project'|'id'>[],index:ReturnType<typeof sheetCatalog>){
  const hints:RoomHint[]=[];
  for(const p of plans){
    const v=index.get(p.id);
    if(v?.room&&v.buildingId&&v.levelId&&p.project)
      hints.push({project:p.project,buildingId:v.buildingId,levelId:v.levelId,room:v.room});
  }
  return hints;
}

export const zoneKey=(name:string)=>fold(name).replace(/^(?:CHAMBRE|HABITACION|ROOM|CH\.?)\s*#?\s*(?=\d)/,'');
export function zoneSuggestions(hints:RoomHint[],buildingId:string,levelId:string,
  existing:readonly {name?:string|null}[],room?:string){
  if(!buildingId||!levelId)return [];
  const used=new Set(existing.map(z=>zoneKey(z.name||'')));
  return [...new Set(hints.filter(h=>h.buildingId===buildingId&&h.levelId===levelId&&
    (!room||room===h.room)&&!used.has(h.room)).map(h=>h.room))]
    .sort((a,b)=>a.localeCompare(b,'fr',{numeric:true})).map(n=>'Chambre '+n);
}
