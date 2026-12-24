import type {SheetPixels} from '../plan-extract-raster';
import type {Operators} from '../plan-extract-vector';
import type {Detection} from './plan-technical-network';
import type {Point} from '../plan-intelligence';
import {pipeDrawing} from './plan-technical-routes';
import {dashGroups} from './plan-service-geometry';

type Tag=Point&{text:string;h:number;u:number;v:number};
type View={width:number;height:number;transform:number[]};
type Stroke={a:Point;b:Point;pen:number};
const length=({a,b}:Stroke)=>Math.hypot(a.x-b.x,a.y-b.y);

// Flat PDF pages have no trustworthy per-service layer. Admit only runs
// corroborated by the printed sheet, and do not create ports or connections.
export function printedPipes(view:View,ops:Operators,sheet:SheetPixels,tags:Tag[]):Detection[]{
  const out:Detection[]=[];
  const extent=Math.max(view.width,view.height);
  if(!extent||!sheet.width||!sheet.height||sheet.pixels.length!==sheet.width*sheet.height||
    ops.fnArray.length>300000)return out;
  const water=tags.some(t=>/\b(?:DOMESTIC WATER PLAN|PLAN EAU SANITAIRE)\b/i.test(t.text))&&
    tags.filter(t=>/^.{1,12}["″] *[Ø⌀]? *(?:CW|HW|HWR|DCW|DHW)$/i.test(t.text)).length>=4;
  const fire=tags.some(t=>/\b(?:FIRE SPRINKLER|SPRINKLER FLOOR) PLAN\b/i.test(t.text));
  if(fire===water)return out;
  const data=pipeDrawing(view,ops);
  if(!data||data.length>=24000)return out;
  const pct=(p:Point)=>({x:p.x*100/view.width,y:p.y*100/view.height});
  const valid=(p:Point)=>p.x>0&&p.x<view.width&&p.y>0&&p.y<view.height;
  const visible=({a,b}:Stroke)=>{
    for(const t of [.2,.5,.8]){
      const x=Math.floor((a.x+(b.x-a.x)*t)*sheet.width/view.width);
      const y=Math.floor((a.y+(b.y-a.y)*t)*sheet.height/view.height);
      let ink=false;
      for(let v=Math.max(0,y-1);v<=Math.min(y+1,sheet.height-1);v++){
        for(let u=Math.max(0,x-1);u<=Math.min(x+1,sheet.width-1);u++){
          const px=sheet.pixels[v*sheet.width+u];
          if((px>>>24)>128&&(px&255)+(px>>>8&255)+(px>>>16&255)<570)ink=true;
        }
      }
      if(!ink)return false;
    }
    return true;
  };
  const emit=(p:Point,q:Point,label:string)=>{
    const a=pct(p),b=pct(q);
    if(out.length<350)out.push({kind:'network',label,x:(a.x+b.x)/2,y:(a.y+b.y)/2,polygon:[a,b]});
  };
  const rows=data.filter(s=>valid(s.a)&&valid(s.b)&&s.pen>=extent*.00028&&length(s)>s.pen*2);
  if(water){
    // Use exact drawing order within each pen. A repeated pattern can
    // support a domestic pipe, but cannot establish its temperature.
    const groups=new Map<number,Stroke[]>();
    for(const s of rows){
      const k=Math.round(s.pen*100);
      if(!groups.has(k))groups.set(k,[]);
      groups.get(k)!.push(s);
    }
    const scale=100/extent;
    const local=(p:Point)=>({x:p.x*scale,y:p.y*scale});
    for(const group of groups.values()){
      const candidates=dashGroups(group.map(s=>{
        const w=length(s);
        return {a:local(s.a),b:local(s.b),w:w*scale,dir:{x:(s.b.x-s.a.x)/w,y:(s.b.y-s.a.y)/w}};
      }));
      if(candidates.size<3)continue;
      for(const [i,end] of candidates)if(group.slice(i,end).every(visible))
        emit(group[i].a,group[end-1].b,'Eau sanitaire');
    }
    return out;
  }

  // Fabrication plans place the pipe size and cut length on opposite
  // sides of the very same stroke. Require multiple pairs and a common
  // pen, including a fractional size. Dimensions or a red line alone
  // never qualify. Do not infer the units of any unqualified number.
  const sizes=tags.filter(t=>/^(?:[1-9][¼½¾]?|[¼½¾])$/.test(t.text));
  const lengths=tags.filter(t=>/^\d{1,2}-(?:[0-9]|1[01])$/.test(t.text));
  if(sizes.length<5||lengths.length<5||sizes.length*lengths.length>300000||sizes.length*rows.length>1500000)return out;
  const candidates=new Map<Stroke,Tag>();
  for(const p of sizes){
    const labels=lengths.filter(t=>{
      const dx=t.x-p.x,dy=t.y-p.y;
      return p.u*t.u+p.v*t.v>.995&&Math.abs(dx*p.u+dy*p.v)<p.h*.65&&
        Math.abs(dx*p.v-dy*p.u)>p.h&&Math.abs(dx*p.v-dy*p.u)<3.5*p.h;
    });
    if(labels.length!==1)continue;
    const q=labels[0],x=(p.x+q.x)/2,y=(p.y+q.y)/2;
    const hits=rows.filter(s=>{
      const dx=s.b.x-s.a.x,dy=s.b.y-s.a.y,w=length(s);
      if(w<p.h*2||s.pen<p.h*.08||s.pen>p.h*.42||Math.abs(dx*p.v-dy*p.u)>.01*w)return false;
      const t=((x-s.a.x)*dx+(y-s.a.y)*dy)/(w*w);
      return t>.12&&t<.88&&Math.abs((x-s.a.x)*dy-(y-s.a.y)*dx)<w*p.h*.3;
    });
    if(hits.length===1)candidates.set(hits[0],p);
  }
  const gauges=new Map<number,Stroke[]>();
  for(const [s] of candidates){
    const k=Math.round(s.pen*100);
    if(!gauges.has(k))gauges.set(k,[]);
    gauges.get(k)!.push(s);
  }
  for(const group of gauges.values())if(group.length>=5&&group.some(s=>/[¼½¾]/.test(candidates.get(s)!.text)))
    for(const s of group)if(visible(s))emit(s.a,s.b,'Réseau incendie');
  return out;
}
