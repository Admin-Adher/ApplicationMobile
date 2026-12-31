import { loungeArmchairs } from './volume-lounge-armchairs';
import { clearRegions } from './volume-clear-regions';
import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { WallTrace } from './volume-walls';

type Anchor=Point & {length:number;angle:number;thickness:number};
// A closed console behind the sofa provides a local scale and orientation.
// Fit using the principal axis of its clear area, independent of page axes.
// This seed still needs independent evidence for all four pieces.
function narrowStrips(sheet:SheetPixels,footprints:Point[][]){
  const {pixels,width:w,height:h}=sheet,n=pixels.length;
  const seen=new Uint8Array(n).fill(2),queue=new Int32Array(n);
  const hits:Anchor[]=[];
  let budget=n*3;
  for(const polygon of footprints){
    const xs=polygon.map(p=>p.x*w/100),ys=polygon.map(p=>p.y*h/100);
    const l=Math.max(1,Math.floor(Math.min(...xs))),r=Math.min(w-1,Math.ceil(Math.max(...xs)));
    const t=Math.max(1,Math.floor(Math.min(...ys))),b=Math.min(h-1,Math.ceil(Math.max(...ys)));
    if((budget-=(r-l)*(b-t))<0)return [];
    for(let y=t;y<b;y++)for(let k=y*w+l;k<y*w+r;k++){
      const c=pixels[k];
      seen[k]=Number((c&255)+(c>>>8&255)+(c>>>16&255)<=226*3);
    }
  }
  for(const {x,y,xx,xy,yy,area:size} of clearRegions(seen,w,queue,120,4500)){
    const spread=Math.hypot(xx-yy,2*xy);
    const length=Math.sqrt(6*(xx+yy+spread)),thickness=Math.sqrt(6*(xx+yy-spread));
    if(length<52||length>180||thickness<length*.055||thickness>length*.155||length*thickness>size*1.04)continue;
    hits.push({x,y,length,angle:.5*Math.atan2(2*xy,xx-yy),thickness});
    if(hits.length>96)return [];
  }
  return hits;
}

// Do not accept furniture bridging a floor opening, a sliding door or a
// previously accepted group. Use local coordinates to clip each segment.
function intersects(a:Point,b:Point,l:number,t:number,r:number,d:number){
  let start=0,end=1;
  function intersectsAxis(x:number,z:number,lo:number,hi:number){
    if(x===z)return x>=lo&&x<=hi;
    const u=(lo-x)/(z-x),v=(hi-x)/(z-x);
    start=Math.max(start,Math.min(u,v));
    end=Math.min(end,Math.max(u,v));
    return start<=end;
  }
  return intersectsAxis(a.x,b.x,l,r)&&intersectsAxis(a.y,b.y,t,d);
}

export function cornerLounge(sheet:SheetPixels,footprints:Point[][],onSlab:(p:Point)=>boolean,sliders:WallTrace[]){
  const armchairs:Point[][]=[],sofas:Point[][]=[],lowTables:Point[][]=[],consoles:Point[][]=[];
  const {pixels,width:w,height:h}=sheet;
  const valid=(p:Point)=>p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  if(!Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<64||Math.max(w,h)>2400||
    w*h>4_000_000||w*h!==pixels.length||!footprints.length||footprints.length>128||
    footprints.reduce((n,r)=>n+r.length,0)>4096||footprints.some(r=>r.length<3||!r.every(valid))||
    sliders.length>80||sliders.some(l=>!valid(l.a)||!valid(l.b)))return {sofas,lowTables,consoles,...(armchairs.length?{armchairs}:{})};
  for(const {x,y,length:L,angle,thickness} of narrowStrips(sheet,footprints)){
    if(sofas.length>=32)break;
    const c=L*Math.cos(angle),s=L*Math.sin(angle);
    const possible:{main:Point[];side:Point[];table:Point[];consoleTop:Point[]}[]=[];
    for(const dir of [-1,1])for(const face of [-1,1]){
      const point=(u:number,v:number)=>({x:(x+dir*u*c-face*v*s)*100/w,y:(y+dir*u*s+face*v*c)*100/h});
      const ink=(u:number,v:number)=>{
        const i=Math.floor(x+dir*u*c-face*v*s),j=Math.floor(y+dir*u*s+face*v*c);
        if(i<0||j<0||i>=w||j>=h)return false;
        const z=pixels[j*w+i];
        return (z&255)+(z>>>8&255)+(z>>>16&255)<226*3;
      };
      const line=(vertical:boolean,offset:number,start:number,end:number)=>{
        const n=Math.ceil((end-start)*L);
        let hit=0,weight=0;
        for(let i=0;i<n;i++){
          const a=start+(i+.5)*(end-start)/n;
          if(vertical?ink(offset,a):ink(a,offset)){hit++;weight++;}
          else for(const d of [-.8/L,.8/L])if(vertical?ink(offset+d,a):ink(a,offset+d)){hit++;break;}
        }
        return (hit*.8+weight*.2)/n;
      };
      const peak=(vertical:boolean,a:number,b:number,start:number,end:number,min=.86)=>{
        let selected:number|undefined;
        for(let t=a;t<b;t+=.45/L){
          const score=line(vertical,t,start,end);
          if(score>min){min=score;selected=t;}
        }
        return selected;
      };
      // The return should have the same seat depth as the main run.
      // Measure both back edges and the parallel seams independently.
      const back=peak(false,thickness/(2*L)+.052,.16,-.42,.20);
      if(!back)continue;
      const front=peak(false,.255,.43,-.23,.20);
      if(!front||front<back+.14||front>back+.33)continue;
      const inner=peak(true,-.415,-.18,.34,.50);
      if(!inner)continue;
      const expected=inner-(front-back);
      const rear=peak(true,expected-.035,expected+.035,back+.02,.49,.84);
      if(!rear||rear<-.62||rear>-.43)continue;
      const second=peak(true,rear+.038,rear+.11,front-.035,.5,.82);
      const seam=peak(false,back+.026,back+.105,-.18,.20,.8);

      if(!seam||!second)continue;
      let last:number|undefined;
      for(let end=.195;end<.59;end+=.55/L){
        if(line(true,end,back-.006,front+.006)>.88&&line(false,front,end-.09,end)>.86&&line(false,back,end-.09,end)>.86)last=end;
      }
      const end=last===undefined?undefined:peak(true,last-.03,last+.002,back,front,.85);
      let bottom:number|undefined;
      for(let foot=.45;foot<1.24;foot+=.55/L){
        if(line(false,foot,rear+.01,inner-.01)>.82&&line(true,second,foot-.12,foot)>.74&&line(true,rear,back+.02,foot)>.83&&line(true,inner,front+.02,foot)>.84)bottom=foot;
      }
      const foot=bottom===undefined?undefined:peak(false,bottom-.03,bottom+.002,rear,inner,.8);
      if(!end||!foot||foot-front<.14)continue;
      // A broken back, a single outline or a hatched area is not an
      // upholstered return. The adjoining square beyond its seam stays free.
      if(line(false,back,rear,end)<.84||line(false,front,inner,end)<.82||
        line(false,seam,inner+.03,end-.03)<.76||line(true,second,front,foot)<.76)continue;
      const partition=peak(true,inner+.13,end-.13,seam,front,.84);
      if(partition===undefined)continue;
      // Measure a separate closed low table in front of the cushions.
      const tableL=peak(true,-.23,-.01,.57,.63);
      const tableR=peak(true,.195,.49,.57,.63);
      if(!tableL||!tableR)continue;
      const near=peak(false,front+.065,.655,tableL+.02,tableR-.02);
      const far=peak(false,.63,.95,tableL+.02,tableR-.02);
      if(!near||!far||far-near<.13||far-near>.38||tableL-inner<.07)continue;
      if(tableR-tableL<.33||tableR-tableL>.64||tableR-tableL<1.2*(far-near)||
        line(true,tableL,near,far)<.82||line(true,tableR,near,far)<.82)continue;
      const clear=(l:number,t:number,r:number,b:number)=>{
        let count=0;
        for(let i=1;i<17;i++)for(let j=1;j<17;j++)if(ink(l+i*(r-l)/17,t+j*(b-t)/17))count++;
        return count<62;
      };
      if(!clear(tableL,near,tableR,far)||!clear(inner,seam,end,front)||!clear(second,front,inner,foot))continue;
      // Re-read all four edges of the console on the original drawing.
      // Its first edge is the one adjacent to the long back of the sofa.
      const half=thickness/(2*L);
      const close=peak(false,half-.55/L,half+1.6/L,-.49,.49,.82);
      const away=peak(false,-half-1.6/L,-half+.55/L,-.49,.49,.82);
      const left=peak(true,-.5-1.6/L,-.5+.55/L,-half,half,.8);
      const right=peak(true,.5-.55/L,.5+1.6/L,-half,half,.8);
      if(!close||!away||!left||!right||close>=back||back-close>.105)continue;
      const consoleTop=[point(left,close),point(right,close),point(right,away),point(left,away)];
      // The first edge of each quad is its measured back.
      // Stop the second module at the front of the first, without overlap.
      const main=[point(rear,back),point(end,back),point(end,front),point(rear,front)];
      const side=[main[3],point(rear,foot),point(inner,foot),point(inner,front)];
      const table=[point(tableL,near),point(tableR,near),point(tableR,far),point(tableL,far)];
      if(![...main,...side,...table,...consoleTop].every(p=>valid(p)&&onSlab(p)))continue;
      const local=(p:Point)=>{
        const dx=p.x*w/100-x,dy=p.y*h/100-y;
        return {x:dir*(c*dx+s*dy)/(L*L),y:face*(c*dy-s*dx)/(L*L)};
      };
      const blocked=(p:Point,q:Point)=>{
        const a=local(p),b=local(q);
        return intersects(a,b,rear,back,end,front)||intersects(a,b,rear,front,inner,foot)||
          intersects(a,b,tableL,near,tableR,far)||intersects(a,b,left,away,right,close);
      };
      if([...footprints,...sofas,...lowTables,...consoles,...armchairs].some(r=>r.some((p,i)=>blocked(p,r[(i+1)%r.length])))||
        sliders.some(s=>blocked(s.a,s.b)))continue;
      possible.push({main,side,table,consoleTop});
    }
    if(possible.length===1){
      const {main,side,table,consoleTop}=possible[0];
      sofas.push(main,side);
      lowTables.push(table);
      consoles.push(consoleTop);
      const allowed=(q:Point[])=>{
        if(!q.every(p=>valid(p)&&onSlab(p)))return false;
        const [a,b,,d]=q;
        const project=(p:Point)=>{
          const dx=(p.x-a.x)*w,dy=(p.y-a.y)*h;
          const along=(end:Point)=>{
            const u=(end.x-a.x)*w,v=(end.y-a.y)*h;
            return (dx*u+dy*v)/(u*u+v*v);
          };
          return {x:along(b),y:along(d)};
        };
        const blocked=(p:Point,r:Point)=>intersects(project(p),project(r),0,0,1,1);
        return !sliders.some(s=>blocked(s.a,s.b))&&
          ![...footprints,...sofas,...lowTables,...consoles,...armchairs].some(r=>r.some((p,i)=>blocked(p,r[(i+1)%r.length])));
      };
      armchairs.push(...loungeArmchairs(sheet,table,allowed));
    }
  }
  return {sofas,lowTables,consoles,...(armchairs.length?{armchairs}:{})};
}
