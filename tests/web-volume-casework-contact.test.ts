import {describe,expect,it} from 'vitest';
import {caseworkContact} from '../vercel-app/app/web/plan-reserve-workspace/volume-casework-contact';
import {deskCut} from '../vercel-app/app/web/plan-reserve-workspace/volume-desk-returns';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

type Kind='wardrobes'|'consoles'|'bayCabinets';
function fixture({kind='wardrobes',angle=0,mirror=false,reverse=false,offset=5,drift=0,
  ink='filled'}:{kind?:Kind;angle?:number;mirror?:boolean;reverse?:boolean;offset?:number;
  drift?:number;ink?:'filled'|'hollow'|'broken'|'isolated'|'blank'}={}){
  const width=2000,height=300,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const a=angle*Math.PI/180,u=Math.cos(a),v=Math.sin(a),s=mirror?-1:1;
  const point=(x:number,y:number)=>({x:(984.5+x*u-y*s*v)*100/width,y:(135.5+x*v+y*s*u)*100/height});
  const local=(p:typeof quad[number])=>{
    const dx=p.x*width/100-984.5,dy=p.y*height/100-135.5;
    return {x:dx*u+dy*v,y:(dy*u-dx*v)*s};
  };
  const rect=(x:number,y:number,r:number,b:number)=>[point(x,y),point(r,y),point(r,b),point(x,b)];
  const line=(x:number,y:number,r:number,b:number)=>({a:point(x,y),b:point(r,b)});
  const quad=rect(0,0,85,-11);
  if(kind==='wardrobes')quad.reverse();
  const wall=line(0,offset,85,offset+drift);
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],metersPerWidth:90,
    [kind]:[quad],footprints:[rect(-26,-34,110,28)],structuralWalls:[reverse?{a:wall.b,b:wall.a}:wall]};
  for(let i=867;i<1100;i++)for(let j=25;j<251;j++){
    const dx=i-984,dy=j-135,x=dx*u+dy*v,y=(dy*u-dx*v)*s;
    const edge=offset+drift*x/85;
    const hatch=y<0&&y>=-11&&Math.abs((x+y+20)%6-3)<1.1;
    const dark=ink==='isolated'?Math.abs(y)<.6||Math.abs(y-edge)<.6:
      ink==='hollow'?Math.abs(y)<1.1||Math.abs(y-edge)<1.1:
      y>=-.6&&y<edge+1&&(ink!=='broken'||x<35||x>51);
    if(ink!=='blank'&&(dark||hatch))pixels[j*width+i]=0xff333333;
  }
  return {sheet:{width,height,pixels},level,kind,quad,line,rect,local,wall};
}

describe('Contact between fitted casework and measured walls',()=>{
  it.each([{kind:'wardrobes',angle:18,drift:1.4},{kind:'bayCabinets',angle:-44,mirror:true},
    {kind:'consoles',angle:115,reverse:true},{kind:'wardrobes',angle:0,ink:'hollow'}] as const)(
    'fits only the back of a $kind at $angle degrees',options=>{
      const {sheet,level,kind,quad,local}=fixture(options);
      const updated=caseworkContact(sheet,level),next=updated[kind]![0];
      expect(updated).not.toBe(level);
      expect(level[kind]![0]).toBe(quad);
      expect(updated.structuralWalls).toBe(level.structuralWalls);
      const [a,b,c,d]=kind==='wardrobes'?[3,2,1,0]:[0,1,2,3];
      expect(next[c]).toBe(quad[c]);
      expect(next[d]).toBe(quad[d]);
      expect(local(next[a]).x).toBeCloseTo(0);
      expect(local(next[b]).x).toBeCloseTo(85);
      expect(local(next[a]).y).toBeCloseTo(3.05,2);
      expect(local(next[b]).y).toBeCloseTo(3.05+(options.drift??0),2);
      expect(caseworkContact(sheet,updated)).toBe(updated);
    });

  it('keeps the existing inset around a freestanding table and preserves other items',()=>{
    const {sheet,level,rect,local}=fixture({kind:'consoles'});
    level.tables=[rect(43,-5,63,-29)];
    level.beds=[rect(0,-29,36,-16)];
    level.nightstands=[rect(37,-25,40,-16)];
    const cut=(scene:VolumeLevel)=>deskCut([...scene.consoles![0]].reverse().map(local),scene.tables!.map(q=>q.map(local)),1);
    const updated=caseworkContact(sheet,level);
    expect(updated).not.toBe(level);
    expect(updated.beds).toBe(level.beds);
    expect(updated.tables).toBe(level.tables);
    expect(updated.nightstands).toBe(level.nightstands);
    expect(cut(updated)).toBeDefined();
    expect(cut(updated)?.l).toBeCloseTo(cut(level)!.l);
    expect(cut(updated)?.h).toBeCloseTo(cut(level)!.h);
    level.tables=[rect(43,-5,63,-23)];
    expect(caseworkContact(sheet,level)).toBe(level);
  });

  it.each([{ink:'broken'},{ink:'blank'},{ink:'isolated'},{offset:14},{drift:6},{offset:1.5}] as const)(
    'leaves existing contact, ambiguous evidence or a detached cabinet unchanged %#',options=>{
      const {sheet,level}=fixture(options);
      expect(caseworkContact(sheet,level)).toBe(level);
    });

  it('protects blocked, partial or competing supports and slab voids',()=>{
    const {sheet,level,wall,line,rect}=fixture();
    const crossing=line(41,-1,41,12),block=rect(33,1,39,3);
    for(const patch of [{doors:[crossing]},{sliders:[crossing]},{posts:[crossing]},{openings:[crossing]},
      {stairs:[block]},{tables:[block]},{armchairs:[block]},{footprints:[...level.footprints!,block]},
      {structuralWalls:[wall,crossing]},{structuralWalls:[wall,line(0,7,85,7)]},
      {structuralWalls:[line(0,5,45,5)]},{footprints:[]},{metersPerWidth:undefined}]){
      const scene={...level,...patch};
      expect(caseworkContact(sheet,scene)).toBe(scene);
    }
    expect(caseworkContact({...sheet,width:0},level)).toBe(level);
  });

  it.each([{kind:'consoles',angle:23},{kind:'wardrobes',angle:0,mirror:true}] as const)(
    'follows a stepped wall without deforming a $kind',opts=>{
      const {level,sheet,line,kind,local,rect}=fixture(opts);
      const split=[line(0,5,39,5),line(85,6,40,6)];
      level.structuralWalls=split;
      const result=caseworkContact(sheet,level);
      expect(result[kind]).toBe(level[kind]);
      expect(result.structuralWalls).toBe(split);
      expect(result.caseworkLinings).toHaveLength(2);
      const [left,right]=result.caseworkLinings!.map(q=>q.map(local));
      expect(left[0].y).toBeCloseTo(0);
      expect(left[1].x).toBeCloseTo(right[0].x);
      expect(right[1].x).toBeCloseTo(85);
      expect(left[2].y).toBeCloseTo(5);
      expect(right[2].y).toBeCloseTo(6);
      expect(caseworkContact(sheet,result)).toBe(result);
      for(const protectedItems of [{doors:[line(37,2,43,2)]},{tables:[rect(30,2,48,3)]},
        {structuralWalls:[split[0],line(48,6,85,6)]},{structuralWalls:[...split,line(55,-1,55,6)]}]){
        const scene={...level,...protectedItems};
        expect(caseworkContact(sheet,scene)).toBe(scene);
      }
    });

  it('preserves the cavity behind a continuous inner leaf and checks both printed faces',()=>{
    const {sheet,level,line,local}=fixture();
    level.structuralWalls=[line(0,2,28,2),line(-8,13,90,13)];
    expect(caseworkContact(sheet,level)).toBe(level);
    sheet.pixels.fill(0xff333333,148*sheet.width+980,148*sheet.width+1080);
    const fitted=caseworkContact(sheet,level);
    expect(fitted.caseworkLinings).toHaveLength(1);
    expect(local(fitted.caseworkLinings![0][2]).y).toBeLessThan(8);
    expect(fitted.wardrobes).toBe(level.wardrobes);
    for(let i=135;i<143;i++)sheet.pixels.fill(0xffffffff,i*sheet.width+1020,i*sheet.width+1030);
    expect(caseworkContact(sheet,level)).toBe(level);
  });

  it.each(['broken','isolated','blank'] as const)('rejects split traces with %s backing',ink=>{
    const {sheet,level,line}=fixture({ink});
    level.structuralWalls=[line(0,5,40,5),line(40,5,85,5)];
    expect(caseworkContact(sheet,level)).toBe(level);
  });
});
