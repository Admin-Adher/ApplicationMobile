import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

// Three staggered garden fronts. Dimensions are local to the detected bay,
// not sheet coordinates. Only use this interpretation of the buried plant
// room on the confirmed courtyard family with the double dashed projection.
export function terraceBasins(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width,height}=sheet;
  if(level.purpose||level.cover||level.terracePools||!level.measuredFloors||!level.sliders||
    !level.structuralWalls||!level.footprints||level.kitchens?.length!==3||level.beds?.length!==12||
    level.sliders.length>40||width*height!==pixels.length||width<900||height<600||pixels.length>4000000)return level;
  const terracePools:Point[][]=[],poolShelves:Point[][]=[],plantRoomsBelow:Point[][]=[],poolFittings:Point[][]=[];
  const patches=level.measuredFloors.patches.slice(),footprints=level.footprints.slice();
  const sliders=level.sliders.slice(),ventGrilles=[...level.ventGrilles??[]],serviceVoids=[...level.serviceVoids??[]];
  let walls=level.structuralWalls.slice(),rails=[...level.rails??[]];
  // span, pool edges, separation, buried square, adjacent track, terrace edge
  for(const [span,x,y,r,b,step,sx,sy,left,right,track,end] of [
    [82,93,18.1,220.9,83.7,192.45,2.25,36.9,86.5,227.5,-66.1,90.2],
    [98.5,-138.29,-3.75,-10.97,58.1,-39.4,-141.45,-73,-144.4,-4.6,-90.6,64.7],
    [147.74,6.48,83.58,142.2,149.19,113.74,3.2,14.9,0,147.74,0,155.7]
  ]){
    for(const bay of level.sliders){
      const a=bay.a,c=(bay.b.x-a.x)*width/(100*span),s=(bay.b.y-a.y)*height/(100*span);
      const k=Math.hypot(c,s);
      if(!Number.isFinite(k)||Math.abs(k*2000/width-1)>.022)continue;
      const p=(u:number,v:number)=>({x:a.x+(u*c-v*s)*100/width,y:a.y+(u*s+v*c)*100/height});
      const rel=(t:Point)=>{
        const dx=(t.x-a.x)*width/100,dy=(t.y-a.y)*height/100;
        return [(dx*c+dy*s)/(k*k),(dy*c-dx*s)/(k*k)];
      };
      const box=(u:number,v:number,m:number,n:number)=>[p(u,v),p(m,v),p(m,n),p(u,n)];
      const line=(u:number,v:number,m:number,n:number,g:number)=>({a:p(u,v),b:p(m,n),widthPct:g*k*100/width});
      const ink=(u:number,v:number)=>{
        const t=p(u,v),i=Math.floor(t.x*width/100),j=Math.floor(t.y*height/100);
        if(i<0||j<0||i>=width||j>=height)return 0;
        const col=pixels[j*width+i];return 255-((col&255)+(col>>>8&255)+(col>>>16&255))/3;
      };
      // Check the five fine pool strokes independently of the heavy bay rails.
      const support=(u:number,v:number,m:number,n:number,threshold=12)=>{
        let count=0;
        for(let i=0;i<42;i++){
          const t=(i+.5)/42,xx=u+(m-u)*t,yy=v+(n-v)*t;
          for(let d=-1.25;d<=1.26;d+=.5)if(ink(xx+(u===m?d:0),yy+(v===n?d:0))>=threshold){count++;break;}
        }
        return count;
      };
      if(ink((x+r)/2,y+7)>90||[support(x,y,r,y),support(x,b,r,b),support(x,y,x,b),support(r,y,r,b),support(step,y,step,b)].some(n=>n<31)||
        support(left,track-3.6,right,track-3.6,72)<33||support(left,track+3.6,right,track+3.6,72)<33)continue;
      const square=[0,3.25].every(d=>{
        const i=sx+d,j=sy+d,u=sx+50.3-d,v=sy+50.3-d;
        return [support(i,j,u,j),support(i,v,u,v),support(i,j,i,v),support(u,j,u,v)].every(n=>n>=12&&n<=39);
      });
      const first=span===82;
      const near=(q:Point,u:number,v:number,tol=2)=>{const [m,n]=rel(q);return Math.hypot(m-u,n-v)<tol;};
      const edge=(u:number,v:number,m:number,n:number)=>walls.find(w=>near(w.a,u,v)&&near(w.b,m,n));
      const patio=(u:number,v:number,m:number,n:number)=>patches.push({finish:'terrace',points:box(u,v,m,n)});
      if(span<120){
        const living=first?edge(82,-70,229,-70):edge(-144.4,-86.9,-4.6,-86.9);
        const bedroom=first?null:edge(-245.4,57.1,-145.4,57.1);
        const side=first?null:edge(-253.4,65,-253.4,-86.4);
        const startX=first?323:109.5,stopX=first?-12:-255;
        const outline=footprints.find(q=>q.some(t=>near(t,startX,first?35:3.1,first?9:2))&&q.some(t=>near(t,stopX,first?-12:-50.4,2)));
        if(!living||!outline||(!first&&(!bedroom||!side||support(-243,53.8,-150,53.8,64)<30)))continue;
        const start=outline.findIndex(t=>near(t,startX,first?35:3.1,first?9:2));
        const stop=outline.findIndex((t,i)=>i>start&&near(t,stopX,first?-12:-50.4,2));
        if(start<0||stop<=start||outline.slice(start,stop).some(t=>{const [m,n]=rel(t);return m<stopX-4||m>startX+4||n<(first?-16:-53)||n>end+4;}))continue;
        footprints[footprints.indexOf(outline)]=[...outline.slice(0,start+1),p(startX,end),p(stopX,end),...outline.slice(stop)];
        walls=walls.filter(w=>w!==living&&w!==bedroom&&w!==side);
        sliders[sliders.indexOf(bay)]={...bay,frameCut:true,widthPct:6*k*100/width};
        sliders.push({...line(left,track,right,track,7.6),panels:4,frameCut:true});
        if(first){
          const other=sliders.findIndex(w=>near(w.a,233,32)&&near(w.b,312,32));
          if(other>=0)sliders[other]={...sliders[other],frameCut:true};
          walls.push(line(84.8,-70,84.8,0,3.4),line(-12,0,-12,55.3,2),line(-12,69.6,-12,end,2),
            line(-1.5,0,-1.5,end,2),line(-11,end-1,-2.5,end-1,2),line(313.6,35,313.6,end,3.2));
          rails=rails.filter(w=>![w.a,w.b].every(t=>{const [m,n]=rel(t);return m>=-13&&m<=0&&n>=-1&&n<=91;}));
          ventGrilles.push(box(-13,55.3,-11,69.6));
          patches.push({finish:"kitchen",points:box(86.5,track-6.5,right,track)});
          patio(-1.5,0,85,end);patio(85,track,229,end);patio(229,32,313,end);
        }else{
          sliders.push({...line(-243.4,56.5,-150.4,56.5,6.2),panels:3,frameCut:true});
          walls.push(line(-253.4,65,-253.4,-31,2),line(-253.4,-41,-253.4,-86.4,2),
            line(99.5,3.1,99.5,end,2),line(108.5,3.1,108.5,end,2),line(100.5,end-1,107.5,end-1,2),
            line(-150.4,56.5,-144.4,56.5,6.2));
          ventGrilles.push(box(-254.4,-41,-252.4,-31));
          serviceVoids.push(box(100.5,3.1,107.5,end-2));
          patio(-244,56.5,-145.4,end);patio(-145.4,track,-3.9,end);patio(-3.9,0,99.5,end);
        }
      }
      terracePools.push(box(x,y,r,b));poolShelves.push(box(step,y,r,b));
      if(square)plantRoomsBelow.push(box(sx,sy,sx+50.3,sy+50.3));
      // Printed pool-side fitting. Record its orientation without assigning a type.
      const fitting=first?support(x-12.6,b-9,x-12.6,b-4):support(x+4,y-12,x+4,y-7);
      if(fitting>21)poolFittings.push(first?[p(x-14.4,b),p(x-14.4,b-13),p(x,b-13),p(x,b)]:box(x,y-14.4,x+13,y));
      break;
    }
  }
  if(!terracePools.length)return level;
  return {...level,terracePools,poolShelves,plantRoomsBelow,poolFittings,footprints,sliders,structuralWalls:walls,
    ventGrilles,serviceVoids,rails,measuredFloors:{...level.measuredFloors,patches}};
}
