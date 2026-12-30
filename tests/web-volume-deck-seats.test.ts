import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {deckSeats} from '../vercel-app/app/web/plan-reserve-workspace/volume-deck-seats';

function fixture(mode='',angle=0,mirror=1){
  const width=800,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(400+mirror*x*c-y*s)/8,y:(180+mirror*x*s+y*c)/4});
  const local=(p:{x:number;y:number})=>{
    const i=p.x*8-400,j=p.y*4-180;
    return [mirror*(i*c+j*s),j*c-i*s];
  };
  const line=(x:number,y:number,X:number,Y:number)=>({a:point(x,y),b:point(X,Y)});
  const quad=(x:number,y:number,X:number,Y:number)=>[point(x,y),point(x,Y),point(X,Y),point(X,y)];
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],
    sliders:[line(0,0,110,0)],rails:[line(-12,64,130,64)],footprints:[quad(-18,-45,135,72)]};
  for(let i=-140;i<140;i++)for(let j=-140;j<140;j++){
    const x=mirror*((i+.5)*c+(j+.5)*s),y=(j+.5)*c-(i+.5)*s;
    const table=Math.abs(Math.hypot(x-80,y-17)-5.25)<.62;
    const u=(x-90)*.8-(y-27)*.6,v=(x-90)*.6+(y-27)*.8;
    const sides=Math.abs(u)<7.2&&Math.abs(Math.abs(v)-6.85)<.73;
    const rim=Math.abs(v)<7.1&&(Math.abs(u+6.6)<.7||Math.abs(u-7.2)<1.1);
    const slats=Math.abs(u)<6.4&&Math.abs(v)<4.6&&Math.abs(v-2*Math.round(v/2))<.56;
    if(table&&mode!=='seat'||mode!=='table'&&(mode!=='stripes'&&(sides||rim)||mode!=='blank'&&slats))
      pixels[(180+j)*width+400+i]=0xff969696;
  }
  return {sheet:{width,height,pixels},level,local,line,quad};
}

describe('striped terrace seats',()=>{
  it.each([[0,1],[0,-1],[.24,1],[-.43,-1],[Math.PI/2,1]])('finds a separate table and a diagonal seat at %s / %s',(angle,sign)=>{
    const {sheet,level,local}=fixture('',angle,sign);
    const initial=structuredClone(level);
    const {chairs,tables}=deckSeats(sheet,level);
    expect(chairs).toHaveLength(1);
    expect(tables).toHaveLength(1);
    expect(level).toEqual(initial);
    const [a,b,d,f]=chairs[0].map(local);
    expect(Math.abs((a[0]+d[0])/2-90)).toBeLessThan(1);
    expect(Math.abs((a[1]+d[1])/2-27)).toBeLessThan(1);
    expect(a[0]).toBeGreaterThan(b[0]);
    expect(f[0]).toBeGreaterThan(d[0]);
    expect(a[1]).toBeLessThan(b[1]);
    const [p,,r]=tables[0].map(local);
    expect(Math.abs((p[0]+r[0])/2-80)).toBeLessThan(.5);
    expect(Math.abs((p[1]+r[1])/2-17)).toBeLessThan(.5);
  });
  it.each(['seat','table','blank','stripes'])('requires the complete pair, excluding %s alone',mode=>{
    const {sheet,level}=fixture(mode);
    expect(deckSeats(sheet,level)).toEqual({chairs:[],tables:[]});
  });
  it('does not duplicate a pair or furnish the opposite side of the glass',()=>{
    const {sheet,level,line}=fixture();
    const pair=deckSeats(sheet,level),none={chairs:[],tables:[]};
    expect(deckSeats(sheet,{...level,...pair})).toEqual(none);
    expect(deckSeats(sheet,{...level,sliders:[...level.sliders!,line(110,0,0,0)]})).toEqual(pair);
    expect(deckSeats(sheet,{...level,rails:[line(0,-62,110,-62)]})).toEqual(none);
    expect(deckSeats(sheet,{...level,rails:[]})).toEqual(none);
    expect(deckSeats(sheet,{...level,footprints:[]})).toEqual(none);
  });
  it('rejects walls, obstructions, voids, and unsupported rasters',()=>{
    const {sheet,level,line,quad}=fixture();
    const none={chairs:[],tables:[]};
    expect(deckSeats(sheet,{...level,structuralWalls:[line(35,25,120,25)]})).toEqual(none);
    expect(deckSeats(sheet,{...level,loungers:[quad(72,13,91,48)]})).toEqual(none);
    expect(deckSeats(sheet,{...level,footprints:[...level.footprints!,quad(65,10,109,45)]})).toEqual(none);
    expect(deckSeats({...sheet,width:420},level)).toEqual(none);
    expect(deckSeats(sheet,{...level,sliders:Array(81).fill(level.sliders![0])})).toEqual(none);
    sheet.pixels.fill(0xffffffff);
    expect(deckSeats(sheet,level)).toEqual(none);
  });
});
