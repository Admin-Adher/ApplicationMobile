import type { Input } from '../../lib/copilot/contracts';
import { mergeFeatures, type PlanFeature, type PlanMemory } from '../../lib/copilot/plan-intelligence';

export const normalizeRoomText=(s:string)=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase()
  .replace(/[‐‑–—]/g,'-').replace(/\s+/g,' ').trim();
const names=/\b(?:CHAMBRE|HABITACION|DORMITORIO|RECAMARA|ALCOBA|(?:MASTER |PRIMARY )?BEDROOM|GUEST ?ROOM|(?:TWIN|DOUBLE|SINGLE|KING|QUEEN) ROOM|ROOM|PIECE)\b/g;
// Only skip known sleeping-room qualifiers, never arbitrary words between
// a noun and a number. A bed quantity or an area is not a room tag.
const qualifiers=/^(?: (?:PRINCIPALE?|PARENTALE|DES PARENTS|D['’ ]AMIS|A COUCHER|ADULTE|ENFANTS?|DES ENFANTS|BEBE|ADOLESCENT|INVITES?|INFANTIL|DE VISITAS|DE HUESPEDES|DE INVITADOS|DE MATRIMONIO|JUVENIL|PMR|ADA|ACCESSIBLE|ACCESIBLE|ADAPTEE?|ADAPTAD[AO]|FAMILIALE|FAMILIAR|FAMILY|DOUBLE|DOBLE|SIMPLE|INDIVIDU[AE]L(?:LE)?|TRIPLE|TWIN|KING|QUEEN|DELUXE|STANDARD|ESTANDAR|SUPERIEURE|SUPERIOR|CONFORT|DE LUXE|DE LUJO|MATRIMONIAL|COMMUNICANTE|CONECTADA|AVEC (?:DEUX )?LITS(?: JUMEAUX)?|CON DOS CAMAS|A LITS JUMEAUX)\b){1,3}/;
const capacity=/^ *(?:LITS?|COUCHAGES?|PERSONNES?|PLACES?|PLAZAS?|CAMAS?|PERSONAS?|BEDS?|GUESTS?|PERSONS?|PAX)\b/;
const belongsTo=/\b(?:(?:PORTE|FENETRE|SALLE DE BAINS?|SDB|DOUCHE|WC|TERRASSE|BALCON|PLACARD|DRESSING|PENDERIE|RANGEMENT|ACCES) (?:DE (?:LA )?)?|(?:PUERTA|VENTANA|BANO|DUCHA|TERRAZA|ARMARIO|VESTIDOR|BALCON|ACCESO) (?:DE (?:LA )?)?|(?:DOOR|WINDOW|BATHROOM|SHOWER|TERRACE|BALCONY|CLOSET|WARDROBE|DRESSING ROOM) (?:(?:OF|TO|FOR|OFF) (?:THE )?)?)$/;
// "Bedroom <id> closet" identifies an accessory, not a second room.
// A following independently numbered tag can instead be an adjacent space.
const accessory=/^ *(?:[-:(] *)?(?:CLOSET|WARDROBE|DRESSING ROOM|WALK[ -]IN CLOSET|DOOR|WINDOW|PLACARD|PENDERIE|DRESSING|PORTE|FENETRE|VESTIDOR|ARMARIO|PUERTA|VENTANA)\b *(?:$|[.·;,)])/;
const generic=/^(?:ROOM|PIECE)\b/;
const service=/\b(?:IT|HVAC|MEP|AHU|UPS|MDF|IDF|TELECOMS?|ELECTRIC(?:AL)?|ELEC\.?|MECH\.?|MECHANICAL|TECHNICAL|SERVER|CONTROL|BOILER|MACHINERY|MACHINE|GENERATOR|TRANSFORMER|SWITCHGEAR|PUMP|EQUIPMENT|PLANT|SERVICE|UTILITY|FREEZER|COLD|STORAGE|LAUNDRY|MEETING|DINING|LIVING|CHANGING|STEAM|TREATMENT) *$/;
const excludedUse=/^[ :(-]*(?:FROIDE?S?|FRI[AO]S?|FRIGORIFIQUE|POSITIVE|NEGATIVE|TECHNIQUE|TECNIC[AO]|ELECTRIQUE|ELECTRIC[AO]|DE (?:TIRAGE|VISITE|VANNES?|COMPTAGE|TELECOMUNICACIONES|MAQUINAS|EQUIPOS|BOMBAS)|COLD|MECHANICAL|TECHNICAL|ELECTRICAL|FIRE PUMP|FREEZER|HVAC|CVC|MEP)\b(?! ROOM\b)/;
const dimensions=/^(?: *[.,/] *\d| *[%×²³'"′″’”]| *X\d| *(?:M[²³23]?|CM[²2]?|MM[²2]?|FT[²2]?|SQ|SF|(?:CENTI|MILLI|MILI)?MET(?:RES?|ERS?|ROS?)|PI[²2]?|X)\b)/;
// An ordinal followed by a bedding type is local to the suite. Prefer
// the actual tag printed after it, including any alphanumeric subcode.
const tag=/^ *:? *(?:(\d{1,2}) *\([A-Z /-]{1,18}\) +)?(#|N\.?[°º]|NO\.?|NUMERO|NUMBER|NUM\.?)? *:? *((?:[A-Z]{1,3}-?)?\d{1,5}[A-Z]?(?:-\d{1,5}[A-Z]?)?)\b/;
type Code={id:string;bedroom:boolean;ordinal?:string;key:string};
function codes(value:string,blocked?:Set<string>){
  const text=normalizeRoomText(value),found:Code[]=[];
  for(const name of text.matchAll(names)){
    const index=name.index!,start=index+name[0].length;
    const bedroom=!generic.test(name[0]);
    const following=text.slice(start,start+90);
    const staff=name[0]==='CHAMBRE'?/^ DE SERVICE\b/.exec(following):
      name[0]==='DORMITORIO'?/^ DE SERVICIO\b/.exec(following):null;
    const descriptor=staff?.[0]??(bedroom?qualifiers.exec(following)?.[0]:undefined);
    const end=start+(descriptor?.length??0);
    const match=tag.exec(text.slice(end,end+100));
    if(!match)continue;
    const [,ordinal,marker,id]=match,tail=text.slice(end+match[0].length,end+match[0].length+50);
    if(ordinal&&excludedUse.test(match[0].slice(match[0].indexOf('(')))){
      blocked?.add(name[0]+' '+ordinal);
      continue;
    }
    const key=name[0]+' '+id;
    const compactSize=!marker&&(/^(?:\d+M|(?:M|MM|CM|FT)[23])$/.test(id)||/^\d+X$/.test(id)&&/^ +\d/.test(tail));
    const prefix=text.slice(Math.max(0,index-42),index);
    if((!bedroom||name[0].endsWith(' ROOM'))&&service.test(prefix)||
      belongsTo.test(prefix)||accessory.test(tail)||!marker&&capacity.test(tail)||
      compactSize||dimensions.test(tail)||excludedUse.test(tail)){
      blocked?.add(key);
      continue;
    }
    found.push({id,bedroom,ordinal,key});
  }
  return found;
}

// A leading ID or abbreviated name is meaningful on an isolated printed
// room label. Never reverse a number and noun across PDF lines or use a
// suite label as proof of the number of bedrooms in that suite.
function labelCodes(value:string,blocked?:Set<string>){
  const label=normalizeRoomText(value);
  const before=label.match(/^((?:[A-Z]{1,3}-?)?\d{2,5}[A-Z]?(?:-\d{1,5}[A-Z]?)?)\s+(?:- )?([A-Z. ]+)$/);
  let name=before?.[2]??label;
  if(/^(?:CH|HAB) /.test(name)&&!/\b(?:LITS?|CAMAS?|PMR|DOUBLE|DOBLE|FAMILIALE?|FAMILIAR|COMBLES|ETAGE|PARENTALE|INFANTIL|ENFANTS?)\b/.test(name))return codes(label,blocked);
  name=name.replace(/^CH\.? /,'CHAMBRE ').replace(/^HAB\.? /,'HABITACION ')
    .replace(/^(?:BED ?RM|BDRM|GUEST BED ?RM)\.? /,'BEDROOM ')
    .replace(/^BR\.? (?=.+[( -](?:UPSTAIRS|DOWNSTAIRS|REAR|FRONT|PRIMARY|QUEEN|TWIN)\b)/,'BEDROOM ')
    .replace(/^DORM\. (?=(?:PPAL\.?|DE SERVICIO|PRINCIPAL|INFANTIL|DOBLE|INDIVIDUAL|DE HUESPEDES)\b)/,'DORMITORIO ')
    .replace(/^DORMITORIO PPAL\.? /,'DORMITORIO PRINCIPAL ')
    .replace(/^GUEST RM\.? /,'GUEST ROOM ')
    .replace(/^RM\.? (?=.+ - (?:ACCESSIBLE )?(?:QUEEN|KING|TWIN|BEDS?)\b)/,'BEDROOM ')
    .replace(/^(?:STANDARD|DELUXE|SUPERIOR|FAMILY) ROOM /,'GUEST ROOM ');
  if(before){
    const base=name.matchAll(names).next().value;
    if(!base||base.index!==0||generic.test(base[0]))return codes(label,blocked);
    const rest=name.slice(base[0].length);
    if(rest&&qualifiers.exec(rest)?.[0]!==rest)return codes(label,blocked);
    name+=' '+before[1];
  }
  return codes(name,blocked);
}

// Registered accommodation units can contain several sleeping rooms.
// Only retain their codes as a prompt to consult the internal layout.
const suite=/^(?:(?:JUNIOR|FAMILY|EXECUTIVE|PRESIDENTIAL|ROYAL|DELUXE) )?SUITE(?: (?:JUNIOR|FAMILIALE?|FAMILIAR|PRESIDENTIELLE|PRESIDENCIAL|ROYALE?|PANORAMIQUE|DE LUXE|DE LUJO|DELUXE))?$/;
function suiteCode(f:PlanFeature){
  const label=normalizeRoomText(f.label);
  if(!label.includes('SUITE'))return [];
  const after=label.match(/^([A-Z ]+) (?:#|N\.?[°º]|NO\.?)? *([A-Z]{0,3}-?\d{1,5}[A-Z]?)$/);
  const before=label.match(/^([A-Z]{0,3}-?\d{1,5}[A-Z]?) (?:- )?([A-Z ]+)$/);
  const id=after&&suite.test(after[1])?after[2]:before&&suite.test(before[2])?before[1]:'';
  return id&&!/^(?:\d+[MX]|(?:M|MM|CM|FT)[23])$/.test(id)?[id]:[];
}

function accepted(f:PlanFeature){
  return f.kind==='room' && !f.axis && !f.reference && (f.confirmed||!(f.candidate||f.inferred||f.learned));
}

// Both single-sheet answers and cross-drawing inventories must honor the
// same selected page and edits. Pins and reference overlays are never tags.
export function drawingRooms(input:Input,memory:PlanMemory){
  const {analysis,page=1}=input;
  // A line or feature may be just the middle of a longer technical label
  // or measurement. Match the name as well as its number, so that another
  // type of room with that number remains valid.
  const blocked=new Set<string>();
  const text=codes(input.pages?.find(p=>p.page===page)?.text??'',blocked);
  const rooms=mergeFeatures(analysis?.features??[],memory.revisions).filter(accepted);
  const lines=analysis?.lines.flatMap(([, ,line])=>codes(line,blocked))??[];
  const printed=rooms.map(f=>({f,tags:labelCodes(f.label,blocked)}));
  const supported=new Set(printed.flatMap(r=>r.tags.map(t=>t.id)));
  const current=new Set(rooms);
  const excluded=new Set<string>();
  for(const f of analysis?.features??[]){
    if(f.kind==='room'&&!current.has(f))for(const {id} of labelCodes(f.label)){
      if(accepted(f)||!supported.has(id))excluded.add(id);
    }
  }
  const ordinals=new Set([...text,...lines,...printed.flatMap(r=>r.tags)].map(t=>t.ordinal).filter(Boolean));
  const numbers=new Map<string,boolean>();
  const verified=new Map<string,boolean>();
  const located=new Set<string>();
  let unnamed=0;
  function add(row:Code,partial=false){
    if(excluded.has(row.id)||partial&&(ordinals.has(row.id)||blocked.has(row.key)))return;
    numbers.set(row.id,row.bedroom||numbers.get(row.id)===true);
  }
  for(const row of text)add(row);
  for(const row of lines)add(row,true);
  for(const {f,tags} of printed){
    for(const row of tags){
      if(f.confirmed)verified.set(row.id,row.bedroom||verified.get(row.id)===true);
      else add(row,true);
      if(row.bedroom)located.add(row.id);
    }
    const label=normalizeRoomText(f.label);
    const named=label.matchAll(names).next().value;
    if(!tags.length&&named?.index===0&&!generic.test(label)){
      const rest=label.slice(named[0].length);
      if(!rest||qualifiers.exec(rest)?.[0]===rest)unnamed++;
    }
  }
  for(const [id,bedroom] of verified)numbers.set(id,bedroom);
  const ids=[...numbers.keys()].sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
  const bedrooms=ids.filter(id=>numbers.get(id));
  const suites=[...new Set(rooms.flatMap(suiteCode))];
  return {ids,bedrooms,rooms,suites,unnamed,unlocated:bedrooms.filter(id=>!located.has(id)).length,reviewed:verified.size>0};
}
