import type { Input } from '../../lib/copilot/contracts';
import { mergeFeatures, type PlanFeature, type PlanMemory } from '../../lib/copilot/plan-intelligence';

export const normalizeRoomText=(s:string)=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase()
  .replace(/[‐‑–—]/g,'-').replace(/\s+/g,' ').trim();
const names=/\b(?:CHAMBRE|HABITACION|DORMITORIO|RECAMARA|(?:MASTER |PRIMARY )?BEDROOM|GUEST ?ROOM|ROOM|PIECE)(?: PRINCIPALE?| PARENTALE)?\b/g;
const generic=/^(?:ROOM|PIECE)\b/;
const service=/\b(?:IT|HVAC|MEP|ELECTRICAL|MECHANICAL|TECHNICAL|SERVER|CONTROL|BOILER|MACHINE|PUMP|EQUIPMENT|PLANT|SERVICE|UTILITY|FREEZER|COLD|STORAGE|LAUNDRY|MEETING|DINING|LIVING|CHANGING|STEAM|TREATMENT) *$/;
const excludedUse=/^[ :(-]*(?:FROIDE?S?|FRIGORIFIQUE|POSITIVE|NEGATIVE|TECHNIQUE|TECNIC[AO]|ELECTRIQUE|ELECTRIC[AO]|COLD|MECHANICAL|TECHNICAL|ELECTRICAL|FIRE PUMP|FREEZER|HVAC|CVC|MEP)\b(?! ROOM\b)/;
const dimensions=/^(?: *[.,/] *\d| *[%×²³'"]| *(?:M[²³23]?|CM[²2]?|MM[²2]?|FT[²2]?|SQ|SF|METRES?|METERS?|METROS?|PI[²2]?|X)\b)/;
// An ordinal followed by a bedding type is local to the suite. Prefer
// the actual tag printed after it, including any alphanumeric subcode.
const tag=/^ *:? *(?:(\d{1,2}) *\([A-Z /-]{1,18}\) +)?(?:#|N[°º]|NO\.?|NUMERO|NUMBER|NUM\.?)? *:? *((?:[A-Z]{1,3}-?)?\d{1,5}[A-Z]?(?:-\d{1,5}[A-Z]?)?)\b/;
type Code={id:string;bedroom:boolean;ordinal?:string};
function codes(value:string){
  const text=normalizeRoomText(value),found:Code[]=[];
  for(const name of text.matchAll(names)){
    const index=name.index!,end=index+name[0].length;
    const bedroom=!generic.test(name[0]);
    if(!bedroom && service.test(text.slice(Math.max(0,index-32),index)))continue;
    const match=tag.exec(text.slice(end,end+100));
    if(!match)continue;
    const [,ordinal,id]=match,tail=text.slice(end+match[0].length,end+match[0].length+50);
    if(/^(?:\d+M|(?:M|MM|CM|FT)[23])$/.test(id)||dimensions.test(tail)||excludedUse.test(tail))continue;
    found.push({id,bedroom,ordinal});
  }
  return found;
}

function accepted(f:PlanFeature){
  return f.kind==='room' && !f.reference && (f.confirmed||!(f.candidate||f.inferred||f.learned));
}

// Both single-sheet answers and cross-drawing inventories must honor the
// same selected page and edits. Pins and reference overlays are never tags.
export function drawingRooms(input:Input,memory:PlanMemory){
  const {analysis,page=1}=input;
  const text=codes(input.pages?.find(p=>p.page===page)?.text??'');
  const rooms=mergeFeatures(analysis?.features??[],memory.revisions).filter(accepted);
  const current=new Set(rooms);
  const excluded=new Set<string>();
  for(const f of analysis?.features??[]){
    if(f.kind==='room'&&!current.has(f))for(const {id} of codes(f.label))excluded.add(id);
  }
  const lines=analysis?.lines.flatMap(([, ,line])=>codes(line))??[];
  const printed=rooms.map(f=>({f,tags:codes(f.label)}));
  const ordinals=new Set([...text,...printed.flatMap(r=>r.tags)].map(t=>t.ordinal).filter(Boolean));
  const numbers=new Map<string,boolean>();
  const verified=new Map<string,boolean>();
  const located=new Set<string>();
  let unnamed=0;
  function add(row:Code,partial=false){
    if(excluded.has(row.id)||partial&&ordinals.has(row.id))return;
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
    if(!tags.length&&!generic.test(label)&&label.match(names)?.[0]===label)unnamed++;
  }
  for(const [id,bedroom] of verified)numbers.set(id,bedroom);
  const ids=[...numbers.keys()].sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
  const bedrooms=ids.filter(id=>numbers.get(id));
  return {ids,bedrooms,rooms,unnamed,unlocated:bedrooms.filter(id=>!located.has(id)).length,reviewed:verified.size>0};
}
