import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {hallWardrobes} from '../vercel-app/app/web/plan-reserve-workspace/volume-hall-wardrobe';

function fixture(side:number,pair=false,folds=true){
  const w=256,h=224,pixels=new Uint32Array(w*h).fill(0xffffffff);
  const x=(d:number)=>128+side*d;
  const point=(d:number,y:number)=>({x:(x(d)+.5)*100/w,y:(y+.5)*100/h});
  const line=(d:number,y:number,e:number,z:number)=>({a:point(d,y),b:point(e,z)});
  const front=pair?[line(0,39,0,94),line(0,114,0,151)]:[line(0,39,0,151)];
  const rear=line(16,30,16,203);
  const level:VolumeLevel={id:'level',label:'',width:w,height:h,pins:[],rooms:[],
    structuralWalls:[rear,...front],halls:[line(-30,151,0,151)],sideAccess:[line(-30,77,-30,96)],
    passages:[line(-26,39,-4,39)],doors:pair?[line(0,94,0,114)]:[]};
  const paint=(d:number,y:number,dark:number)=>{
    pixels[w*y+x(d)]=0xff000000|(255-dark)*0x10101;
  };
  for(const [top,bottom] of pair?[[43,91],[118,170]]:[[43,170]]){
    for(let y=top;y<=bottom;y++){
      for(let d=0;d<=14;d++){
        const edge=d===0||d===14||y===top||y===bottom;
        paint(d,y,edge?215:((x(d)-y)%2===0?105:10));
      }
      if(!pair&&folds)paint(-2-Math.abs(3-y%6),y,175);
    }
  }
  return {sheet:{width:w,height:h,pixels},level,front,rear,line,x};
}

describe('Hall wardrobes',()=>{
  it.each([-1,1])('locates the front towards the passage on side %s',side=>{
    const {sheet,level,rear,x,front}=fixture(side);
    const original=structuredClone(level);
    const result=hallWardrobes(sheet,level)!;
    expect(result.wardrobes).toHaveLength(1);
    const [a,b,c,d]=result.wardrobes[0];
    const px=(p:{x:number})=>p.x*sheet.width/100;
    expect([a,b,c,d].map(px)).toEqual([128.5,128.5,x(14)+.5,x(14)+.5]);
    expect(a.y).toBeLessThan(b.y);
    expect(result.walls).toContain(rear);
    expect(result.walls).not.toContain(front[0]);
    expect(level).toEqual(original);
  });
  it.each([-1,1])('retains the connecting door and its jambs on side %s',side=>{
    const {sheet,level,rear}=fixture(side,true);
    const result=hallWardrobes(sheet,level)!;
    const [upper,lower]=result.wardrobes;
    const door=level.doors![0];
    expect(upper[1].y).toBeLessThan(door.a.y);
    expect(lower[0].y).toBeGreaterThan(door.b.y);
    expect(result.walls).toContain(rear);
    expect(result.walls.some(l=>l.b===door.a||l.b.y===door.a.y)).toBe(true);
    expect(result.walls.some(l=>l.a===door.b||l.a.y===door.b.y)).toBe(true);
    expect(hallWardrobes(sheet,{...level,doors:[]})).toBeUndefined();
  });
  it('requires a hall, a side access, hatch and a folding front on a single unit',()=>{
    const {sheet,level}=fixture(1);
    for(const missing of [{halls:[]},{sideAccess:[]},{passages:[]}])
      expect(hallWardrobes(sheet,{...level,...missing})).toBeUndefined();
    expect(hallWardrobes(fixture(1,false,false).sheet,level)).toBeUndefined();
    sheet.pixels.fill(0xff999999);
    expect(hallWardrobes(sheet,level)).toBeUndefined();
  });
  it('rejects a crossing partition, an occupied opening and invalid input',()=>{
    const {sheet,level,line}=fixture(1);
    const cut=line(-5,70,25,70);
    expect(hallWardrobes(sheet,{...level,structuralWalls:[...level.structuralWalls!,cut]})).toBeUndefined();
    expect(hallWardrobes(sheet,{...level,doors:[cut]})).toBeUndefined();
    expect(hallWardrobes({...sheet,width:40},level)).toBeUndefined();
    expect(hallWardrobes(sheet,{...level,halls:[line(0,NaN,30,80)]})).toBeUndefined();
  });
});
