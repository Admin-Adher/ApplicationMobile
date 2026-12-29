import { suggestZones, type Point } from '../../lib/copilot/plan-intelligence';
import type { Sheet } from './copilot-compare';
import { drawingRooms, normalizeRoomText } from './copilot-room-codes';

const point = (p:Point) => Number.isFinite(p?.x) && Number.isFinite(p?.y) &&
  p.x>=0 && p.y>=0 && p.x<=100 && p.y<=100;

// A numbered detail can label the sleeping area with a subspace code.
// Only collapse it if this sheet explicitly identifies its parent and
// contains a single such bedroom. A shared prefix alone is insufficient.
function detailAlias(ids:Set<string>, title:string) {
  const unit=/^(?:DETAIL |DETALLE )?(?:(?:BEDROOM|CHAMBRE|HABITACION|ROOM) )?#?([A-Z]{0,3}\d{1,5}[A-Z]?)$/.exec(normalizeRoomText(title))?.[1];
  if(!unit)return;
  const subspaces=[...ids].filter(id=>id.startsWith(unit+'-'));
  if(subspaces.length===1){
    ids.delete(subspaces[0]);
    ids.add(unit);
  }
}

export function bedroomSuggestions({input:{analysis},memory}:Pick<Sheet,'input'|'memory'>,register:ReturnType<typeof drawingRooms>) {
  let suggested=register.unnamed;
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
      // A room corrected into equipment no longer appears in the room
      // register. Its old footprint still rules out a bed suggestion.
      const recategorized=new Set(memory.revisions.filter(r=>r.action==='correct'&&r.feature.kind!=='room')
        .map(r=>r.feature.id));
      const occupied=[...register.rooms,...analysis.features.filter(f=>f.kind==='room'&&recategorized.has(f.id))];
      const zones=suggestZones({width,height,interiors,features:[],lines:[]},
        {version:memory.version,revisions:memory.revisions},occupied.map(f=>({...f,pins:[]})),[],'en');
      suggested+=zones.length;
    }
  }
  // A text-only code could belong to any of the remaining contours or
  // be printed separately from its unnumbered room name.
  return Math.max(0,suggested-register.unlocated);
}

/** Evidence for one authorized sheet. Never treat a pin or file title as a room. */
export function bedroomEvidence(sheet:Sheet):{ids:string[];suggested:number;suites?:string[]} {
  const register=drawingRooms(sheet.input,sheet.memory);
  const ids=new Set(register.bedrooms);
  detailAlias(ids,sheet.source.label);
  return {ids:[...ids].sort((a,b)=>a.localeCompare(b,'en',{numeric:true})),suggested:bedroomSuggestions(sheet,register),
    ...(register.suites.length?{suites:register.suites}:{})};
}
