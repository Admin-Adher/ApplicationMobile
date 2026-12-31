import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {VolumeLevel} from './volume-geometry';

type Item=['closetBay',[number,number][]];
type Ink=(x:number,y:number)=>number;
type Frame=[number,number,number,number];
const span=(a:number,b:number)=>Array.from({length:Math.max(0,b-a+1)},(_,i)=>a+i);
const fraction=(rows:number[],ok:(i:number)=>boolean)=>rows.filter(ok).length/rows.length;

// A room number obscures a short portion of a sliding leaf in some plans.
// Require the full printed border, clear margins, and small central glyphs
// directly below the registered label. A blank rectangle is not a mask.
function numberFrame(ink:Ink,x:number,y:number,soft=false):Frame|undefined{
  const columns=span(x-13,x+13);
  const border=(row:number)=>columns.every(i=>ink(i,row)>160&&
    Math.max(ink(i,row-1),ink(i,row+1))>65);
  const top=span(y+2,y+7).filter(border);
  if(top.length!==1)return;
  const t=top[0],bottom=span(t+8,t+11).filter(border);
  if(bottom.length!==1)return;
  const b=bottom[0],rows=span(t+(soft?2:1),b-2);
  const edge=(col:number)=>rows.every(i=>ink(col,i)>177);
  const left=span(x-20,x-15).filter(edge),right=span(x+15,x+20).filter(edge);
  if(left.length!==1||right.length!==1)return;
  const l=left[0],r=right[0];
  if(Math.abs(l+r-2*x)>2||![t,b].every(v=>span(l+1,r-1).every(u=>ink(u,v)>150)))return;
  if(![l+3,r-7].every(u=>span(u,u+4).every(i=>rows.every(j=>ink(i,j)<42))))return;
  const text=span(x-7,x+7).filter(i=>rows.some(j=>ink(i,j)>130));
  if(text.length<6||!text.some(i=>i<x-3)||!text.some(i=>i>x+3)||
    ![rows[0],rows[rows.length-1]].every(j=>columns.every(i=>ink(i,j)<(soft&&j===rows[0]?128:42))))return;
  return [l+.5,t,r+.5,b];
}

// A JPEG can soften the first line of the digits. Use this only for
// measured sanitary bays, with the additional wall and fitting checks
// in wetStructure. Never mask a room solely by its name.
export function wetLabelFrames(sheet:SheetPixels,zones:VolumeLevel['rooms']){
  const {width:w,height:h,pixels}=sheet;
  if(w*h!==pixels.length||zones.length>72)return [];
  const ink=(x:number,y:number)=>{
    const p=pixels[y*w+x];
    return 255-((p&255)+(p>>>8&255)+(p>>>16&255))/3;
  };
  return zones.flatMap(r=>{
    if(r.kind!=='room'||r.confirmed||r.reference||r.candidate||r.inferred||r.learned||r.axis||
        !r.polygon?.length||!/^(DUCHA|DOUCHE|SHOWER)\b/i.test(r.label))return [];
    const x=Math.round(r.x*w/100),y=Math.round(r.y*h/100);
    if(!(x>20&&x<w-21&&y>0&&y<h-20))return [];
    const b=numberFrame(ink,x,y,true);
    return b?[b.map((p,i)=>(p+(i%2?.5:0))/(i%2?h:w))]:[];
  });
}

// In local raster coordinates u follows the back wall and v points into
// the closet. A row is bounded by printed returns, never by room size
// alone. Thin dimension and grid lines cannot subdivide the row.
function row(ink:Ink,length:number,masked:(u:number,v:number)=>boolean){
  const along=span(1,length-2);
  if(!span(-4,-1).some(v=>fraction(along,u=>Math.min(ink(u,v),ink(u,v+1))>169)>.97))return;
  const core=span(2,18);
  const cross=(u:number)=>fraction(core,v=>ink(u,v)>188&&
    Math.max(ink(u-1,v),ink(u+1,v))>96)>.88;
  const first=[0,-1,1,-2,2].find(cross);
  const last=[length-1,length,length-2,length+1,length-3].find(cross);
  if(first===undefined||last===undefined)return;
  const seams=[first];
  for(let u=4;u<length-4;u++){
    if(!cross(u))continue;
    if(cross(u+2))return;
    if(cross(u+1))u++;
    seams.push(u);
  }
  seams.push(last);
  if(seams.length<3||seams.length>10)return;
  const bays=[];
  let mask=false;
  for(let i=1;i<seams.length;i++){
    const a=seams[i-1],b=seams[i];
    if(b-a<27||b-a>54)return;
    const inside=span(a+2,b-2);
    // Find a thin, dark leaf with air on both sides. Only a verified
    // number box can interrupt the stroke, and never at either end.
    const faces=span(19,34).filter(v=>{
      if((b-a)/(v+1.5)<1.12||(b-a)/(v+1.5)>1.95)return false;
      const stroke=(u:number)=>Math.max(ink(u,v),ink(u,v+1))>168&&Math.min(ink(u,v),ink(u,v+1))>107;
      return stroke(a+2)&&stroke(b-2)&&fraction(inside,stroke)>.74&&
        inside.every(u=>stroke(u)||masked(u,v))&&
        fraction(inside,u=>ink(u,v-4)<42)>.63&&fraction(inside,u=>ink(u,v+4)<42)>.60;
    });
    if(faces.length!==1)return;
    if(inside.some(u=>masked(u,faces[0])&&ink(u,faces[0])<42&&ink(u,faces[0]+1)<42))mask=true;
    bays.push({a,b,face:faces[0]});
  }
  // Both sliding tracks and a continuous lighter inner guide are needed.
  // A plain row of open shelves or a single grid does not provide these.
  const fronts=bays.map(q=>q.face),near=Math.min(...fronts),far=Math.max(...fronts);
  if(far===near||far-near>2||fronts.some(v=>v!==near&&v!==far))return;
  if(fraction(along,u=>ink(u,near-1)>47)<.97||
    fraction(along,u=>ink(u,near-1)<135)<.55)return;
  if(seams.some(u=>fraction(span(2,near),v=>ink(u,v)>168)<.88))return;
  if(seams.slice(1,-1).some(u=>span(far+2,far+6).every(v=>ink(u,v)>133)))return;
  // Use the optical centre of the printed divider, not the darkest pixel.
  // At a return merged into a wall, prefer the stronger adjacent row of
  // the cap. The fitter still has to place the entire bank inside the room.
  const mass=(u:number)=>core.reduce((n,v)=>n+ink(u,v),0);
  const cuts=seams.map((u,i)=>{
    if(i===0||i===seams.length-1){
      const outer=i===0?u-1:u+1;
      return cross(outer)&&mass(outer)>mass(u)*1.05?outer:u;
    }
    const before=mass(u-1),after=mass(u+1);
    return u+(after-before)/(before+mass(u)+after);
  });
  if(cuts[0]<-2||cuts[cuts.length-1]>length+1)return;
  return {bays:bays.map(({face},i)=>({a:cuts[i],b:cuts[i+1],face:face+.5})),mask};
}

function read(sheet:SheetPixels,level:VolumeLevel){
  const {pixels,width:w,height:h}=sheet;
  if(!(level.width>0&&level.height>0)||!Number.isFinite(level.width+level.height)||
    level.purpose==='ceiling'||!level.structuralWalls?.length||!level.footprints?.length||
    !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.max(w,h)<1950||Math.max(w,h)>2050||
    Math.min(w,h)<800||w*h!==pixels.length||level.rooms.length>400||
    Math.abs(w*level.height/(h*level.width)-1)>.006)return;
  const ink:Ink=(x,y)=>{
    const p=pixels[y*w+x];
    return 255-((p&255)+(p>>>8&255)+(p>>>16&255))/3;
  };
  const items:Item[]=[],frames:Frame[]=[];
  let budget=18000;
  for(const room of level.rooms){
    if(room.kind!=='room'||!room.polygon||room.polygon.length!==4||room.reference||room.candidate||
      room.inferred||room.learned||room.axis||typeof room.label!=='string')continue;
    const label=room.label.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase();
    if(!/^\s*(CLOSET|DRESSING|PLACARD|ARMARIO|WARDROBE)\b/.test(label)||
      /\b(WATER|WC|PASILLO|CIRCULACION|CORRIDOR|HALLWAY|MANTENIMIENTO|LIMPIEZA|SERVICE|UTILITY|BROOM|LINEN)\b/.test(label))continue;
    const corners=room.polygon.map(p=>[p.x*w/100,p.y*h/100]);
    if(corners.some(([x,y])=>!Number.isFinite(x+y)||x<9||y<9||x>w-9||y>h-9))continue;
    const xs=new Set(corners.map(p=>p[0])),ys=new Set(corners.map(p=>p[1]));
    if(xs.size!==2||ys.size!==2||new Set(corners.map(([x,y])=>x+y*w)).size!==4||
        corners.some(([x,y],i)=>{const [u,v]=corners[(i+1)%4];return x!==u&&y!==v;}))continue;
    const l=Math.min(...xs),r=Math.max(...xs),t=Math.min(...ys),b=Math.max(...ys);
    const cx=Math.round(room.x*w/100),cy=Math.round(room.y*h/100);
    if(Math.min(r-l,b-t)<48||Math.max(r-l,b-t)>340||!(cx>l&&cy>t&&cx<r&&cy<b))continue;
    const box=cx>20&&cx<w-20&&cy<h-20?numberFrame(ink,cx,cy):undefined;
    const frame=box&&box[0]>l&&box[2]<r&&box[3]<b?box:undefined;
    const options:{ring:Item[];mask:boolean}[]=[];
    for(const [x,y,dx,dy] of [[l,t,1,0],[r,t,0,1],[r,b,-1,0],[l,b,0,-1]]){
      const length=dx?Math.round(r)-Math.round(l):Math.round(b)-Math.round(t);
      if(length<54)continue;
      budget-=length;
      if(budget<0)return;
      const col=(u:number,v:number)=>Math.round(x)+(u+.5)*dx-(v+.5)*dy;
      const line=(u:number,v:number)=>Math.round(y)+(u+.5)*dy+(v+.5)*dx;
      const covered=(u:number,v:number)=>!!frame&&col(u,v)>=frame[0]&&col(u,v)<=frame[2]&&
        line(u,v)>=frame[1]&&line(u,v)<=frame[3];
      const bank=row((u,v)=>ink(Math.floor(col(u,v)),Math.floor(line(u,v))),length,covered);
      if(!bank)continue;
      // The heavy rear stroke must also belong to a continuous wall axis.
      if(!level.structuralWalls.some(({a,b})=>{
        const ax=a.x*w/100-x,ay=a.y*h/100-y,bx=b.x*w/100-x,by=b.y*h/100-y;
        const start=ax*dx+ay*dy,end=bx*dx+by*dy;
        return Math.abs(ax*dy-ay*dx)<3&&Math.abs(bx*dy-by*dx)<3&&
          Math.min(start,end)<2&&Math.max(start,end)>length-2;
      }))continue;
      const point=(u:number,v?:number):[number,number]=>[
        (v===undefined&&!dx?x:col(u,v??0))*100/w,
        (v===undefined&&!dy?y:line(u,v??0))*100/h
      ];
      const ring:Item[]=bank.bays.map(({a,b,face})=>['closetBay',[
        point(a),point(b),point(b,face),point(a,face)]]);
      options.push({ring,mask:bank.mask});
    }
    if(options.length!==1)continue;
    items.push(...options[0].ring);
    if(options[0].mask&&frame)frames.push([frame[0]*level.width/w,frame[1]*level.height/h,
      frame[2]*level.width/w,frame[3]*level.height/h]);
  }
  if(items.length<=64)return {items,frames};
}

/** Candidates in page percentages. All final placement checks still apply. */
export function liveClosetSymbols(sheet:SheetPixels,level:VolumeLevel):Item[]{
  return read(sheet,level)?.items??[];
}

/** Confirmed room-number masks crossing a leaf, in PDF points. */
export function liveClosetFrames(sheet:SheetPixels,level:VolumeLevel):number[][]{
  return read(sheet,level)?.frames??[];
}
