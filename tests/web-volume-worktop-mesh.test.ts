import {describe,expect,it} from 'vitest';
import {worktopRenderer} from '../vercel-app/app/web/plan-reserve-workspace/volume-worktop-mesh';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

type Point={x:number;y:number};
const rect=(x:number,y:number,r:number,b:number)=>[{x,y},{x:r,y},{x:r,y:b},{x,y:b}];
function probe(detail=true){
  const rise=250,unit=1/2.7;
  const points:{x:number;y:number;z:number}[]=[];
  const quadAt=([a,b,c,d]:Point[],u:number,v:number)=>({
    x:(a.x+(b.x-a.x)*u)*(1-v)+(d.x+(c.x-d.x)*u)*v,
    y:(a.y+(b.y-a.y)*u)*(1-v)+(d.y+(c.y-d.y)*u)*v,
  });
  const mesh=worktopRenderer({width:540,height:390,sine:.57,rise,detail,unit,blue:false,stone:[225,217,192],
    levels:{counter:.32,basinRim:.36,wetUnit:unit,deck:.18},
    quadAt,subQuad:(q,u,v,x,y)=>[quadAt(q,u,v),quadAt(q,x,v),quadAt(q,x,y),quadAt(q,u,y)],
    kitchenBase:q=>q,strip:()=>{throw Error('unexpected strip');},
    panel:(q,z,h)=>{for(const p of q)points.push({...p,z},{...p,z:h});},
    face:q=>{for(const p of q)points.push({x:p.x,y:p.y+p.z,z:p.z/rise});},
  });
  return {mesh,points};
}

describe('Worktop joinery',()=>{
  it('keeps mirrored fittings and taps inside a tapered vanity, including the verified rear extension',()=>{
    for(const mirror of [false,true])for(const detail of [false,true]){
      const {mesh,points}=probe(detail);
      const q=rect(70,80,470,150),cabinet=rect(70,62,470,150);
      for(const r of [q,cabinet]){
        r[2].x-=13;
        if(mirror)for(const p of r)p.x=540-p.x;
      }
      const source=JSON.stringify([q,cabinet]);
      mesh.fittedVanity(q,'vanityDouble',cabinet);
      expect(JSON.stringify([q,cabinet])).toBe(source);
      expect(points.length).toBeGreaterThan(100);
      expect(points.every(({x,y,z})=>{
        const u=mirror?540-x:x;
        return y>=62&&y<=150&&u>=70-1e-6&&u<=470-13*(y-62)/88+1e-6&&z>=0&&z<=.4;
      })).toBe(true);
      expect(points.some(p=>p.y===62&&p.z===.32)).toBe(true);
      expect(points.filter(p=>p.z>.36).every(p=>p.y>80)).toBe(true);
      for(const side of [-1,1])expect(points.some(p=>p.z>.39&&(p.x-270)*side>50)).toBe(true);
    }
  });
  it('respects distinct profile levels and the full-height return at the end of the bath deck',()=>{
    const {mesh,points}=probe();
    const deck=rect(30,135,125,240);
    mesh.bathDeck(deck);
    expect(Math.max(...points.map(p=>p.z))).toBeCloseTo(.18);
    points.length=0;
    mesh.vanity(rect(30,80,440,135),false,true,[deck[0],deck[3],deck[2],deck[1]]);
    expect(Math.max(...points.map(p=>p.z))).toBeCloseTo(.32);
    expect(points.some(p=>p.x===125&&p.y===135&&p.z===0)).toBe(true);
    expect(points.some(p=>p.x===30&&p.y===135&&p.z===0)).toBe(true);
    expect(points.every(p=>p.y<=135)).toBe(true);
  });
  it('keeps a clear gap below a wall-mounted washbasin and distinguishes service hardware',()=>{
    const {mesh,points}=probe();
    mesh.basin(rect(40,90,150,155),'basins',true,true,true);
    expect(Math.min(...points.map(p=>p.z))).toBeGreaterThan(.30);
    expect(Math.max(...points.map(p=>p.z))).toBeGreaterThan(.39);
    points.length=0;
    mesh.basin(rect(40,90,150,155),'serviceSinks');
    expect(Math.max(...points.map(p=>p.z))).toBeLessThan(.36);
    points.length=0;
    mesh.vanity(rect(40,90,150,155),true);
    expect(Math.max(...points.map(p=>p.z))).toBeCloseTo(.312);
    expect(Math.min(...points.map(p=>p.z))).toBe(0);
  });
  it('leaves the other end of an offset basin as uninterrupted stone',()=>{
    for(const mirror of [false,true])for(const detail of [false,true]){
      const w=420,h=230,pixels=new Uint8ClampedArray(w*h*4);
      const mesh=lightBuffer(w,h,pixels,.001,Math.PI/2,false,detail);
      const q=rect(10,30,410,200);
      if(mirror)for(const p of q)p.x=w-p.x;
      mesh.fitting('vanityRight',q);
      const red=(u:number)=>pixels[4*(136*w+Math.floor(10+400*(mirror?1-u:u)))];
      expect(red(.73)).toBeLessThan(red(.24));
      expect(red(.24)).toBeGreaterThan(200);
    }
  });
  it('rejects degenerate, invalid and offscreen rings before emitting geometry',()=>{
    const {mesh,points}=probe();
    for(const q of [[],rect(4,4,4,6),rect(NaN,1,3,7),rect(-100,0,-10,90)]){
      mesh.vanity(q);mesh.bathDeck(q);mesh.basin(q,'basins');
      mesh.fittedVanity(q,'vanitySingle');mesh.kitchen({top:q,sink:q,seats:[]});
    }
    expect(points).toHaveLength(0);
  });
});
