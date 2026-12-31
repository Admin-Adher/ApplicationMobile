import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point, PlanAnalysis } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';

type Row={start:number;end:number;y:number;pitch:number;strength:number};
type Tone=(x:number,y:number)=>number;
type Piece={kind:'beds'|'nightstands'|'consoles'|'toilets';quad:Point[]};
const mean=(n:number,test:(t:number)=>boolean)=>{
  let sum=0;
  for(let i=0;i<n;i++)if(test((i+.5)/n))sum++;
  return sum/n;
};

// Dimension sheets may contain only phantom strokes for movable furniture.
// Recover parallel sides from the actual alternating dashes and paper, not
// from the room extent or the number of people the room might accommodate.
function strokes(tone:Tone){
  const marks:Row[]=[];
  for(let y=-180;y<=180;y++){
    const runs:{lo:number;hi:number}[]=[];
    for(let x=6;x<230;){
      if(tone(x,y)>222){x++;continue;}
      const lo=x;
      while(x<230&&tone(x,y)<=222)x++;
      if(x-lo>=4&&x-lo<=16)runs.push({lo,hi:x});
    }
    for(let i=0;i+4<runs.length;i++){
      const pitch=(runs[i+4].lo-runs[i].lo)/4;
      if(pitch<8||pitch>23)continue;
      let j=i,sum=0;
      for(;j<runs.length;j++){
        const {lo,hi}=runs[j],w=hi-lo;
        if(Math.abs(lo-runs[i].lo-(j-i)*pitch)>2.25||w<pitch*.33||w>pitch*.8||
          j>i&&lo-runs[j-1].hi<2)break;
        sum+=255-tone((lo+hi)>>1,y);
      }
      if(j-i<5)continue;
      const start=runs[i].lo,end=runs[j-1].hi-1;
      if(end-start>=48&&end-start<=136){
        const at=marks.findIndex(m=>Math.abs(y-m.y)<=3&&Math.abs(start-m.start)<4);
        const row={start,end,y,pitch,strength:sum};
        if(at<0)marks.push(row);
        else if(sum>marks[at].strength)marks[at]=row;
        if(marks.length>30)return [];
      }
      i=j-1;
    }
  }
  return marks;
}

function twin(tone:Tone){
  const marks=strokes(tone);
  for(const a of marks){
    const stack=marks.filter(b=>b.y>a.y+28&&Math.abs(a.pitch-b.pitch)<1.3&&
      Math.abs(a.start-b.start)<3&&Math.abs(a.end-b.end)<a.pitch*1.35);
    const [b,c,d]=stack;
    if(stack.length!==3||b.y-a.y<40||Math.abs((b.y-a.y)-(d.y-c.y))>3)continue;
    const foot=a.start+1;
    const head=Math.max(a.end,b.end,c.end,d.end)-1;
    const length=head-foot,width=b.y-a.y,gap=c.y-b.y;
    if(length/width<1.17||length/width>1.8||gap/width<.32||gap/width>1.1)continue;
    // Confirm the two upright ends and the uninterrupted headboard backing.
    const edge=(x:number,y:number)=>Math.min(tone(x-1,y),tone(x,y),tone(x+1,y))<224;
    const both=(x:number)=>[a,c].every(p=>mean(27,t=>edge(x,p.y+t*width))>.39);
    if(!both(foot)||!both(head))continue;
    if(!Array.from({length:11},(_,i)=>head+i+1).some(x=>
      mean(56,t=>tone(x,a.y+t*(d.y-a.y))<203)>.88))continue;
    // Identify the shared nightstand by its front edge, both returns and
    // exposed paper to its left. Without a marked table do not infer beds.
    const middle=(b.y+c.y)/2;
    for(let x=head-Math.round(length*.32);x<=head-length*.13;x++){
      if(mean(19,t=>tone(x,middle+(t-.5)*gap*.46)<222)<.8||
         mean(16,t=>tone(x-3,middle+(t-.5)*gap*.46)>228)<.78)continue;
      const ends=[-1,1].map(side=>{
        for(let i=Math.round(gap*.24);i<gap*.47;i++){
          const y=middle+side*i;
          if(mean(12,t=>{
            const u=x+2+t*(head-x-4);
            return Math.min(tone(u,y-1),tone(u,y),tone(u,y+1))<225;
          })>.58)return y;
        }
      });
      if(ends[0]!==undefined&&ends[1]!==undefined)
        return {a,b,c,d,head,foot,length,x,top:ends[0],bottom:ends[1]};
    }
  }
}

function opposite(tone:Tone,head:number,length:number,y:number){
  // A low console needs two end caps, a solid backing and repeated
  // diagonal hatch marks. A single partition or dimension line is not one.
  for(let x=Math.round(head-length*2.85);x<head-length*1.85;x++){
    if(mean(18,t=>tone(x,y-20*t)<224)<.8||mean(18,t=>tone(x+3,y-20*t)>228)<.73)continue;
    let top=y,bottom=y;
    while(top>y-length*1.65&&tone(x,top-1)<229)top--;
    while(bottom<y+length&&tone(x,bottom+1)<229)bottom++;
    if(bottom-top<length*.8||bottom-top>length*1.85)continue;
    for(let back=x-Math.floor(length*.15);back>x-length*.33;back--){
      if(mean(30,t=>tone(back,top+t*(bottom-top))<167)<.92)continue;
      const edge=(y:number)=>mean(13,t=>{
        const u=back+2+(x-back-4)*t;
        return Math.min(tone(u,y-1),tone(u,y),tone(u,y+1))<226;
      });
      if(edge(top)<.65||edge(bottom)<.65)continue;
      let hatches=0;
      for(let v=top+4;v<bottom-4;v++){
        const u=Math.round((x+back)/2);
        if(tone(u,v)<235&&tone(u,v+2)>242&&[-1,1].some(sign=>
          tone(u-2,v-2*sign)<240&&tone(u+2,v+2*sign)<240))hatches++;
      }
      if(hatches>=4)return {back:back+1,x,top,bottom};
    }
  }
}

// A text leader can obscure the curved end of the pan. Still require the
// two porcelain sides, transverse tank stroke, pale interior and backing.
function labelledPan(tone:Tone,size:number){
  const width=Math.round(size*.7);
  for(let dx=-4;dx<=4;dx++)for(let y=Math.round(size*1.15);y<size*1.85;y++){
    const x=dx-Math.round(width/2),top=y-Math.round(width*1.4);
    if(mean(13,t=>tone(x+width*t,y)<147)<.84||
       mean(12,t=>tone(x+2+(width-4)*t,top+width*.62)>222)<.74)continue;
    const tank=y-Math.round(width*.33);
    if(mean(13,t=>Math.min(tone(x+width*t,tank),tone(x+width*t,tank-1))<222)<.84)continue;
    if([x,x+width].every(u=>mean(16,t=>{
      const v=top+2+t*(y-top-4);
      return Math.min(tone(u,v),tone(u-1,v),tone(u+1,v))<221;
    })>.83))return {x,y:y-1,top,width};
  }
}

export function dimensionFurniture(sheet:SheetPixels,level:VolumeLevel,lines:PlanAnalysis['lines']):Piece[]{
  const {pixels,width:w,height:h}=sheet,items:Piece[]=[];
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<96||
    Math.max(w,h)>2400||w*h>4e6||pixels.length!==w*h||lines.length>16000)return items;
  if(lines.some(p=>!Array.isArray(p)||typeof p[2]!=='string'||!Number.isFinite(p[0]+p[1])))return items;
  const labels=lines.filter(([x,y,name])=>x>0&&x<100&&y>0&&y<100&&
    /^(?:DORMITORIO|BEDROOM|CHAMBRE|INODORO|WC|TOILET)$/i.test(name.trim()));
  if(!labels.length||labels.length>24)return items;
  for(const [x,y,name] of labels){
    const cx=Math.round(x*w/100),cy=Math.round(y*h/100);
    const at=(u:number,v:number)=>({x:(cx+u+.5)*100/w,y:(cy+v+.5)*100/h});
    const box=(back:number,front:number,top:number,bottom:number)=>[
      at(back,top),at(back,bottom),at(front,bottom),at(front,top)];
    const ink=(u:number,v:number)=>{
      const i=cx+Math.round(u),j=cy+Math.round(v);
      if(i<0||j<0||i>=w||j>=h)return 255;
      const c=pixels[j*w+i];
      return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
    };
    if(/^(?:INODORO|WC|TOILET)$/i.test(name.trim())){
      const nearby=(level.basins??[]).filter(([a,,b])=>
        Math.abs((a.y+b.y)*h/200-cy)<65&&Math.abs((a.x+b.x)*w/200-cx)<120);
      if(nearby.length!==2)continue;
      const [a,b]=nearby[0],size=Math.hypot((a.x-b.x)*w/100,(a.y-b.y)*h/100);
      if(size<16||size>32)continue;
      const pan=labelledPan(ink,size);
      if(pan){
        const {x,y,top,width}=pan;
        items.push({kind:'toilets',quad:[at(x,y),at(x+width,y),at(x+width,top),at(x,top)]});
      }
      continue;
    }
    for(const sign of [-1,1]){
      const tone=(u:number,v:number)=>ink(u*sign,v);
      const pair=twin(tone);
      if(!pair)continue;
      const {head,foot,a,b,c,d,top,bottom,x,length}=pair;
      items.push({kind:'beds',quad:box(head*sign,foot*sign,a.y,b.y)},
        {kind:'beds',quad:box(head*sign,foot*sign,c.y,d.y)},
        {kind:'nightstands',quad:box(head*sign,x*sign,top,bottom)});
      const cabinet=opposite(tone,head,length,Math.round((b.y+c.y)/2));
      if(cabinet)items.push({kind:'consoles',quad:box(cabinet.back*sign,cabinet.x*sign,cabinet.top,cabinet.bottom)});
    }
  }
  return items;
}
