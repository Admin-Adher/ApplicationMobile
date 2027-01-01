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
    const consoles=result.consoles!.map(q=>q===desk?box(stop-1.6,endY,stop-12.5,deskTop):q);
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
  return result;
}
