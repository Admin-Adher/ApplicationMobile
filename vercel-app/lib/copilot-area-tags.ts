import type { Input } from '../../lib/copilot/contracts';
import { mergeFeatures,type PlanMemory } from '../../lib/copilot/plan-intelligence';
import { normalizeRoomText } from './copilot-room-codes';

type Mark={x:number;y:number;text:string};
type Candidate={room:string;value:string;bedroom:boolean;titleGap:number;areaGap:number};
const area=/^(?:\d{1,5})(?:[.,]\d{1,3})?\s*(?:m²|m\^2|m2|ft²|ft\^2|ft2)$/i;
const code=/^(?:[A-Z]{1,3}-?)?\d{2,5}[A-Z]?(?:-\d{1,5}[A-Z]?)?$/;
const bedroom=/\b(?:CHAMBRE|BEDROOM|GUEST ?ROOM|HABITACION|DORMITORIO|RECAMARA)\b(?! (?:FROIDE|TECHNIQUE|TECNIC[AO]|FRIA)\b)/;

// Read a printed area, never a length derived from pixels. The three
// rows (name, code, area) must be centred and adjacent in PDF points.
// A separate room feature must agree on both the code and the title.
export function stackedAreas(input:Input,memory:PlanMemory,refs:Set<string>,bedroomsOnly:boolean){
  const analysis=input.analysis;
  if(!analysis||analysis.partial||analysis.lines.length<9)return [];
  const {width,height,lines,features}=analysis;
  if(!(width>0&&height>0&&Number.isFinite(width)&&Number.isFinite(height)))return [];
  const titles=new Map<string,Set<string>>();
  const anchors=new Map<string,{x:number;y:number}[]>();
  for(const f of mergeFeatures(features,memory.revisions)){
    if(f.kind!=='room'||f.reference||(!f.confirmed&&(f.inferred||f.learned||f.candidate)))continue;
    const label=normalizeRoomText(f.label);
    const split=label.lastIndexOf(' ');
    const id=label.slice(split+1);
    if(split<2||!code.test(id))continue;
    const group=titles.get(id)??new Set<string>();
    group.add(label.slice(0,split));
    titles.set(id,group);
    if(!anchors.has(id))anchors.set(id,[]);
    anchors.get(id)!.push({x:f.x*width/100,y:f.y*height/100});
  }
  if(titles.size<3)return [];
  const cols=new Map<number,Mark[]>(),areas:Mark[]=[];
  // Allow for glyph widths on larger labels. The actual tolerance is
  // set by the spacing in each column, with a cap in PDF points.
  const tolerance=3.5;
  for(const [x,y,value] of lines){
    if(!(x>=0&&x<=100&&y>=0&&y<=100)||!value.trim())continue;
    const mark={x:x*width/100,y:y*height/100,text:value.trim()};
    const key=Math.floor(mark.x/tolerance);
    if(!cols.has(key))cols.set(key,[]);
    cols.get(key)!.push(mark);
    if(area.test(mark.text)&&parseFloat(mark.text.replace(',','.'))>0)areas.push(mark);
  }
  function previous(mark:Mark){
    const c=Math.floor(mark.x/tolerance);
    const above=[c-1,c,c+1].flatMap(k=>cols.get(k)??[])
      .filter(p=>Math.abs(p.x-mark.x)<=tolerance&&p.y<mark.y-0.1&&mark.y-p.y<=24)
      .sort((a,b)=>b.y-a.y);
    // Crowded or overlapping columns must not silently win a nearest-neighbour tie.
    if(!above.length||mark.y-above[0].y<5||above[1]&&above[0].y-above[1].y<4)return;
    return above[0];
  }
  const raw=' '+normalizeRoomText(input.pages?.find(p=>p.page===(input.page??1))?.text??'')+' ';
  const candidates:Candidate[]=[];
  for(const tag of areas){
    const id=previous(tag);
    if(!id)continue;
    const room=normalizeRoomText(id.text);
    const labels=titles.get(room);
    if(!labels||labels.size!==1)continue;
    const title=previous(id);
    const maxShift=Math.min(tolerance,(tag.y-id.y)*0.18);
    if(!title||Math.max(Math.abs(id.x-tag.x),Math.abs(title.x-id.x),Math.abs(title.x-tag.x))>maxShift)continue;
    const name=normalizeRoomText(title.text);
    const [label]=labels;
    if(!/[A-Z]{2}/.test(name)||!(' '+label).endsWith(' '+name))continue;
    // The feature may be centred in the polygon rather than on the text.
    // For a distant anchor require the full three-part inscription in the
    // raw text as well. A matching code in an unrelated view is insufficient.
    const near=anchors.get(room)?.some(p=>Math.hypot(p.x-id.x,p.y-id.y)<4*(tag.y-id.y));
    if(!near&&!raw.includes(' '+normalizeRoomText(tag.text)+' '+label+' '+room+' '))continue;
    candidates.push({room,value:tag.text,bedroom:bedroom.test(label),
      titleGap:id.y-title.y,areaGap:tag.y-id.y});
  }
  // Estimate the local line spacing from repetitions on this sheet. A
  // second view of a single room is not an independent training example.
  return candidates.filter(item=>{
    if((refs.size&&!refs.has(item.room))||(bedroomsOnly&&!item.bedroom))return false;
    const corroboration=new Set<string>();
    for(const c of candidates){
      if(Math.abs(c.titleGap-item.titleGap)<=1.5&&Math.abs(c.areaGap-item.areaGap)<=1.5)corroboration.add(c.room);
      if(corroboration.size>=3)return true;
    }
    return false;
  }).map(({room,value})=>({room,value}));
}
