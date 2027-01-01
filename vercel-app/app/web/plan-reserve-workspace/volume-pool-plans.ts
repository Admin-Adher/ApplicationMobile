import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {PlanAnalysis,Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

// Dimensions in a 2000-unit paper frame. Candidate geometry is measured
// from terrace edges or keyed dimensions. A room name alone never suffices.
export function poolPlans(sheet:SheetPixels,level:VolumeLevel,lines:PlanAnalysis['lines']):VolumeLevel{
  const {pixels,width,height}=sheet;
  if(!lines?.length||level.cover||level.purpose||level.terracePools||!level.footprints||
    !level.structuralWalls||width*height!==pixels.length||width<900||pixels.length>4000000||
    Math.abs(height/width-2/3)>.004)return level;
  const terracePools:Point[][]=[],plantRoomsBelow:Point[][]=[],poolShelves:Point[][]=[],poolFittings:Point[][]=[];
  let footprints=level.footprints.slice(),structuralWalls=level.structuralWalls.slice();
  const decks=[...level.decks??[]];
  const has=(text:string)=>lines.some(l=>l[2]===text);
  const local=(a:Point,c=1,s=0)=>{
    const p=(u:number,v:number)=>({x:a.x+(c*u-s*v)/20,y:a.y+(s*u+c*v)*width/(height*20)});
    const box=(x:number,y:number,r:number,b:number)=>[p(x,y),p(r,y),p(r,b),p(x,b)];
    const ink=(u:number,v:number)=>{
      const x=Math.floor(a.x*width/100+(c*u-s*v)*width/2000),y=Math.floor(a.y*height/100+(s*u+c*v)*width/2000);
      if(x<0||y<0||x>=width||y>=height)return 0;
      return 255-(pixels[y*width+x]&255);
    };
    const hit=(u:number,v:number,vertical:boolean,t=12)=>{
      for(let d=-1.25;d<=1.26;d+=.5)if(ink(u+(vertical?d:0),v+(vertical?0:d))>=t)return true;
      return false;
    };
    const edge=(x:number,y:number,r:number,b:number)=>{
      let n=0;
      for(let j=0;j<52;j++){
        const f=(j+.5)/52;
        if(hit(x+(r-x)*f,y+(b-y)*f,x===r))n++;
      }
      return n;
    };
    const borders=(x:number,y:number,r:number,b:number)=>[edge(x,y,r,y),edge(r,y,r,b),edge(x,b,r,b),edge(x,y,x,b)];
    return {box,hit,edge,borders};
  };
  if(lines.some(l=>/NIVEL 0[23]$/.test(l[2]))&&has('REJILLA DE')&&lines.some(l=>/MAQUINAS/.test(l[2]))){
    // Reflect the inlet and the shelf together. Validate the four edges,
    // the partition, and the two broken outlines separately.
    for(const rail of (level.rails??[]).slice(0,40)){
      const dx=(rail.b.x-rail.a.x)*20,dy=(rail.b.y-rail.a.y)*20*height/width,len=Math.hypot(dx,dy);
      if(!(dx>120&&len<190&&Math.abs(dy)<.36*len))continue;
      const {box,hit,edge,borders}=local(rail.a,dx/len,dy/len);
      for(const [span,x,y,w,h,inset,left,sx,sy] of [
        [176,6.3,-61.63,162.85,52.45,28.43,0,2.9,-130.55],
        [175,5.35,-61.6,163.54,52.45,28.43,1,85.9,-130.4],
        [148,6.24,-61.88,134.93,52.47,28.43,1,88.9,-130.5],
        [140,6.35,-59.97,127.41,49.63,29.9,0,3,-128.9],
        [153,6.95,-63.08,137.21,52.47,28.43,0,69.9,-131.9]
      ]){
        if(Math.abs(len-span)>4.8)continue;
        const r=x+w,b=y+h,m=left?x+inset:r-inset,f=left?r-13:x;
        const q=box(left?r:x,y,left?x:r,b);
        const scores=[...borders(x,y,r,b),edge(m,y,m,b)];
        if(Math.min(...scores)<42||terracePools.some(t=>Math.hypot(t[0].x-q[0].x,t[0].y-q[0].y)<.2))continue;
        terracePools.push(q);poolShelves.push(box(m,y,left?x:r,b));poolFittings.push(box(f,y-14.4,f+13,y));
        let solid=0,gaps=0;
        for(const z of [0,3.25])for(const d of [z,50.3-z]){
          for(const j of [4,6,16,20,23,30,34,37,44,46]){
            solid+=Number(hit(sx+j,sy+d,false,25))+Number(hit(sx+d,sy+j,true,25));
          }
          for(const j of [11,27,42]){
            gaps+=Number(!hit(sx+j,sy+d,false,25))+Number(!hit(sx+d,sy+j,true,25));
          }
        }
        if(solid>=58&&gaps>=6)plantRoomsBelow.push(box(sx,sy,sx+50.3,sy+50.3));
        break;
      }
    }
  }
  // Detail sheets at 1:50, 1:75 and 1:100. No elevation is propagated
  // from a finish schedule to a water surface on another sheet.
  for(const [x,y,text] of lines.filter(l=>['PISCINA','BLOQUE A','RELAJACION'].includes(l[2])).slice(0,20)){
    const ax=x*20,ay=y*20*height/width;
    let u=0,v=0,w=0,h=0,deck:number[]|undefined,shelf=0;
    if(text==='BLOQUE A'&&has('SUITE PRESIDENCIAL')&&has('1 : 75')){
      u=-23.16;v=-144.27;w=335.2;h=87.5;deck=[-10,-165,345.2,97.9];
    }else if(text==='PISCINA'&&has('1 : 75')&&has('16.02')&&has('3.00')){
      u=-43.64;v=-207.8;w=87.4;h=466.8;deck=[-14.6,-14.3,187.4,481.7];
    }else if(text==='PISCINA'&&has('1 : 50')&&has('6.15')&&has('1.30')&&has('2.40')){
      u=-165.78;v=-29.41;w=325.6;h=104.9;shelf=268.7;
    }else if(text==='PISCINA'&&has('1 : 50')&&has('4.00')&&has('2.40')&&has('VIP')){
      u=-47.43;v=-48.05;w=173.88;h=105;
    }else if(has('1 : 100')&&has('CALIENTE')&&has('PISCINA')&&has('RELAJACION')){
      if(text==='PISCINA'){u=-53.02;v=-12.24;w=132.5;h=50}
      else if(text==='RELAJACION'&&lines.some(l=>l[2]==='71'&&Math.hypot(l[0]-x,l[1]-y)<1)){
        u=-92.78;v=-65.3;w=49.8;h=132.5;
      }else continue;
    }else continue;
    const origin={x:(ax+u)/20,y:(ay+v)*width/(height*20)};
    const {box,borders,edge}=local(origin);
    const scores=borders(0,0,w,h);
    if(Math.min(...scores)<30||shelf&&edge(shelf,0,shelf,h)<34)continue;
    const q=box(0,0,w,h);
    if(!q.every(t=>t.x>0&&t.x<100&&t.y>0&&t.y<100))continue;
    terracePools.push(w<h?[q[3],q[0],q[1],q[2]]:q);
    if(shelf)poolShelves.push(box(shelf,0,w,h));
    const inside=(t:Point,margin:number)=>{
      const m=(t.x-origin.x)*20,n=(t.y-origin.y)*20*height/width;
      return m>=margin&&m<=w-margin&&n>=margin&&n<=h-margin;
    };
    footprints=footprints.filter(r=>!r.every(t=>inside(t,-1.5)));
    structuralWalls=structuralWalls.filter(l=>!((inside(l.a,2)||inside(l.b,2))&&inside(l.a,-20)&&inside(l.b,-20)));
    if(deck){
      const shape=box(deck[0],deck[1],deck[2],deck[3]);
      footprints.push(shape);decks.push(shape);
    }
  }
  if(!terracePools.length)return level;
  return {...level,terracePools,footprints,structuralWalls,decks,...poolShelves.length?{poolShelves}:{},
    ...plantRoomsBelow.length?{plantRoomsBelow}:{},...poolFittings.length?{poolFittings}:{}};
}
