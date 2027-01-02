// Presentation only. Never change document ownership, references or the
// location persisted on a drawing, revision, or punch item.
type Entry = {
  id:string; project:string; buildingId:string; building:string; levelId:string; level:string;
  name:string; filename:string; source:string; type:string;
};
export type SheetKind = 'ceiling'|'room'|'detail'|'construction'|'slab'|'furniture'|'other';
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
    furniture:['Mobilier','Furniture','Mobiliario'],other:['','','']
  };
  return words[kind][lang==='en'?1:lang==='es'?2:0];
}

export function sheetCatalog(entries:Entry[]) {
  const docs=entries.map(e=>{
    const title=fold(e.name);
    const kind=classify(title+' '+fold(e.filename||''));
    return {...e,title,kind,tag:floorTag(title),family:family(title)};
  });
  const result=new Map<string,Pick<Entry,'building'|'buildingId'|'level'|'levelId'> & {kind:SheetKind;detail:boolean}>();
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
    const detail=kind==='room'||kind==='ceiling'||kind==='detail';
    result.set(doc.id,{building,buildingId,level,levelId,kind,detail});
  }
  return result;
}
