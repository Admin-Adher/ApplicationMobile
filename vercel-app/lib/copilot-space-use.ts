import type { PlanFeature } from '../../lib/copilot/plan-intelligence';
import { normalizeRoomText } from './copilot-room-codes';
import { spaceWords } from './copilot-space-words';
import model from './copilot-space-weights.json';

const empty=()=>({bedroom:0,wet:0,living:0,technical:0,circulation:0,exterior:0,unknown:0});
type Use=keyof ReturnType<typeof empty>;
const weights:Record<string,number[]>=model.weights;

export function spaceUse(label:string):Use{
  const tokens=spaceWords(label);
  if(!tokens.some(t=>t!=='bias'&&weights[t]))return 'unknown';
  const scores=model.labels.map((_,i)=>tokens.reduce((sum,t)=>sum+(weights[t]?.[i]??0),0));
  const top=Math.max(...scores);
  const confidence=1/scores.reduce((sum,s)=>sum+Math.exp(s-top),0);
  if(confidence<0.6)return 'unknown';
  return model.labels[scores.indexOf(top)] as Use;
}

// Use a trailing code on a reviewed or printed room feature. A plausible
// function alone cannot establish an identifier or promote a bedroom.
const tag=/^(.+?)\s+(?:#|N[°º]|NO\.?|NUM(?:ERO|BER)?\.?)?\s*((?:[A-Z]{1,3}-?)?\d{1,5}[A-Z]?(?:-\d{1,5}[A-Z]?)?)$/;
const unsafe=/\bCAMARA DE (?:INSPECCION|VALVULAS|REGISTRO)\b|\b(?:M2|CM2|FT2|MM2|M3|CM3|MM3)$|\d\s*[X×.,/]\s*\d+$|\b(?:AXE|EJE|AXIS|GRID|PIN|RESERVE|ISSUE|COTA|COTE|DIMENSION|SYMBOL|DETAIL)\b/;
export function spaceInventory(reg:{rooms:PlanFeature[];ids:string[];bedrooms:string[]}){
  const ids=new Set(reg.ids),uses=empty();
  const bedrooms=new Set(reg.bedrooms);
  const classes=new Map<string,Use>();
  for(const f of reg.rooms){
    if(f.axis||f.kind!=='room'||f.reference)continue;
    const label=normalizeRoomText(f.label);
    if(unsafe.test(label))continue;
    const tagMatch=label.match(tag);
    if(!tagMatch)continue;
    const [,name,id]=tagMatch;
    const use=spaceUse(name);
    if(use==='bedroom')continue; // the label register alone admits bedroom codes
    if(bedrooms.has(id)||use==='unknown'&&ids.has(id))continue;
    const previous=classes.get(id);
    classes.set(id,previous&&previous!==use?'unknown':use);
  }
  uses.bedroom=bedrooms.size;
  for(const [id,use] of classes){
    uses[use]++;
    if(use==='exterior')ids.delete(id);
    else if(use!=='unknown')ids.add(id);
  }
  return {ids:[...ids].sort((a,b)=>a.localeCompare(b,'en',{numeric:true})),uses};
}
