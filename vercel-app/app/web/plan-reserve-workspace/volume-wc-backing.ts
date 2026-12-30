import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const mid=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});

// Two pans can share a service shaft. A single centreline through the shaft
// leaves each cistern detached from its own face. Keep that centreline and
// require separate, continuous ink behind BOTH pans, between existing walls.
export function wcBacking(sheet:SheetPixels,level:VolumeLevel,gate:(span:WallTrace)=>boolean){
  const {pixels,width:w,height:h}=sheet,scale=Math.max(w,h)/2000;
  const walls=level.structuralWalls??[],doors=level.doors??[],pans=level.toilets??[];
  if(!(scale>=.75&&scale<=1.2&&w>0&&h>0&&w*h===pixels.length)||
     pans.length<2||pans.length>100||walls.length>510||doors.length<2||doors.length>64)return;
  const protectedLines=[doors,level.passages,level.halls,level.sideAccess,level.suiteAccess,
    level.slidingAccess,level.openings,level.sliders,level.thresholds,level.jambs,
    level.posts,level.rails].flatMap(a=>a??[]);
  if(protectedLines.length>512)return;
  const px=(p:Point)=>({x:p.x*w/100/scale,y:p.y*h/100/scale});
  const units=pans.filter(q=>q.length===4).map(q=>{
    const [a,b,c,d]=q.map(px);
    return {center:mid(a,c),rear:mid(a,b),depth:distance(a,d),width:distance(a,b)};
  }).filter(p=>p.depth>=10&&p.depth<=16&&p.width>=6&&p.width<=10);
  const mates=units.map(p=>units.filter(q=>{
    const span=distance(p.center,q.center);
    return span>=22&&span<=34&&distance(p.rear,q.rear)<span-.47*(p.depth+q.depth);
  }));
  const changes=new Map<WallTrace,WallTrace>(),add:WallTrace[]=[];
  for(const [i,left] of units.entries()){
    if(mates[i].length!==1)continue;
    const right=mates[i][0],j=units.indexOf(right);
    if(j<=i||mates[j].length!==1)continue;
    const c=mid(left.center,right.center);
    // Orient the local frame on the long spine, independently of symbol
    // quantisation and the sheet's rotation. An ambiguous spine vetoes it.
    const spines=walls.flatMap(line=>{
      const a=px(line.a),b=px(line.b),len=distance(a,b);
      if(len<40)return [];
      const u=(b.y-a.y)/len,v=(a.x-b.x)/len;
      const x=(p:Point)=>(p.x-c.x)*u+(p.y-c.y)*v;
      const y=(p:Point)=>(p.y-c.y)*u-(p.x-c.x)*v;
      if(Math.abs(x(a))>3||y(a)>-20||y(b)<20||Math.abs(y(left.center))>1.3)return [];
      return [{line,u,v,x,y}];
    });
    if(spines.length!==1)continue;
    const {line:spine,u,v,x,y}=spines[0];
    const X=(p:Point)=>x(px(p)),Y=(p:Point)=>y(px(p));
    const at=(t:number,d:number)=>({x:(c.x+t*u-d*v)*scale*100/w,y:(c.y+t*v+d*u)*scale*100/h});
    const dark=(t:number,d:number,limit=145)=>{
      const a=Math.floor((c.x+t*u-d*v)*scale),b=Math.floor((c.y+t*v+d*u)*scale);
      if(a<0||b<0||a>=w||b>=h)return false;
      const k=pixels[b*w+a];
      return (k&255)+(k>>>8&255)+(k>>>16&255)<3*limit;
    };
    const cross=walls.filter(l=>Math.abs(Y(l.a)-Y(l.b))<1&&Math.abs(X(l.a)-X(l.b))>=15);
    // The common return has a distinct door at each end. Do not construct
    // a shaft in an undivided washroom or between unverified symbols.
    const bridges=cross.filter(({a,b})=>Math.abs(Y(a))>=13&&Math.abs(Y(a))<=23&&
      Math.min(X(a),X(b))<=-12&&Math.max(X(a),X(b))>=12&&[a,b].every(p=>
        doors.some(l=>[l.a,l.b].some(q=>distance(px(q),px(p))<1)&&
          Math.max(Math.abs(X(l.a)),Math.abs(X(l.b)))>Math.abs(X(p))+8)));
    if(bridges.length!==1)continue;
    const bridge=bridges[0],dir=-Math.sign(Y(bridge.a));
    const on=(l:WallTrace,t:number)=>Y(l.a)+(Y(l.b)-Y(l.a))*(t-X(l.a))/(X(l.b)-X(l.a));
    const side=(pan:typeof left)=>{
      const front=x(pan.center),sign=Math.sign(front),back=x(pan.rear);
      if(sign*back<4.5||sign*back>10||sign*(front-back)<pan.depth*.48||
         Math.abs(y(pan.center)-y(pan.rear))>1.35)return;
      const ends=cross.filter(l=>dir*Y(l.a)>=7&&dir*Y(l.a)<=14&&
        Math.max(sign*X(l.a),sign*X(l.b))>sign*front+6&&
        Math.min(sign*X(l.a),sign*X(l.b))<=sign*back+1.5);
      if(ends.length!==1)return;
      const end=ends[0];
      if(changes.has(end))return;
      // Sample the face itself, not the shaft axis. Require both margins
      // outside the cistern and a clear patch on the cubicle side.
      const start=on(bridge,back),finish=on(end,back);
      if(![-.8,0,.8].some(delta=>{
        let hits=0,strong=0;
        for(let k=1;k<=26;k++){
          const d=start+(finish-start)*k/27;
          if(dark(back+delta,d))hits++;
          if(dark(back+delta,d,100))strong++;
        }
        return hits>=25&&strong>=17;
      })||[-1,1].some(s=>[-1,0,1].every(t=>dark(front+t,s*7,180))))return;
      // Place the centreline just inside the observed face. Connect a
      // slightly short transverse return only along its own printed stroke.
      const axis=[1.5,1.25,1,.75].map(offset=>back-sign*offset).find(t=>
        [-.8,0,.8].some(offset=>dark(t,on(end,t)+offset)));
      if(axis===undefined)return;
      const t=axis,lo=on(bridge,t),hi=on(end,t);
      const line={a:at(t,lo),b:at(t,hi)};
      const close=sign*X(end.a)<sign*X(end.b)?'a':'b';
      const gap=sign*(X(end[close])-t);
      if(gap>2.75||!gate(line))return;
      if(gap>0){
        for(let k=0;k<=6;k++){
          const z=t+sign*gap*k/6;
          if(![-.8,0,.8].some(offset=>dark(z,on(end,z)+offset)))return;
        }
        if(!gate({a:line.b,b:end[close]}))return;
      }
      const near=(l:WallTrace)=>Math.min(X(l.a),X(l.b))<t+1.8&&Math.max(X(l.a),X(l.b))>t-1.8&&
        Math.min(Y(l.a),Y(l.b))<Math.max(lo,hi)+1&&Math.max(Y(l.a),Y(l.b))>Math.min(lo,hi)-1;
      if(protectedLines.some(near)||[...walls,...add].some(l=>l!==spine&&l!==bridge&&l!==end&&near(l)))return;
      let extension=gap>0?{...end,[close]:line.b}:undefined;
      // Check the outer edge of the return separately. It may keep going
      // behind the pan to close the shaft, or it may stop at the lining.
      // Do not infer this connection from the presence of the pair.
      // If the opposite return already reaches past the spine, meet its
      // endpoint, without drawing a second coincident section.
      const spineX=X(spine.a);
      const peer=cross.find(l=>l!==end&&Math.abs(on(l,spineX)-on(end,spineX))<.1&&
        Math.min(sign*X(l.a),sign*X(l.b))< -12&&Math.max(sign*X(l.a),sign*X(l.b))>=sign*spineX);
      const axisX=peer?sign*Math.max(sign*X(peer.a),sign*X(peer.b)):spineX;
      const joint=at(axisX,on(end,axisX));
      const width=sign*(X(end[close])-axisX);
      if(width>0&&width<=10&&gate({a:end[close],b:joint})){
        const from=axisX,to=t+sign*3;
        const clear=(l:WallTrace)=>Math.min(X(l.a),X(l.b))>Math.max(axisX,t)+1||
          Math.max(X(l.a),X(l.b))<Math.min(axisX,t)-1||
          Math.min(Y(l.a),Y(l.b))>hi+2.5||Math.max(Y(l.a),Y(l.b))<hi-2.5;
        if(protectedLines.every(clear)&&walls.every(l=>l===spine||l===end||l===peer||clear(l))&&
           [0,.5,1,1.5,2,2.5].some(offset=>{
             for(let k=0;k<=20;k++){
               const z=from+(to-from)*k/20;
               // At the spine itself the outer edge can turn into its
               // face. Require ink on the wall axis there as well.
               if(!dark(z,on(end,z)+dir*offset)&&
                  !(Math.abs(z-axisX)<3&&dark(z,on(end,z))))return false;
             }
             return true;
           }))extension={...end,[close]:joint};
      }
      return {line,end,extension};
    };
    const a=side(left),b=side(right);
    if(!a||!b||a.end===b.end)continue;
    if(walls.length+add.length+2>512||add.length>=64)return;
    for(const result of [a,b]){
      add.push(result.line);
      if(result.extension)changes.set(result.end,result.extension);
    }
  }
  if(add.length)return {updated:{...level,structuralWalls:[...walls.map(l=>changes.get(l)??l),...add]},add};
}
