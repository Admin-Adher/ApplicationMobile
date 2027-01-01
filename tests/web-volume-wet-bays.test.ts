import {describe,it,expect} from 'vitest';
import {wetBays} from '../vercel-app/app/web/plan-reserve-workspace/volume-wet-bays';
import {windowBand} from '../vercel-app/app/web/plan-reserve-workspace/volume-window-band';
import {revealWindow} from '../vercel-app/app/web/plan-reserve-workspace/volume-reveal-window';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(mirror=false){
  const width=800,height=800,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const y=(v:number)=>360+(mirror?-v:v),x=(u:number)=>324+u;
  const p=(u:number,v:number)=>({x:(x(u)+.5)/8,y:(y(v)+.5)/8});
  const rect=(l:number,t:number,r:number,b:number)=>[p(l,t),p(r,t),p(r,b),p(l,b)];
  const line=(l:number,t:number,r:number,b:number)=>({a:p(l,t),b:p(r,b)});
  for(let i=-5;i<64;i++)for(let j=-28;j<45;j++){
    if([2,3,25,26,30,31,57].includes(i)||[-22,11,38].includes(j)||j===-11)
      pixels[y(j)*width+x(i)]=0xff040404;
  }
  const base:VolumeLevel={id:'synthetic',label:'',pins:[],rooms:[],width,height,
    structuralWalls:[line(-2,-27,62,-27),line(-2,38,62,38),line(21,11,39,11),line(32,11,32,38),
      line(-2,-27,-2,-6.5),line(-2,6.5,-2,38),line(61,-27,61,11)],
    footprints:[rect(-6,-33,68,46)],doors:[line(8,11,21,11),line(39,11,53,11)],
    openings:[{...line(0,-6.5,0,6.5),casement:true}],
    fittings:[{kind:'vanitySingle',room:'',ring:rect(10,-21,56,-12)},
      {kind:'shower',room:'',ring:rect(17,21,27,31)},{kind:'wcBowl',room:'',ring:rect(33,21,46,31)}]};
  return {sheet:{width,height,pixels},base,p};
}
describe('Paired wet rooms',()=>{
  for(const mirror of [false,true])it('fits and closes both stalls without crossing either door '+mirror,()=>{
    const {sheet,base,p}=sample(mirror),out=wetBays(sheet,base);
    expect(out.bathInsets).toHaveLength(3);
    expect(out.serviceVoids).toHaveLength(3);
    expect(out.doors).toEqual(base.doors);
    expect(out.fittings?.[0].ring[0].x).toBeCloseTo(p(2.5,0).x);
    expect(out.fittings?.[0].ring[1].x).toBeCloseTo(p(56.5,0).x);
    expect(out.fittings?.[1].showerFloor).toHaveLength(4);
    expect(wetBays(sheet,out)).toBe(out);
    expect(base.structuralWalls).toHaveLength(7);
  });
  it('rejects a conflicting access, a blank scan or a single door',()=>{
    const {base,p,sheet}=sample();
    const conflict={...base,passages:[{a:p(58,15),b:p(58,32)}]};
    expect(wetBays(sheet,conflict)).toBe(conflict);
    const single={...base,doors:base.doors?.slice(0,1)};
    expect(wetBays(sheet,single)).toBe(single);
    sheet.pixels.fill(0xffffffff);
    expect(wetBays(sheet,base)).toBe(base);
  });
  it('keeps projected sills, handles and glazing within the two jambs',()=>{
    const point=(x:number,y:number)=>({x,y:y*.5});
    for(const dual of [false,true]){
      const walls=(dual?[-3,3]:[-3]).flatMap(x=>[{a:point(x,-22),b:point(x,0),gauge:2},{a:point(x,20),b:point(x,32),gauge:2}]);
      const {a,b,depth}=windowBand(point(0,0),point(0,20),walls,Math.PI/6,4);
      expect(depth).toBeCloseTo(dual?8:2);
      for(const cut of [false,true])revealWindow(a,b,depth,.5,cut,false,true,(p,q,g)=>{
        expect(Math.min(p.x,q.x)-g/2).toBeGreaterThanOrEqual(-4.0001);
        expect(Math.max(p.x,q.x)+g/2).toBeLessThanOrEqual(dual?4.0001:-1.9999);
      });
    }
  });
});

it('rejects a tilted cluster unless a basin symbol and both matching stalls support relocation',()=>{
  const {base,p,sheet}=sample();
  const wall=base.structuralWalls!;
  wall[1]={a:p(-2,38),b:p(62,46)};
  const ring=(x:number,y:number,r:number,h:number)=>[p(x,y),p(x+r,y+r/8),p(x+r-h/8,y+r/8+h),p(x-h/8,y+h)];
  const [vanity,shower,wc]=base.fittings!;
  vanity.ring=ring(9,65,46,8);
  const vertical=(x:number)=>{const [a,b,c,d]=ring(x,23,11,8);return [a,d,c,b];};
  shower.ring=vertical(17);
  wc.ring=vertical(34);
  expect(wetBays(sheet,base)).toBe(base);
  for(let x=26;x<=34;x++)for(let y=-18;y<=-16;y++)sheet.pixels[(360+y)*sheet.width+324+x]=0xff000000;
  const out=wetBays(sheet,base);
  expect(out.bathInsets).toHaveLength(3);
  expect(out.fittings![0].ring.every(q=>q.y<p(0,0).y)).toBe(true);
  expect(out.structuralWalls).not.toContain(wall[1]);
  expect(out.doors).toBe(base.doors);
  vanity.room='separate';
  expect(wetBays(sheet,base)).toBe(base);
});
