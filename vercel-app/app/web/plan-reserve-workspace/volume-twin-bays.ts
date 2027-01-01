import {roomDetails} from './volume-room-details';
import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Details=VolumeLevel&{bedroomInsets?:Point[][];bathInsets?:Point[][];bedsideLights?:Point[][];deskLights?:Point[][];fittedBacks?:{body:Point[];panel:Point[]}[]};
const sub=(a:Point,b:Point)=>({x:a.x-b.x,y:a.y-b.y});
const dot=(a:Point,b:Point)=>a.x*b.x+a.y*b.y;
const norm=(a:Point)=>Math.hypot(a.x,a.y);
const avg=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});

// Establish a frame from two equally oriented single beds. Positive x
// points towards the desk. Positive y goes away from the glazed end.
// The same observations apply after reflection, scaling or rotation.
export function twinBays(sheet:SheetPixels,level:Details,sanitary=true):VolumeLevel{
  const {pixels,width:w,height:h}=sheet;
  if(level.purpose||!level.beds?.length||level.beds.length>80||!level.structuralWalls?.length||
    !level.consoles?.length||!level.footprints?.length||w*h!==pixels.length||level.structuralWalls.length>900)return level;
  const px=(p:Point)=>({x:p.x*w/100,y:p.y*h/100});
  const singles=level.beds.filter(q=>q.length===4).map(q=>{
    const [a,b,c,d]=q.map(px),p=avg(a,b),v=sub(avg(c,d),p);
    return {p,v,width:norm(sub(a,b)),length:norm(v)};
  }).filter(b=>b.length>=30&&b.length<135&&b.width>.56*b.length&&b.width<.79*b.length);
  let result=level;
  for(const first of singles)for(const second of singles){
    const u=(first.length+second.length)/88;
    const axis={x:first.v.x/first.length,y:first.v.y/first.length};
    const offset=sub(second.p,first.p),step=norm(offset);
    if(step<38*u||step>49*u||Math.abs(dot(offset,axis))>4*u||dot(axis,second.v)<.997*second.length)continue;
    const sign=offset.y*axis.x>offset.x*axis.y?1:-1;
    const down={x:-axis.y*sign,y:axis.x*sign};
    const local=(p:Point)=>{
      const v=sub(px(p),first.p);
      return {x:dot(v,axis)/u,y:dot(v,down)/u};
    };
    const world=(x:number,y:number)=>({x:first.p.x+(axis.x*x+down.x*y)*u,y:first.p.y+(axis.y*x+down.y*y)*u});
    const p=(x:number,y:number)=>{const a=world(x,y);return {x:a.x*100/w,y:a.y*100/h};};
    const box=(x:number,y:number,r:number,b:number)=>[p(x,y),p(x,b),p(r,b),p(r,y)];
    const centre=(q:Point[])=>local(avg(q[0],q[2]));
    const lines=(result.structuralWalls??[]).map(t=>({t,a:local(t.a),b:local(t.b)}));
    const desk=result.consoles?.find(q=>{
      if(q.length!==4)return false;
      const a=centre(q);
      return a.x>64&&a.x<92&&a.y>5&&a.y<49&&Math.abs(local(q[0]).y-local(q[1]).y)>52;
    });
    if(!desk)continue;
    const face=local(desk[0]).x;
    const upright=lines.filter(({a,b})=>Math.abs(a.x-b.x)<6&&Math.abs(a.y-b.y)>42&&Math.min(a.y,b.y)<5&&Math.max(a.y,b.y)>8);
    const rear=upright.find(({a,b})=>Math.abs(avg(a,b).x)<9);
    const end=upright.find(({a,b})=>Math.abs(avg(a,b).x-face)<5);
    if(!rear||!end)continue;
    const start=avg(rear.a,rear.b).x,stop=avg(end.a,end.b).x;
    const crosses=(t:{a:Point;b:Point})=>{
      const a=local(t.a),b=local(t.b);
      return Math.min(a.x,b.x)<stop-6&&Math.max(a.x,b.x)>6&&Math.min(a.y,b.y)<-21&&Math.max(a.y,b.y)>-47;
    };
    if([result.sliders,result.doors,result.openings,result.passages].some(arr=>arr?.some(crosses)))continue;
    const raw=(x:number,y:number)=>{
      const a=world(x,y);
      if(a.x<0||a.x>=w||a.y<0||a.y>=h)return 0xffffffff;
      return pixels[Math.floor(a.x)+Math.floor(a.y)*w];
    };
    const ink=(x:number,y:number)=>{
      const c=raw(x,y),r=c&255,g=c>>>8&255,b=c>>>16&255;
      return r-Math.min(g,b)>32?0:1-Math.max(r,g,b)/255;
    };
    // A wide, continuous strip with clear space on the room side and
    // an already detected transverse trace. Ignore revision clouds.
    let top=0,best=0;
    for(let y=-44;y<=-25;y+=.5){
      let score=0,clear=0;
      for(let j=0;j<36;j++){
        const x=4+(stop-8)*j/35;
        const band=ink(x,y-2)+ink(x,y)+ink(x,y+2);
        score+=Math.min(1,band/1.45);
        if(ink(x,y+8)<.45)clear++;
      }
      score+=clear*.07;
      if(clear>=20&&score>best){best=score;top=y;}
    }
    const candidates=lines.filter(({a,b})=>Math.abs(a.x-b.x)>36&&Math.min(a.x,b.x)<stop-8&&
      Math.max(a.x,b.x)>12&&Math.abs(a.y-top)<16&&Math.abs(b.y-top)<16&&Math.abs(avg(a,b).y-top)<9&&Math.abs(a.y-b.y)<19);
    if(best<22||!candidates.length)continue;
    const lamp=(x:number,y:number,rx:number,ry:number)=>{
      let best=0,point:Point|undefined;
      for(let j=y-ry;j<=y+ry;j+=.5)for(let i=x-rx;i<=x+rx;i+=.5){
        let core=0,ring=0,light=0;
        for(let k=0;k<16;k++){
          const a=Math.cos(k*Math.PI/8),b=Math.sin(k*Math.PI/8);
          core+=ink(i+a,j+b);
          ring+=Math.max(ink(i+2.7*a,j+2.7*b),ink(i+3.45*a,j+3.45*b));
          light+=1-ink(i+4.4*a,j+4.4*b);
        }
        const score=core+ring+light;
        if(light>9&&core>4&&ring>6&&score>best){point={x:i,y:j};best=score;}
      }
      return point;
    };
    const pitch=step/u;
    const tableLight=lamp(face-5,-3,3,14);
    const stands=[-21,pitch/2,pitch+21].map(y=>lamp(5,y,3,4));
    if(!tableLight||!stands[1]||stands.filter(Boolean).length<2)continue;
    const back=lines.find(({a,b})=>Math.abs(a.y-b.y)<4&&Math.min(a.x,b.x)<9&&Math.max(a.x,b.x)>46&&
      a.y>pitch+22&&a.y<pitch+52);
    // Keep an existing glazed span or an already equipped suite intact.
    if(result.bedsideLights?.some(q=>{const a=centre(q);return a.x>-5&&a.x<stop&&a.y>-24&&a.y<pitch+28;}))continue;
    const split=candidates.some(({a,b})=>Math.abs(a.y-b.y)>9);
    if(split){
      let marked=0;
      for(let y=-42;y<-21;y+=2)for(let x=0;x<stop;x+=2){
        const c=raw(x,y);
        if((c&255)-(c>>>8&255)>54)marked++;
      }
      if(marked<18)continue;
      // Use the exposed rail on the opposite side of the revision label.
      let localBest=0;
      for(let y=-40;y<=-28;y+=.5){
        let s=0;
        for(let x=stop-29;x<stop-3;x++)for(let k=-3;k<=3;k++)s+=ink(x,y+k);
        if(s>localBest){localBest=s;top=y;}
      }
      if(localBest<65)continue;
    }
    const widthPct=(g:number)=>g*u*100/w;
    const wall=(x:number,y:number,r:number,b:number,g=2.2)=>({a:p(x,y),b:p(r,b),widthPct:widthPct(g)});
    const walls:NonNullable<VolumeLevel['structuralWalls']>=[];
    for(const entry of lines){
      const {t,a,b}=entry;
      if(candidates.includes(entry)){
        const [l,r]=a.x<=b.x?[a,b]:[b,a];
        if(Math.abs(l.y-r.y)<5&&r.x>stop+3)walls.push({...t,a:p(stop,l.y),b:p(r.x,r.y)});
        if(Math.abs(l.y-r.y)<5&&l.x<start-3)walls.push({...t,a:p(l.x,l.y),b:p(start,r.y)});
        continue;
      }
      if(entry===rear||entry===end){
        const target=entry===rear?start:stop;
        const low=Math.min(a.y,b.y),high=Math.max(a.y,b.y);
        if(low>top-3&&low<top+16){
          walls.push({...t,a:p(target,top),b:p(target,high)});continue;
        }
      }
      walls.push(t);
    }
    const sliders:NonNullable<VolumeLevel['sliders']>=[...result.sliders??[],{...wall(start,top,stop,top,4),panels:4}];
    const endY=Math.max(...desk.map(q=>local(q).y));
    const deskTop=Math.max(top+5,Math.min(...desk.map(q=>local(q).y),tableLight.y-11));
    // When the revision cloud splits the track, the light and hatch
    // endpoints were sampled at pixel centres. Include the outer edges
    // only with corroborating transverse strokes at both ends.
    const capped=(y:number)=>[3,5,7,9,11].filter(dx=>
      [-.5,0,.5].some(dy=>ink(stop-dx,y+dy)>.13)).length>=4;
    const inset=split&&capped(deskTop)&&capped(endY) ? .32 : 0;
    const consoles=result.consoles!.map(q=>q===desk?box(stop-1.6,endY+inset,stop-12.5,deskTop-inset):q);
    const deskLights=[...result.deskLights??[],box(stop-11.2,tableLight.y-4.5,stop-2.2,tableLight.y+4.5)];
    const lights=[...result.bedsideLights??[]],nightstands=[...result.nightstands??[]];
    const fittedBacks=result.fittedBacks?.slice();
    for(const light of stands){
      if(!light)continue;
      const i=nightstands.findIndex(q=>{
        const a=centre(q);
        return a.x>=-2&&a.x<=12&&Math.abs(light.y-a.y)<9;
      });
      if(i<0)continue;
      const old=nightstands[i],edge=local(old[0]).x;
      const j=fittedBacks?.findIndex(b=>b.body===old||b.body.every((q,i)=>q.x===old[i].x&&q.y===old[i].y))??-1;
      const near=Math.max(start+1.6,edge);
      const depth=Math.max(7,Math.min(10,light.x+5-near));
      const body=box(near,light.y-4.9,near+depth,light.y+4.9);
      if(fittedBacks&&j>=0)fittedBacks[j]={body,panel:box(start+1,light.y-4.9,near,light.y+4.9)};
      nightstands[i]=body;
      lights.push(box(near+.2,light.y-depth*.48,near+depth-.2,light.y+depth*.48));
    }
    const bedroomInsets=[...result.bedroomInsets??[]];
    const bottom=back?avg(back.a,back.b).y:pitch+26;
    bedroomInsets.push(box(start+1,top+.5,stop-1,bottom-1));
    const armchairs=[...result.armchairs??[]];
    const seat=(x:number,y:number,r:number)=>{
      let hits=0;
      for(let j=0;j<20;j++){
        const a=j*Math.PI/10;
        if([.65,.85,1,1.15].some(f=>{
          const val=ink(x+r*f*Math.cos(a),y+r*f*Math.sin(a));
          return val>.09&&val<.65;
        }))hits++;
      }
      if(hits>=10&&!armchairs.some(q=>norm(sub(centre(q),{x,y}))<12))armchairs.push(box(x-r,y-r,x+r,y+r));
    };
    seat(stop-19.5,tableLight.y,6);
    if(back&&bottom-pitch>36&&stands[2])seat(17,pitch+28,7);
    // Identify partitions from their own strokes. Do not copy sanitary
    // fixtures from an adjacent twin room with a different wall layout.
    const doors=[...result.doors??[]],fittings=[...result.fittings??[]];
    const bathInsets=[...result.bathInsets??[]],serviceVoids=[...result.serviceVoids??[]];
    const strength=(x:number,y:number,r:number,b:number,radius=1)=>{
      let sum=0;
      const len=Math.hypot(r-x,b-y);
      for(let j=0;j<20;j++){
        const a=x+(r-x)*(j+.5)/20,d=y+(b-y)*(j+.5)/20;
        let m=0;
        for(let i=-radius;i<=radius;i+=.5)m=Math.max(m,ink(a+i*(b-y)/len,d-i*(r-x)/len));
        sum+=m;
      }
      return sum/20;
    };
    const occupied=(x:number,y:number,r:number,b:number)=>{
      const within=(a:Point)=>a.x>x&&a.x<r&&a.y>y&&a.y<b;
      return fittings.some(f=>within(centre(f.ring)))||
        [result.stairs,result.wardrobes,result.serviceVoids,result.baths,result.toilets].some(arr=>arr?.some(q=>within(centre(q))))||
        [result.passages,result.doors,result.openings].some(arr=>arr?.some(t=>within(local(avg(t.a,t.b)))));
    };
    // When the access sits between the wet block and the last
    // wardrobe, require a leaf and a quarter arc on the printed page.
    const bank=result.wardrobes?.filter(q=>{
      const c=centre(q);
      return c.x>stop-16&&c.x<stop&&c.y>pitch+25&&c.y<pitch+90;
    });
    if(back&&bank?.length===3){
      const jamb=Math.max(back.a.x,back.b.x)-3;
      const right=Math.min(...bank.flat().map(q=>local(q).x));
      const foot=Math.max(...bank.flat().map(q=>local(q).y));
      let best=0,hinge=0,base=0,radius=0;
      for(let x=jamb;x<=jamb+5;x++)for(let y=foot+2;y<=foot+7;y++){
        if(strength(x,y-17,x,y-2,1)<.48)continue;
        for(let r=17;r<=24;r++){
          if(right-x-r<0||right-x-r>7)continue;
          let arc=0;
          for(let j=1;j<=16;j++){
            const a=j*Math.PI/34;
            const score=Math.max(...[r-1,r,r+1].map(d=>ink(x+d*Math.cos(a),y-d*Math.sin(a))));
            if(score>.17)arc++;
          }
          if(arc>best&&strength(x+2,y,x+r-2,y,.5)<.44&&strength(x+r,y,stop-2,y,1.5)>.68){
            best=arc;hinge=x;base=y;radius=r;
          }
        }
      }
      const xOfJamb=lines.map(({a,b})=>({x:avg(a,b).x,lo:Math.min(a.y,b.y),hi:Math.max(a.y,b.y),dx:Math.abs(a.x-b.x)})).find(q=>q.dx<1.6&&Math.abs(q.x-hinge)<5&&q.lo<base&&q.hi>base)?.x??hinge;
      if(best>=13&&![result.doors,result.passages,result.openings].some(arr=>arr?.some(t=>
        norm(sub(local(avg(t.a,t.b)),{x:hinge+radius/2,y:base}))<12))){
        doors.push(wall(xOfJamb,base,hinge+radius,base,2));
        const head=Math.min(...bank.flat().map(q=>local(q).y));
        if(strength(right,head-2,stop,head-2,2)>.65&&!lines.some(({a,b})=>Math.abs(a.y-head)<5&&Math.abs(b.y-head)<5&&Math.max(a.x,b.x)>stop-5))
          walls.push(wall(right,head-2,stop,head-2,2.4));
        const returnIndex=walls.findIndex(t=>{
          const a=local(t.a),b=local(t.b);
          return Math.abs(a.y-base)<6&&Math.abs(b.y-base)<6&&Math.min(a.x,b.x)>right-5&&Math.max(a.x,b.x)>stop-3;
        });
        if(returnIndex>=0)walls.splice(returnIndex,1);
        walls.push(wall(hinge+radius,base,stop,base,3.3));
      }
    }
    // Two basins beside a built-in tub, with a pair of opposed access
    // arcs on the other side. The two leaves enclose a service chase.
    const topLine=back&&avg(back.a,back.b).y;
    if(sanitary&&topLine&&topLine>pitch+38&&topLine<pitch+52){
      const cross=lines.find(({a,b})=>Math.abs(a.y-b.y)<2&&Math.min(a.x,b.x)<0&&
        Math.max(a.x,b.x)>20&&Math.max(a.x,b.x)<30&&a.y>topLine+36&&a.y<topLine+45);
      const vanity=result.insetCounters?.find(q=>{
        const a=centre(q);
        return a.x>stop-15&&a.x<stop-3&&a.y>topLine+38&&a.y<topLine+53&&Math.abs(local(q[0]).y-local(q[1]).y)>60;
      });
      const sinks=result.basins?.filter(q=>{
        const a=centre(q);return a.x>stop-15&&a.x<stop&&a.y>topLine&&a.y<topLine+84;
      });
      if(cross&&vanity&&sinks?.length===2){
        const x=Math.max(cross.a.x,cross.b.x)-2,y=avg(cross.a,cross.b).y;
        const lower=lines.find(({a,b})=>Math.abs(a.y-b.y)<2&&Math.min(a.x,b.x)<0&&Math.max(a.x,b.x)>38&&a.y>y+40&&a.y<y+52);
        if(lower){
          const foot=avg(lower.a,lower.b).y;
          const mid=(y+topLine+foot)/3;
          const shelf=y+8;
          const tubLeft=x+5,tubRight=tubLeft+18;
          if(!occupied(-3,topLine+2,tubRight+1,foot-2)&&
             strength(x,y-14,x,y+21,2)>.65&&strength(-2,shelf,x,shelf,2)>.66&&
             strength(tubLeft,mid-10,tubLeft,mid+11,2)>.16&&strength(tubRight,mid-10,tubRight,mid+11,2)>.16&&
             strength(x-1,y-32,x-1,y-19,.5)<.5&&strength(x-1,foot-17,x-1,foot-4,.5)<.5){
            const entry=topLine+5;
            walls.push(wall(x,topLine,x,entry,3),wall(x,entry+15,x,foot-17,3),wall(x,foot-2,x,foot,3),
              wall(start,shelf,x,shelf,2.2));
            doors.push(wall(x,entry,x,entry+15,2),wall(x,foot-2,x,foot-17,2));
            serviceVoids.push(box(start+1,y+1,x-1,shelf-1));
            const wc=(x+start)/2;
            fittings.push({kind:'wcBowl',room:'',ring:[p(wc-4,shelf+1),p(wc+4,shelf+1),p(wc+4,shelf+13),p(wc-4,shelf+13)]},
              {kind:'shower',room:'',ring:box(x-1.5,y-14,x-12,y-4),showerFloor:box(start+1,entry,x-1,y-1)},
              {kind:'bathTub',room:'',ring:box(tubLeft,mid-20,tubRight,mid+20)});
            bathInsets.push(box(start+1,entry,stop-2,foot-1));
          }
        }
      }
    }
    // A compact washroom has the WC on the short base wall and a
    // separate shower across the full width. Use the existing door jambs.
    const short=lines.find(({a,b})=>Math.abs(a.y-b.y)<4&&Math.min(a.x,b.x)<3&&Math.max(a.x,b.x)>38&&
      Math.max(a.x,b.x)<49&&a.y>pitch+82&&a.y<pitch+104);
    if(sanitary&&short&&!back){
      const tip=Math.max(short.a.x,short.b.x),foot=avg(short.a,short.b).y;
      const jamb=lines.find(({a,b})=>Math.abs(a.x-b.x)<2&&Math.abs(a.x-tip)<5&&Math.abs(avg(a,b).y-foot)<4&&Math.abs(a.y-b.y)<18);
      const edge=lines.find(({a,b})=>Math.abs(a.y-b.y)<2&&Math.max(a.x,b.x)>stop&&Math.min(a.x,b.x)>55&&a.y>pitch+24&&a.y<pitch+40);
      if(jamb&&edge){
        const x=avg(jamb.a,jamb.b).x,y=avg(edge.a,edge.b).y,split=y+27,door=x-10;
        if(!occupied(0,y+1,x-1,foot-2)&&strength(start,y,x,y,2)>.69&&strength(x,y,x,split,2)>.55&&
           strength(0,split,door-15,split,2)>.65&&strength(x,split+5,x,foot-14)<.62&&strength(door-14,split,door-1,split)<.62){
          walls.push(wall(start,y,x,y,5),wall(x,y,x,split+4,3),wall(x,foot-10,x,foot,3),
            wall(start,split,door-15,split),wall(door,split,x,split));
          doors.push(wall(door,split,door-15,split));
          const wc=x-13;
          fittings.push({kind:'wcBowl',room:'',ring:[p(wc+4,foot-1.5),p(wc-4,foot-1.5),p(wc-4,foot-14),p(wc+4,foot-14)]},
            {kind:'shower',room:'',ring:[p(4,split-1),p(14,split-1),p(14,split-12),p(4,split-12)],showerFloor:box(start+1,y+2,x-1,split-1)},
            {kind:'vanitySingle',room:'',ring:box(start+1,split+2,start+14,foot-2)});
          bathInsets.push(box(start+1,y+2,x-1,foot-2));
          bedroomInsets[bedroomInsets.length-1]=box(start+1,top+.5,stop-1,y-1);
        }
      }
    }
    result={...result,doors,sliders,structuralWalls:walls,nightstands,consoles,armchairs,bedroomInsets,deskLights,
      bedsideLights:lights,...(fittedBacks?{fittedBacks}:{}),...(fittings.length!==(result.fittings?.length??0)?{fittings,bathInsets,serviceVoids}:{})};
  }
  return roomDetails(sheet,returnBay(sheet,result,sanitary));
}

// A single wide bed may face a console continuing a three-part fitted
// bank. Establish distances in bed lengths and follow the room axes.
function returnBay(sheet:SheetPixels,level:Details,sanitary:boolean):Details{
  if(!level.wardrobes?.length||!level.doors?.length||!level.passages?.length||
    !level.nightstands?.length||!level.beds||!level.structuralWalls||!level.consoles)return level;
  const {pixels,width:w,height:h}=sheet;
  const px=(a:Point)=>({x:a.x*w/100,y:a.y*h/100});
  for(const q of level.beds){
    if(q.length!==4)continue;
    const [a,b,c,d]=q.map(px),o=avg(a,b),v=sub(avg(c,d),o),l=norm(v);
    if(l<30||l>135||norm(sub(a,b))<l*.88||norm(sub(a,b))>l*1.12)continue;
    const u=l/43,axis={x:v.x/l,y:v.y/l},side={x:-axis.y,y:axis.x};
    const local=(p:Point)=>{const r=sub(px(p),o);return {x:dot(r,axis)/u,y:dot(r,side)/u}};
    const mid=(q:Point[])=>local(avg(q[0],q[2]));
    const hit=(x:number,y:number,dx:number,dy:number)=>(q:Point[])=>q.length===4&&Math.abs(mid(q).x-x)<dx&&Math.abs(mid(q).y-y)<dy;
    const desk=level.consoles.find(hit(83,-5,7,10));
    const group=level.wardrobes.filter(hit(82,-85,8,38)).sort((a,b)=>mid(a).y-mid(b).y);
    const near=level.nightstands.find(hit(5,-30,6,9)),far=level.nightstands.find(hit(5,34,6,10));
    if(!desk||!near||!far||group.length!==3||!group.every((q,i)=>hit(82,-111+26*i,8,6)(q)))continue;
    const p=(x:number,y:number)=>({x:(o.x+u*(axis.x*x+side.x*y))*100/w,y:(o.y+u*(axis.y*x+side.y*y))*100/h});
    const box=(x:number,y:number,r:number,s:number)=>[p(x,y),p(x,s),p(r,s),p(r,y)];
    const ink=(x:number,y:number)=>{
      const t=px(p(x,y)),i=Math.floor(t.x),j=Math.floor(t.y);
      if(i<0||j<0||i>=w||j>=h)return 0;
      const rgb=pixels[j*w+i];
      return 1-Math.max(rgb&255,rgb>>>8&255,rgb>>>16&255)/255;
    };
    const stroke=(x:number,y:number,r:number,s:number,span=1.5)=>{
      let sum=0;
      for(let i=0;i<30;i++){
        const X=x+(r-x)*i/29,Y=y+(s-y)*i/29;
        let m=0;
        for(let k=-span;k<=span;k+=.5)m=Math.max(m,ink(X+(s===y?0:k),Y+(s===y?k:0)));
        if(m>.42)sum++;
      }
      return sum;
    };
    const traces=(list:{a:Point;b:Point;widthPct?:number}[])=>list.map(t=>{
      const a=local(t.a),b=local(t.b);
      return {t,x:Math.min(a.x,b.x),r:Math.max(a.x,b.x),y:Math.min(a.y,b.y),s:Math.max(a.y,b.y)};
    });
    const walls=traces(level.structuralWalls);
    const face=walls.find(t=>t.x<2&&t.x>-16&&t.r>84&&t.r<101&&t.s-t.y<2&&Math.abs(t.y-64)<5);
    const back=walls.find(t=>t.x<0&&t.r>45&&t.r<57&&t.s-t.y<2&&Math.abs(t.y+43)<5);
    const right=walls.find(t=>t.x>85&&t.r<94&&t.r-t.x<2&&t.y< -25&&t.s>20&&t.s<34);
    const step=traces(level.passages).find(t=>t.x>48&&t.r<78&&t.r-t.x>15&&Math.abs(t.y+119)<5);
    const door=traces(level.doors).find(t=>t.x>48&&t.r<79&&t.r-t.x>16&&Math.abs(t.y+152)<6);
    if(!face||!back||!right||!step||!door||traces([...level.sliders??[],...level.openings??[],...level.doors])
      .some(t=>t.x<80&&t.r>10&&t.y<68&&t.s>53))continue;
    const bank=group.flatMap(q=>q.map(local));
    const start=Math.min(...bank.map(a=>a.y)),end=Math.max(...bank.map(a=>a.y));
    const edge=Math.min(...bank.map(a=>a.x)),stop=right.x;
    const top=back.y,base=face.y;
    if(Math.abs(end-top)>7||Math.abs(start-door.y-28)>5||Math.abs(edge-door.r)>4||
      stroke(edge,start,edge,end,2)<23||stroke(3,base,stop-3,base,3)<24||
      stroke(0,top,46,top,2)<23||stroke(stop,30,stop,54,3)<18)continue;
    const lamp=(x:number,y:number)=>{
      let best=0,point:Point|undefined;
      for(let j=y-5;j<=y+5;j+=.5)for(let i=x-3;i<=x+3;i+=.5){
        let core=0,ring=0,light=0;
        for(let k=0;k<16;k++){
          const a=Math.cos(k*Math.PI/8),b=Math.sin(k*Math.PI/8);
          core+=ink(i+a,j+b);
          ring+=Math.max(ink(i+2.7*a,j+2.7*b),ink(i+3.45*a,j+3.45*b));
          light+=1-ink(i+4.4*a,j+4.4*b);
        }
        const score=core+ring+light;
        if(light>9&&core>4&&ring>6&&score>best){point={x:i,y:j};best=score;}
      }
      return point;
    };
    const n=lamp(4,-29),f=lamp(4,31),task=lamp(stop-6,31);
    if(!n||!f||!task||Math.abs(task.y-f.y)>3||level.deskLights?.some(hit(task.x,task.y,6,6)))continue;
    const wall=(x:number,y:number,r:number,s:number,g=2.3)=>({a:p(x,y),b:p(r,s),widthPct:g*u*100/w});
    const omit=new Set([face.t,right.t]);
    if(!level.footprints?.length||[p(-10,base),p(stop+7,door.y),p(stop+7,base),p(0,top)].some(q=>q.x<=0||q.y<=0||q.x>=100||q.y>=100))continue;
    const joins=[wall(stop,start,stop,base),wall(edge,top,stop,top),wall(edge,start,stop,start)];
    const doors=[...level.doors];
    const shaft=walls.find(t=>t.x>47&&t.r<55&&t.y<door.y-49&&t.s>door.y+25);
    // A lateral door is corroborated by the leaf, both jambs and the
    // gap. Keep the existing well, sill and landing side unchanged.
    if(shaft){
      const x=shaft.x,lo=door.y-44,hi=lo+20;
      let arc=0;
      for(let j=2;j<14;j++){
        const angle=j*Math.PI/30;
        if([18,19,20,21,22].some(r=>ink(x-r*Math.cos(angle),hi-r*Math.sin(angle))>.22))arc++;
      }
      if(arc>=7&&stroke(x-18,hi,x,hi,2)>19&&stroke(x-3,lo+3,x-3,hi-3,.6)<13&&
         stroke(x,shaft.y,x,lo-1,2)>19&&stroke(x,hi+1,x,door.y,2)>19&&
         !traces([...doors,...level.openings??[]]).some(t=>t.r>x-4&&t.x<x+4&&t.y<hi&&t.s>lo)){
        omit.add(shaft.t);
        joins.push(wall(x,shaft.y,x,lo),wall(x,hi,x,shaft.s));
        doors.push(wall(x,hi,x,lo));
        for(const t of walls)if(t.y<hi+6&&t.s>lo-4&&t.x<x-10&&t.r>x-17&&t.r<x-10&&
          t.s-t.y>31&&stroke(t.x,lo-2,x,lo-2,2)>21&&stroke(t.x,hi+1,x,hi+1,2)>21&&
          stroke(t.x+2,lo+3,t.x+2,hi-4,.5)<10&&stroke(t.x-2,lo+3,t.x-2,hi-4,.5)<19){
          omit.add(t.t);
          joins.push(wall(t.x,t.y,t.x,lo-2),wall(t.x,lo-2,x,lo-2),
            wall(t.x,hi+1,x,hi+1),wall(t.x,hi+1,t.x,t.s));
        }
      }
    }
    for(const t of walls){
      if(t.x>edge&&t.r<stop+12&&t.r-t.x<12&&t.s-t.y<6&&t.y>start+8&&t.s<end-6)omit.add(t.t);
      if(t.x>edge-5&&t.r<stop+7&&t.r-t.x>9&&t.r-t.x<16&&t.s-t.y<1&&
        t.y>door.y-45&&t.y<door.y-33&&stroke(t.x,t.y-5,t.r-3,t.y-5,.6)<14&&stroke(t.x,t.y+5,t.r-3,t.y+5,.6)<14){
        let ring=0;
        for(let i=0;i<16;i++){
          const a=i*Math.PI/8;
          if([2,3,4].some(r=>ink(t.x+3+r*Math.cos(a),t.y+r*Math.sin(a))>.35))ring++;
        }
        if(ring>10)omit.add(t.t);
      }
      if(t.x>stop-5&&t.r<stop+2&&t.y>20&&t.y<36&&t.s>base){
        omit.add(t.t);joins.push(wall(t.x,base,t.x,t.s));
      }
    }
    // Distinct rear strokes with a clear band between them. Preserve
    // the actual counter position and the recess behind it.
    const gauge=back.t.widthPct;
    if(sanitary&&gauge&&gauge*w/100/u>10&&level.fittings?.some(t=>t.kind==='vanitySingle'&&hit(19,top-13,6,5)(t.ring))&&
      stroke(1,top-2,44,top-2,1)>24&&stroke(1,top-4,44,top-4,0)<12&&stroke(1,top-6,44,top-6,1)>24){
      omit.add(back.t);
      joins.push(wall(back.x,top,back.r,top,4),wall(back.x+6,top-6,back.r-3,top-6,1.3));
    }
    const left=Math.min(...[near,far].flatMap(q=>q.map(r=>local(r).x)));
    joins.push(wall(left-1,top,left-1,base));
    const pedestal=box(left,n.y-5,left+9,n.y+5),shelf=box(left,f.y-5,left+9,base-13);
    const replace=(body:Point[])=>body===near?pedestal:body===far?shelf:body;
    const fittedBacks=level.fittedBacks?.filter(t=>![near,far,desk].some(q=>t.body===q||t.body.every((p,i)=>p.x===q[i].x&&p.y===q[i].y)));
    const armchairs=[...level.armchairs??[]];
    let outline=0;
    for(let i=0;i<20;i++){
      const a=i*Math.PI/10;
      if([4,5,6].some(r=>ink(stop-17+Math.cos(a)*r,task.y+Math.sin(a)*r)>.09))outline++;
    }
    if(outline>=10&&!armchairs.some(hit(stop-17,task.y,9,10)))armchairs.push(box(stop-24,task.y-6,stop-12,task.y+6));
    const lining=walls.find(t=>t.x>edge+8&&t.x<stop+2&&Math.abs(t.y-door.y)<3&&Math.abs(t.s-start)<3);
    const wardrobes=level.wardrobes.map(q=>{
      if(!group.includes(q))return q;
      const heights=q.map(p=>local(p).y);
      return box(edge,Math.max(...heights),stop-1,Math.min(...heights));
    });
    if(lining&&stroke(lining.x,door.y+4,lining.x,start-3,3)>24&&stroke(stop+6,door.y+4,stop+6,start-3,3)>22){
      const x=lining.x-2;
      omit.add(lining.t);
      joins.push(wall(x,door.y,x,start),wall(stop,start,stop+6,start),wall(stop+6,door.y,stop+6,start));
      if(!wardrobes.some(hit(stop+1,(start+door.y)/2,8,12)))wardrobes.push(box(x+1.2,start-1.6,stop+5,door.y+3));
    }
    const slider={...wall(left-1,base,stop,base,4),panels:4,frameCut:true};
    level={...level,wardrobes,armchairs,doors,structuralWalls:[...level.structuralWalls.filter(t=>!omit.has(t)),...joins],
      passages:level.passages.filter(t=>t!==step.t),sliders:[...level.sliders??[],slider],
      nightstands:level.nightstands.map(replace),consoles:level.consoles.map(t=>t===desk?box(stop-1,base-13,stop-12,top+1):t),
      bedsideLights:[...level.bedsideLights??[],...[n,f].map(r=>box(left+.5,r.y-4,left+8.5,r.y+4))],
      deskLights:[...level.deskLights??[],box(stop-10,task.y-4,stop-2,task.y+4)],
      bedroomInsets:[...level.bedroomInsets??[],box(left,top,stop-1,base-1),box(back.r-1,door.y+1,edge,top+1)],
      ...(fittedBacks?{fittedBacks}:{})};
    return level;
  }
  return level;
}
