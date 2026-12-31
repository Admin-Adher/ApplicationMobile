import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {VolumeLevel} from './volume-geometry';

// These are only proposals. wetAccess still requires three distinct wet
// rooms, matching fittings, a clear slab and exactly one obstructing wall.
export function liveWetAccess(sheet:SheetPixels,level:VolumeLevel):number[][]{
  const {pixels,width:w,height:h}=sheet;
  if(level.purpose==='ceiling'||!level.structuralWalls?.length||!level.footprints?.length||
    level.rooms.length>400||!(w>=480&&h>=480&&w*h===pixels.length)||
    !(Math.abs(w*level.height/(h*level.width)-1)<.01))return [];
  const grey=(x:number,y:number)=>{
    const c=pixels[y*w+x];
    return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  };
  const rect=(id:number,l:number,t:number,r:number,b:number)=>
    [id,l*level.width/w,t*level.height/h,r*level.width/w,b*level.height/h];
  const out:number[][]=[];
  let budget=24;
  for(const room of level.rooms){
    if(room.kind!=='room'||room.axis||room.candidate||room.reference||room.learned||room.inferred||
       !room.polygon?.length||room.polygon.length>96||
       !/^(S\.?\s*S\.?|BAÑO|BANO|SALLE DE BAINS?|BATHROOM)\b/i.test(room.label))continue;
    const xs=room.polygon.map(p=>p.x*w/100),ys=room.polygon.map(p=>p.y*h/100);
    const l=Math.round(Math.min(...xs)),r=Math.round(Math.max(...xs));
    const a=Math.round(Math.min(...ys))-3,b=Math.round(Math.max(...ys))+2;
    if(!(l>44&&r<w-44&&a>44&&b<h-44&&r-l>=51&&r-l<=95&&b-a>=56&&b-a<=89))continue;
    if(--budget<0)return [];
    const choices:{x:number;sign:number;radius:number;votes:number}[]=[];
    for(const sign of [-1,1])for(let i=1;i<=12;i++){
      const x=sign>0?l+i:r-i;
      const ends=[[a,-1],[b,1]];
      if(ends.some(([y,dir])=>{
        let ink=0;
        for(let j=6;j<23;j++)ink+=Number(grey(x,y+dir*j)<165);
        return ink<14;
      }))continue;
      for(let radius=23;radius<=36;radius++){
        if(b-a<2.1*radius||b-a>2.65*radius)continue;
        const arcs=ends.map(([y,dir])=>{
          let votes=0,paper=0;
          for(let j=0;j<20;j++){
            const t=Math.round(radius*(.16+j*.038)),v=y+dir*t;
            const u=x+sign*Math.round(Math.sqrt(radius*radius-t*t));
            if(grey(u,v)<155)votes+=2;
            else if(Math.min(grey(u+1,v),grey(u-1,v))<155)votes++;
            if(grey(Math.round((x+u)/2),v)>212)paper++;
          }
          return paper>=15?votes:0;
        });
        if(Math.min(...arcs)>=19)choices.push({x,sign,radius,votes:arcs[0]+arcs[1]});
      }
    }
    const best=choices.sort((a,b)=>b.votes-a.votes)[0];
    if(!best||choices.some(q=>q.sign!==best.sign||Math.abs(q.x-best.x)>2))continue;
    const {x,sign,radius}=best;
    const start=x+.5-sign*.6,end=start+sign*(radius+1.6),thick=.047*radius;
    const swing=(k:number,y:number)=>rect(k,Math.min(start,end),y-thick,Math.max(start,end),y+thick);
    out.push(swing(1,a),swing(2,b+1));
    // A sliding panel has a narrow dark core, white channels on BOTH
    // sides and heavy transverse jambs. Reject a continuous wall.
    const pockets:number[][]=[];
    const mid=Math.round((a+b)/2);
    for(let d=Math.ceil(.3*radius);d<=.55*radius;d++){
      const u=x-sign*d-2;
      let clean=0;
      for(let v=mid-12;v<mid+12;v++){
        let ok=true;
        for(let i=-3;i<=6;i++)if(i<0||i>3?grey(u+i,v)<218:grey(u+i,v)>=195)ok=false;
        if(ok)clean++;
      }
      if(clean<20)continue;
      const rail=(dir:number)=>{
        for(let j=Math.ceil(.53*radius);j<=.71*radius;j++){
          let dark=0;
          for(let i=-3;i<=6;i++)if(grey(u+i,mid+j*dir)<=120)dark++;
          if(dark>=9)return mid+j*dir;
        }
      };
      const top=rail(-1),bottom=rail(1);
      if(top&&bottom)pockets.push(rect(3,u-2.3,top+1,u+6.3,bottom));
    }
    if(pockets.length===1)out.push(pockets[0]);
    if(out.length>32)return [];
  }
  return out;
}
