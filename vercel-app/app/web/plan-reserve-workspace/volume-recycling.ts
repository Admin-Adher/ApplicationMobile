import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis, Point } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Station={recycling:Point[][];walls:WallTrace[]};
type Ink=(x:number,y:number)=>boolean;
const ratio=(n:number,test:(t:number)=>boolean)=>{
  let hits=0;
  for(let i=0;i<n;i++)if(test((i+.5)/n))hits++;
  return hits/n;
};

// All six symbols need the same dark tab, pale throat, two uprights
// and bottom rim. Neither a cabinet grid nor its text alone is a bin.
function apertures(ink:Ink,cx:number,cy:number){
  for(let y=cy-62;y<=cy-21;y++){
    const tabs:number[]=[];
    for(let i=cx-132;i<=cx+132;){
      if(!ink(i,y)){i++;continue;}
      const start=i;
      while(i<=cx+132&&ink(i,y))i++;
      if(i-start>=5&&i-start<=11)tabs.push((start+i-1)/2);
    }
    for(let j=0;j+5<tabs.length;j++){
      const six=tabs.slice(j,j+6),pitch=(six[4]-six[0]+six[5]-six[1])/4;
      const middle=(six[2]+six[3])/2;
      if(pitch<40||pitch>80||Math.abs(cx-middle)>pitch*.22||
        six.some((x,i)=>Math.abs(x-middle-pitch*(Math.floor(i/2)-1+(i%2?.2:-.2)))>2))continue;
      if(!six.every(x=>{
        const dt=pitch*.16,edge=(u:number,v:number)=>ink(u,v)||ink(u-1,v)||ink(u+1,v);
        return ratio(12,t=>ink(x+(t-.5)*pitch*.09,y+1))>.84&&
          ratio(12,t=>!ink(x+(t-.5)*pitch*.22,y-pitch*.08))>.9&&
          [-1,1].every(s=>ratio(14,t=>edge(x+s*dt,y+pitch*(.07-.19*t)))>.84)&&
          ratio(16,t=>[.105,.12,.135].some(d=>ink(x+(t-.5)*dt*2,y+pitch*d)))>.88;
      }))continue;
      const across=(v:number)=>ratio(92,t=>ink(middle+(t-.5)*pitch*2.9,v))>.96;
      let back=y-Math.round(.27*pitch),front=y+Math.round(.25*pitch);
      while(back>=y-.43*pitch&&!across(back))back--;
      while(front<=y+.43*pitch&&!across(front))front++;
      if(back<y-.43*pitch||front>y+.43*pitch)continue;
      // The four double side boards define the actual module limits.
      const bounds:number[]=[];
      for(let k=0;k<4;k++){
        const expected=Math.round(middle+(k-1.5)*pitch);
        const upright=(x:number)=>ratio(25,t=>ink(x,back+1+t*(front-back-2)))>.89;
        for(let x=expected-2;x<=expected+1;x++){
          if(!upright(x))continue;
          for(let gap=4;gap<=8;gap++)if(upright(x+gap)&&
            ratio(22,t=>!ink(x+gap/2,back+1+t*(front-back-2)))>.8){
            bounds.push(x+gap/2);
            break;
          }
          if(bounds.length>k)break;
        }
        if(bounds.length!==k+1)break;
      }
      if(bounds.length===4&&bounds.slice(1).every((x,k)=>Math.abs(x-bounds[k]-pitch)<3))
        return {six,pitch,back,front,bounds,y};
    }
  }
}

export function recyclingStations(sheet:SheetPixels,level:VolumeLevel,lines:PlanAnalysis['lines']):Station|undefined{
  const {pixels,width:w,height:h}=sheet,walls=level.structuralWalls??[];
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<160||Math.max(w,h)>2400||
     w*h>4e6||pixels.length!==w*h||!walls.length||walls.length>512||lines.length>16000||
     lines.some(p=>!Array.isArray(p)||typeof p[2]!=='string'||!Number.isFinite(p[0]+p[1])))return;
  const labels=lines.filter(([,,text])=>/^(?:[ÁA]REA DE )?RECICLAJE$/i.test(text.trim()));
  if(labels.length!==1)return;
  const [x,y,text]=labels[0];
  const cx=Math.round(x*w/100),cy=Math.round(y*h/100);
  if(cx<132||cx>=w-132||cy<85||cy>=h-10)return;
  if(!/^([ÁA]REA DE )/i.test(text.trim())&&!lines.some(([u,v,label])=>
    /^[ÁA]REA DE$/i.test(label.trim())&&Math.abs(u*w/100-cx)<6&&cy-v*h/100>4&&cy-v*h/100<18))return;
  const ink=(x:number,y:number)=>{
    const p=pixels[Math.round(y)*w+Math.round(x)],r=p&255,g=p>>>8&255,b=p>>>16&255;
    return r+g+b<405&&Math.max(r,g,b)-Math.min(r,g,b)<48;
  };
  const row=apertures(ink,cx,cy);
  if(!row)return;
  const {six,bounds,back,front,pitch}=row,left=bounds[0],right=bounds[3];
  const project=({a,b}:WallTrace)=>({
    l:Math.min(a.x,b.x)*w/100,r:Math.max(a.x,b.x)*w/100,
    t:Math.min(a.y,b.y)*h/100,b:Math.max(a.y,b.y)*h/100,
  });
  const spans=walls.map(project);
  const full=(l:number,r:number)=>l<=left+2&&l>=left-12&&r>=right-2&&r<=right+10;
  // Preserve the long backing wall and all lateral/exterior continuations.
  // Never delete a crossing wall just because it falls within the row.
  const rear=spans.filter(({l,r,t,b})=>full(l,r)&&b-t<1&&back-b>4&&back-b<13&&
    ratio(40,u=>ink(left+u*(right-left),Math.floor(t)))>.9);
  if(rear.length!==1)return;
  const keep:WallTrace[]=[];
  for(const [i,s] of spans.entries()){
    const {l,r,t,b}=s;
    const frame=b-t<1&&full(l,r)&&(Math.abs(t-front)<3||t>back+1&&t<back+pitch*.13);
    const divider=r-l<1&&bounds.slice(1,3).some(x=>Math.abs(x-l)<4.75)&&
      t>=rear[0].t-.1&&t<=back+4&&b>=row.y&&b<=front+2;
    const lip=b-t<1&&Math.abs(t-row.y-pitch*.12)<2&&six.some(x=>
      l>=x-pitch*.29&&l<=x-pitch*.1&&r>=x+pitch*.1&&r<=x+pitch*.24);
    if(frame||divider||lip)continue;
    if(l<right-1&&r>left+1&&b>back+1&&t<front-1)return;
    keep.push(walls[i]);
  }
  const point=(u:number,v:number)=>({x:(u+.5)*100/w,y:(v+.5)*100/h});
  const recycling=bounds.slice(1).map((u,i)=>[
    point(bounds[i],back),point(u,back),point(u,front),point(bounds[i],front)]);
  return {recycling,walls:keep};
}
