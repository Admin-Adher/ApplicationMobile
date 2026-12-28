import { mergeFeatures, suggestZones, type PlanFeature, type Point } from '../../lib/copilot/plan-intelligence';
import type { Sheet } from './copilot-compare';

const normalize = (s:string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase()
  .replace(/[‐‑–—]/g,'-').replace(/\s+/g,' ').trim();
const bedroom = /\b(?:CHAMBRE|HABITACION|DORMITORIO|RECAMARA|(?:MASTER |PRIMARY )?BEDROOM|GUEST ?ROOM)(?: PRINCIPALE?| PARENTALE)?\b/;
const number = /(?:#|N[°º]|NO\.?|NUMERO|NUMBER|NUM\.?)? *(?!\d+M\b)((?:[A-Z]{1,3}-?)?\d{1,5}[A-Z]?(?:-\d{1,5}[A-Z]?)?)\b(?![.,/-]\d| *[%×²]| *(?:MM|CM|M[²2]?|FT|SQ|X)\b)/;
// In a tag with an ordinal, bedding type and room code, the final code
// identifies the space. The ordinal may be repeated in every apartment.
const tags = new RegExp(bedroom.source+' *:? *(?:\\d{1,2} *\\([A-Z /-]{1,18}\\) +)?'+number.source,'g');
function codes(text:string) {
  return Array.from(normalize(text).matchAll(tags),match=>match[1]);
}
const accepted = (f:PlanFeature) => f.kind==='room' && !f.reference &&
  (f.confirmed || !(f.candidate || f.inferred || f.learned));
const point = (p:Point) => Number.isFinite(p?.x) && Number.isFinite(p?.y) &&
  p.x>=0 && p.y>=0 && p.x<=100 && p.y<=100;

// A numbered detail can label the sleeping area with a subspace code.
// Only collapse it if this sheet explicitly identifies its parent and
// contains a single such bedroom. A shared prefix alone is insufficient.
function detailAlias(ids:Set<string>, title:string) {
  const unit=/^(?:DETAIL |DETALLE )?(?:(?:BEDROOM|CHAMBRE|HABITACION|ROOM) )?#?([A-Z]{0,3}\d{1,5}[A-Z]?)$/.exec(normalize(title))?.[1];
  if(!unit)return;
  const subspaces=[...ids].filter(id=>id.startsWith(unit+'-'));
  if(subspaces.length===1){
    ids.delete(subspaces[0]);
    ids.add(unit);
  }
}

/** Evidence for one authorized sheet. Never treat a pin or file title as a room. */
export function bedroomEvidence({input,memory,source}:Sheet):{ids:string[];suggested:number} {
  const {analysis,page=1}=input;
  const text=input.pages?.find(p=>p.page===page)?.text;
  const ids=new Set(codes(text??''));
  const current=mergeFeatures(analysis?.features??[],memory.revisions);
  const printed=new Set(current.filter(accepted));
  for(const [, ,line] of analysis?.lines??[])for(const id of codes(line))ids.add(id);
  // A corrected or rejected tag can still occur in the raw text layer.
  for(const f of analysis?.features??[]){
    if(f.kind==='room'&&!printed.has(f))for(const id of codes(f.label))ids.delete(id);
  }
  const located=new Set<string>();
  let suggested=0;
  for(const f of printed){
    const labels=codes(f.label);
    for(const id of labels){ids.add(id);located.add(id);}
    const name=normalize(f.label);
    if(!labels.length && bedroom.exec(name)?.[0]===name)suggested++;
  }

  // A marker without a contour could locate either bed of a twin room.
  // Try complete multi-bed enclosures before smaller overlapping fragments.
  // Only supply bed geometry to the existing non-overlapping zone selector.
  if(analysis && Array.isArray(analysis.interiors)){
    const interiors=analysis.interiors.filter(a=>a && (a.clue==='bed'||a.clue==='beds') &&
      !a.fragment&&!a.sharedFor&&!a.outlineFor && point(a) && Array.isArray(a.polygon) &&
      a.polygon.length>=3 && a.polygon.length<=32 && a.polygon.every(point))
      .sort((a,b)=>Number(b.clue==='beds')-Number(a.clue==='beds'));
    if(interiors.length){
      const {width,height}=analysis;
      const zones=suggestZones({width,height,interiors,features:[],lines:[]},
        {version:memory.version,revisions:memory.revisions},[...printed].map(f=>({...f,pins:[]})),[],'en');
      suggested+=zones.length;
    }
  }
  // A text-only code could belong to any of the remaining contours or
  // be printed separately from its unnumbered room name.
  suggested=Math.max(0,suggested-(ids.size-located.size));
  detailAlias(ids,source.label);
  return {ids:[...ids].sort((a,b)=>a.localeCompare(b,'en',{numeric:true})),suggested};
}
