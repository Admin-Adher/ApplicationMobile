type RGB=[number,number,number];
type Skin='wood'|'fabric'|'leather'|'stone'|'metal'|'cane'|'ceramic';
const surfaces=new WeakMap<RGB,Skin>();
const patterns=new Map<Skin,Int8Array>();
export function material(rgb:RGB,finish:Skin):RGB{
  surfaces.set(rgb,finish);
  return rgb;
}
const frac=(t:number)=>t-Math.floor(t);
const wave=(t:number)=>Math.sin(Math.PI*2*t);

// Small, seamless, deterministic relief maps, shared by every room.
// No image downloads or plan content. The same yarn is used on the beds.
export function surfaceTile(finish:Skin){
  const cached=patterns.get(finish);
  if(cached)return cached;
  const tile=new Int8Array(256*256);
  let seed=34131;
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296)-.5;
  const slubs=Float32Array.from({length:512},random);
  for(let j=0;j<256;j++)for(let i=0;i<256;i++){
    const u=i/256,v=j/256,a=slubs[i],b=slubs[j+256],n=random();
    let value=0;
    switch(finish){
      case 'wood':{
        const t=v+.017*wave(2*v+u+.19*wave(u))+.0025*wave(8*v-2*u+.12*wave(u*3));
        const grain=frac(t*15+.36*wave(t*6)+.07*wave(3*u+t*4));
        value=6*wave(t*5)+3*wave(22*t)+4*wave(49*t)+9*b+6*n-18*Math.pow(grain,10);
        break;
      }
      case 'fabric':
        value=10*wave(u*64)*wave(v*64)+8*a+9*b+18*n+2*wave(5*v+wave(4*u));
        break;
      case 'cane':{
        const x=(u+v)*12,y=(u-v)*12;
        value=13*wave(x)+12*wave(y)-31*Math.pow(frac(x),8)-23*Math.pow(frac(y),7)+13*n+4;
        break;
      }
      case 'leather':
        value=5*wave(u*9+wave(3*v))*wave(11*v+wave(u*6))+13*n+2*wave(4*v+3*u);
        break;
      case 'metal':
        value=3*wave(v+.07*wave(u))+6*Math.pow(.5+.5*wave(u-v),5)+9*b+4*n-2;
        break;
      case 'stone':{
        const vein=u+v+.09*wave(2*u-v)+.016*wave(8*v+.45*wave(6*u))+.008*n;
        value=4*wave(vein)+3*wave(2*vein+u)-11*Math.pow(.5+.5*wave(4*vein),22)+6*n;
        break;
      }
      case 'ceramic':
        value=3*wave(u)+4*wave(v)+8*Math.pow(.5+.5*wave(u+v),8);
        break;
    }
    tile[(j<<8)+i]=Math.round(value);
  }
  patterns.set(finish,tile);
  return tile;
}

type Vertex={x:number;y:number;z:number};
// Unproject each fragment to the furniture plane before sampling. The
// width runs with the longest edge on tops and along the rail on fronts.
export function surfaceBasis(points:Vertex[],color:RGB,top:boolean,sine:number,scale:number){
  const skin=surfaces.get(color);
  if(!skin||!(scale>26&&sine>0))return;
  let u=0,v=0,size=0;
  const origin=points[0];
  for(let i=0;i<points.length;i++){
    const a=points[i],b=points[(i+1)%points.length];
    const x=b.x-a.x,y=(b.y+b.z-a.y-a.z)/sine,d=x*x+y*y;
    if(d>size*1.00001){u=x;v=y;size=d;}
  }
  if(size<2)return;
  const cloth=skin==='fabric'||skin==='leather'||skin==='cane';
  const density=256/(scale*(cloth?.52:skin==='metal'?.84:1.04)),len=density/Math.sqrt(size);
  const amplitude=Math.min(1,scale/(cloth?280:165))/(top?246:282);
  return {tile:surfaceTile(skin),u:u*len,v:v*len,origin,density,amplitude};
}
