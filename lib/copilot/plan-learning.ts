import type { Lang } from './contracts';
import type { Interior, PlanAnalysis, PlanFeature, Point } from './plan-intelligence';
import { inside, type SheetPixels } from './plan-extract-raster';
import { fold } from './retrieval';

const names = {
  bedroom:['Chambre','Bedroom','Dormitorio'],
  bathroom:['Salle de bains','Bathroom','Baño'],
  wash:['Salle d’eau','Washroom','Aseo'],
  wc:['WC','Toilet','Inodoro'],
  shower:['Douche','Shower','Ducha'],
  closet:['Dressing','Dressing room','Vestidor'],
  kitchen:['Cuisine','Kitchen','Cocina'],
  living:['Séjour','Living room','Sala de estar'],
  corridor:['Couloir','Corridor','Pasillo'],
  entry:['Entrée','Entrance','Entrada'],
  office:['Bureau','Office','Oficina'],
  storage:['Rangement','Storage','Almacén'],
  plant:['Local technique','Plant room','Cuarto técnico'],
  cold:['Chambre froide','Cold room','Cámara frigorífica'],
  laundry:['Buanderie','Laundry room','Lavandería'],
  stair:['Escalier','Stairs','Escalera'],
  terrace:['Terrasse','Terrace','Terraza'],
};
type Category=keyof typeof names;
const labels=new Map<string,Category>();
for(const category of Object.keys(names) as Category[])
  for(const name of names[category])labels.set(fold(name),category);
for(const [category,terms] of Object.entries({
  bedroom:['habitación','chambre principale','master bedroom'],
  bathroom:['sdb','salle de bain','bath','cuarto de baño'], wash:['sde'],
  wc:['sanitaires','toilettes','restroom','sanitario'], corridor:['dégagement','circulation','hallway'],
  living:['salon','living'], closet:['closet','vestiaire'], storage:['réserve','stockage','bodega'],
  entry:['vestibule','sas'], plant:['technical room','sala técnica'], laundry:['laundry'],
}))for(const term of terms)labels.set(fold(term),category as Category);

// Only a recognized use, optionally followed by a room number. Never
// transfer a project-specific room name, number, note or source position.
export function roomCategory(label:string){
  return labels.get(fold(label).replace(/ (?:n |no )?[a-z]?\d{1,5}[a-z]?$/,''));
}
export type RoomExample = {category:Category;signature:number[]};
export type LocalTexture = {w:number;h:number;cells:string};
const clues:Interior['clue'][]=['closed','door','lobby','bed','beds','bath','wc','wash','annex'];

export function readRoomExample(value:unknown):RoomExample|undefined{
  if(!value||typeof value!=='object')return;
  const {category,signature:s}=value as RoomExample;
  if(typeof category!=='string'||!Object.prototype.hasOwnProperty.call(names,category)||
     !Array.isArray(s)||s.length!==104||s.some(n=>!Number.isInteger(n))||
     s[0]!==1||s[1]<0||s[1]>=clues.length||s[2]<100||s[2]>800||s[3]<1||s[3]>1000||
     s.slice(4).some(v=>v<0||v>31)||!compatible(category,s[1]))return;
  return {category,signature:s.slice()};
}

export const learnedName=(e:Pick<RoomExample,"category">,lang:Lang)=>names[e.category][lang==='fr'?0:lang==='en'?1:2];

// Local-only density map for drawings, including scans and hand-drawn
// corrections. The 10 x 10 descriptor below is the only part reused.
export function localTexture({width,height,pixels}:SheetPixels,budget:number):LocalTexture|undefined{
  const side=Math.min(416,Math.max(width,height),Math.floor(Math.sqrt(Math.max(0,budget)*Math.max(width/height,height/width))));
  const scale=side/Math.max(width,height),w=Math.floor(scale*width),h=Math.floor(scale*height);
  if(side<180||Math.min(w,h)<30||w*h>budget||pixels.length!==width*height)return;
  const rows:string[]=[];
  for(let y=0;y<h;y++){
    const a=Math.floor(y*height/h),b=Math.floor((y+1)*height/h);
    let row='';
    for(let x=0;x<w;x++){
      const left=Math.floor(x*width/w),right=Math.floor((x+1)*width/w);
      let ink=0;
      for(let j=a;j<b;j++)for(let i=left;i<right;i++){
        const p=pixels[j*width+i];
        if(p>>>24)ink+=765-(p&255)-((p>>>8)&255)-((p>>>16)&255);
      }
      row+=String.fromCharCode(65+Math.min(15,Math.round(ink*38/(765*(b-a)*(right-left)))));
    }
    rows.push(row);
  }
  return {w,h,cells:rows.join('')};
}

// Align with a long wall, in physical page coordinates. Normalizing the
// crop keeps translations and rotations independent of the sheet frame.
export function roomSignature(analysis:PlanAnalysis,polygon:Point[],clue?:Interior['clue']){
  const t=analysis.texture;
  if(!t||t.cells.length!==t.w*t.h||polygon.length<3||polygon.length>128)return;
  const ring=polygon.map(p=>({x:p.x*t.w/100,y:p.y*t.h/100}));
  let l=0,u=1,v=0;
  for(let i=0;i<ring.length;i++){
    const p=ring[i],q=ring[(i+1)%ring.length],x=q.x-p.x,y=q.y-p.y,d=Math.hypot(x,y);
    if(!Number.isFinite(d))return;
    if(d>l){l=d;u=x/d;v=y/d;}
  }
  const along=ring.map(p=>p.x*u+p.y*v),cross=ring.map(p=>p.y*u-p.x*v);
  const a=Math.min(...along),b=Math.min(...cross),w=Math.max(...along)-a,h=Math.max(...cross)-b;
  if(Math.min(w,h)<5||Math.max(w,h)>8*Math.min(w,h)||w*h>t.w*t.h*.2)return;
  const s=[1,Math.max(0,clues.indexOf(clue??'closed')),Math.round(100*Math.max(w/h,h/w)),
    Math.round(1000*Math.sqrt(w*h/(t.w*t.h)))];
  let total=0,interior=0,mean=0,darkest=0,lightest=15;
  for(let j=0;j<10;j++)for(let i=0;i<10;i++){
    const x=a+(i+.5)*w/10,y=b+(j+.5)*h/10;
    const px=x*u-y*v,py=x*v+y*u;
    const col=Math.floor(px),row=Math.floor(py);
    if(row<0||col<0||row>=t.h||col>=t.w)return;
    // Supersample each cell to reduce aliasing from line widths and
    // sub-pixel changes in the room boundary between neighbouring sheets.
    let sum=0;
    for(let cy=-1;cy<=1;cy++)for(let cx=-1;cx<=1;cx++){
      const tx=px+(u*w*cx-v*h*cy)/30,ty=py+(v*w*cx+u*h*cy)/30;
      const value=t.cells.charCodeAt(Math.floor(ty)*t.w+Math.floor(tx))-65;
      if(!(value>=0&&value<=15))return;
      sum+=value;
    }
    const n=Math.round(sum/9);
    const valid=inside({x:px,y:py},ring);
    if(valid){
      total++;darkest=Math.max(n,darkest);lightest=Math.min(n,lightest);
      if(j>0&&j<9&&i>0&&i<9){interior++;mean+=n;}
    }
    s.push(valid?n:16+n);
  }
  if(darkest-lightest<2||total<55||interior<32||mean<12||mean>interior*12)return;
  return s;
}

function compatible(category:Category,clue:number){
  if(clue===3||clue===4)return category==='bedroom';
  if(clue===5)return category==='bathroom';
  if(clue===7)return category==='bathroom'||category==='wash';
  if(clue===6)return category==='wc'||category==='bathroom'||category==='wash';
  return true;
}

export function prepareExample(a:PlanAnalysis,f:PlanFeature):RoomExample|undefined{
  const category=roomCategory(f.label),poly=f.polygon;
  if(!category||f.kind!=='room'||!poly||!inside(f,poly))return;
  const clue=a.interiors?.find(r=>r.polygon?.length===poly.length&&r.polygon.every((p,i)=>
    Math.abs(p.x-poly[i].x)+Math.abs(p.y-poly[i].y)<.002))?.clue;
  const signature=roomSignature(a,poly,clue);
  if(signature&&compatible(category,signature[1]))return {category,signature};
}

const transforms=Array.from({length:8},(_,n)=>Array.from({length:100},(_,i)=>{
  let x=i%10,y=Math.floor(i/10);
  if(n&1)x=9-x;
  if(n&2)y=9-y;
  return 4+((n&4)?x*10+y:y*10+x);
}));

function distance(a:number[],b:number[]){
  const aspect=Math.abs(Math.log(a[2]/b[2])),extent=Math.abs(Math.log(a[3]/b[3]));
  if(aspect>.14||extent>.25)return Infinity;
  const structure=aspect*6+extent*4;
  let best=Infinity;
  for(const transform of transforms){
    let shape=0,delta=0,contrast=0;
    for(let i=0;i<100;i++){
      const p=a[i+4],q=b[transform[i]];
      if((p^q)&16)shape++;
      delta+=Math.abs((p&15)-(q&15));
      contrast+=(p&15)+(q&15);
    }
    if(shape>6||contrast<90)continue;
    const score=structure+shape*.18+delta/100+3*delta/contrast;
    best=Math.min(best,score);
  }
  return best;
}

// Nearest neighbours vote once per distinct authorized source PDF.
// One close match can help on a repeated module. Weaker matches require
// corroboration on a second sheet. Conflicting examples cause abstention.
export function recognizeRoom(a:PlanAnalysis,polygon:Point[],groups:RoomExample[][]|undefined,clue?:Interior['clue']){
  if(!groups?.length)return;
  const target=roomSignature(a,polygon,clue);
  if(!target)return;
  const best=new Map<Category,{score:number;votes:number}>();
  for(const group of groups){
    const fromSource=new Map<Category,number>();
    for(const example of group){
      const {category,signature}=example;
      if(!compatible(category,target[1]))continue;
      const d=distance(target,signature);
      if(d<4.2 && d<(fromSource.get(category)??Infinity))fromSource.set(category,d);
    }
    for(const [category,score] of fromSource){
      const prev=best.get(category);
      best.set(category,{score:Math.min(prev?.score??Infinity,score),votes:(prev?.votes??0)+Number(score<=3.25)});
    }
  }
  const [first,other]=[...best].sort((a,b)=>a[1].score-b[1].score);
  if(!first||other&&other[1].score-first[1].score<.65)return;
  const [category,{score,votes}]=first;
  // Legacy flood cells need a nearly identical pattern. A bounded
  // enclosure has independent perimeter evidence from the reader.
  const limit=clue===undefined?1.5:votes>=2?3.25:2.75;
  if(score>limit)return;
  return {category,signature:target};
}
