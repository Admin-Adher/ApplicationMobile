import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {recessJambs,recessRails} from '../vercel-app/app/web/plan-reserve-workspace/volume-recess-rails';

function fixture(angle=0,omit=''){
  const width=550,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const p=(x:number,y:number)=>({x:(271+x*c-y*s)*100/width,y:(168+x*s+y*c)*100/height});
  const line=(x:number,y:number,r:number,b:number)=>({a:p(x,y),b:p(r,b)});
  const outer=line(-150,-18,147,-18);
  const returns=[line(-150,-18,-150,70),line(-72,-8,-72,53),line(0,-8,0,45),line(144,0,144,82)];
  const level:VolumeLevel={
    id:'unit',label:'',width,height,pins:[],rooms:[],
    footprints:[[outer.a,outer.b,p(147,92),p(-150,92)]],
    structuralWalls:[outer,line(32,-8,-72,-8),...returns,line(34,-8,144,-8)],
    sliders:[{...line(144,0,0,0),panels:4},{...line(-150,-2,-72,-2),panels:4}],
    rails:[line(-75,80,40,80)],
  };
  for(let j=0;j<height;j++)for(let i=0;i<width;i++){
    const x=(i+.5-271)*c+(j+.5-168)*s,y=(j+.5-168)*c-(i+.5-271)*s;
    if(x< -150||x>147)continue;
    const lip=omit!=='edge'&&Math.abs(y+18)<1;
    const slats=x<0&&x> -72&&y> -8&&y< -3&&(omit==='solid'||omit!=='bars'&&(-x%5)<2.5);
    const glass=x>0&&y<3.6&&(omit==='steps'?y> -3:y>1.5-Math.floor(x/36));
    const offset=omit==='shifted'||omit==='shifted-flat'?1:0;
    const short=x< -72&&y<1.6&&y>(x< -108&&omit!=='overlap'&&omit!=='shifted-flat'?-2.6:-.5)+offset;
    if(lip||slats||glass||short||Math.abs(y+8)<1||omit==='fill'&&y< -8&&y> -18)
      pixels[j*width+i]=0xff000000;
  }
  return {sheet:{width,height,pixels},level,returns,p,line,outer};
}

describe('Slatted recess between two tracks',()=>{
  it.each([0,.27,-.42])('preserves low edges, both jambs and clear glass at angle %f',angle=>{
    const {sheet,level,p,returns,outer}=fixture(angle);
    const result=recessRails(sheet,level);
    expect(result.structuralWalls).toEqual(returns);
    expect(result.rails).toHaveLength(3);
    expect(result.rails?.[0]).toBe(level.rails?.[0]);
    expect(result.rails?.[1]).toBe(outer);
    for(const [key,x] of [['a',-72],['b',0]] as const){
      expect(result.rails?.[2][key].x).toBeCloseTo(p(x,-8).x);
      expect(result.rails?.[2][key].y).toBeCloseTo(p(x,-8).y);
    }
    expect(result.sliders).toEqual([level.sliders![0],{...level.sliders![1],panels:2}]);
    expect(level.sliders?.[1].panels).toBe(4);
    expect(level.structuralWalls).toHaveLength(7);
    expect(recessRails(sheet,result)).toBe(result);
  });
  it('retains the original panel count without the visible short overlap',()=>{
    const {sheet,level,returns}=fixture(0,'overlap');
    const result=recessRails(sheet,level);
    expect(result.structuralWalls).toEqual(returns);
    expect(result.sliders).toBe(level.sliders);
  });
  it('resolves a short overlap one raster row deeper without splitting a flat track',()=>{
    const shifted=fixture(0,'shifted'),flat=fixture(0,'shifted-flat');
    expect(recessRails(shifted.sheet,shifted.level).sliders?.map(q=>q.panels)).toEqual([4,2]);
    expect(recessRails(flat.sheet,flat.level).sliders).toBe(flat.level.sliders);
  });
  it.each(['bars','solid','edge','fill','steps','door','partition','boundary','duplicate','gauge'])(
    'leaves ambiguous recesses intact (%s)',reason=>{
      const {sheet,level,line}=fixture(0,reason);
      if(reason==='door')level.doors=[line(-32,-8,-12,-8)];
      if(reason==='partition')level.structuralWalls!.push(line(22,28,22,-18));
      if(reason==='boundary')level.footprints=level.footprints!.map(q=>q.slice(1));
      if(reason==='duplicate')level.rails!.push(line(0,-18,144,-18));
      if(reason==='gauge')level.structuralWalls![1].widthPct=.24;
      expect(recessRails(sheet,level)).toBe(level);
    });
});

function patio(missing=''){
  const {sheet,level,p,line,returns}=fixture();
  returns[1].b=p(-72,86);
  returns[2].b=p(0,30);
  const partition=[line(-72,76,-36,76),line(-36,66,-36,84),line(0,60,0,90)];
  level.structuralWalls!.push(...partition);
  const mark=(x:number,y:number,r:number,b:number)=>{
    for(let j=y;j<=b;j++)sheet.pixels.fill(0xff000000,(168+j)*sheet.width+271+x,(168+j)*sheet.width+272+r);
  };
  mark(-72,65,-49,66);
  mark(missing==='break'?-39:-48,65,0,66);
  if(missing!=='second')mark(-72,68,0,69);
  if(missing!=='jamb')mark(-1,28,5,30);
  mark(-1,56,5,60);
  mark(2,30,2,56);
  if(missing!=='arrow')mark(5,41,5,45);
  if(missing==='opaque')mark(-1,30,5,56);
  if(missing==='door')level.doors=[line(-24,66,-8,66)];
  if(missing==='existing')level.slidingAccess=[line(2,30,2,56)];
  const y=missing==='fixture'?67:74;
  level.fittings=[{kind:'shower',room:'bath',ring:[p(-20,y),p(-8,y),p(-8,83),p(-20,83)]}];
  return {sheet,level,retained:[...returns,...partition],line};
}

describe('Patio rear partition and sliding access',()=>{
  it('joins the side walls while preserving the closet, shower and passage',()=>{
    const {sheet,level,retained,line}=patio();
    const result=recessRails(sheet,level);
    expect(result.structuralWalls?.slice(0,-2)).toEqual(retained.slice(0,-1));
    expect(result.structuralWalls?.at(-2)?.a.y).toBeCloseTo(line(0,56,0,90).a.y);
    expect(result.structuralWalls?.at(-2)?.b).toEqual(retained.at(-1)?.b);
    expect(retained.at(-1)?.a.y).toBeCloseTo(line(0,60,0,90).a.y);
    expect(result.structuralWalls?.at(-1)?.a.x).toBeCloseTo(line(-72,67,0,67).a.x);
    expect(result.structuralWalls?.at(-1)?.b.x).toBeCloseTo(line(-72,67,0,67).b.x);
    expect(result.fittings).toBe(level.fittings);
    expect(result.slidingAccess).toHaveLength(1);
    for(const key of ['a','b'] as const)for(const axis of ['x','y'] as const)
      expect(result.slidingAccess?.[0][key][axis]).toBeCloseTo(line(2,30,2,56)[key][axis]);
    expect(result.thresholds).toEqual(result.slidingAccess);
    expect(recessRails(sheet,result)).toBe(result);
  });
  it.each(['break','second','door','fixture'])('leaves the rear span clear on conflicting evidence (%s)',reason=>{
    const {sheet,level,retained}=patio(reason);
    expect(recessRails(sheet,level).structuralWalls).toEqual(retained);
  });
  it.each(['arrow','jamb','opaque','existing'])('avoids a speculative or duplicate track (%s)',reason=>{
    const {sheet,level,retained}=patio(reason);
    const result=recessRails(sheet,level);
    expect(result.structuralWalls).toHaveLength(retained.length+1);
    expect(result.slidingAccess).toBe(level.slidingAccess);
    expect(result.thresholds).toBeUndefined();
  });
});

function balcony(omit=''){
  const width=400,height=300,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const p=(x:number,y:number)=>({x:(200+x)*100/width,y:(150+y)*100/height});
  const line=(x:number,y:number,r:number,b:number)=>({a:p(x,y),b:p(r,b)});
  const guard=line(0,0,-75,0),lip=line(-72,-15,0,-15),cheek=line(67,-15,75,-15);
  const side=line(0,-15,0,-74),tail=line(75,0,45,0);
  const level:VolumeLevel={id:'unit',label:'',width,height,pins:[],rooms:[],
    footprints:[[p(-75,-115),p(75,-115),tail.a,guard.b]],
    rails:[guard],openings:[line(-71,-73,-4,-73),line(0,-15,67,-15)],
    structuralWalls:[side,lip,line(42,0,0,0),tail,cheek]};
  for(let y=-80;y<=2;y++)for(let x=-75;x<=75;x++){
    const edge=Math.abs(y)<=1&&(omit!=='edge'||x<40||x>46);
    const glass=x<0?Math.abs(y+73)<=1:omit!=='overlap'&&Math.abs(y+19)<=1;
    if(edge||glass||Math.abs(y+15)<=1||Math.abs(y+10.5)<=1||omit==='solid'&&y>=-15)
      pixels[(150+y)*width+200+x]=0xff000000;
  }
  if(omit==='gauge')level.structuralWalls![1].widthPct=.4;
  if(omit==='door')level.doors=[line(36,0,52,0)];
  if(omit==='rail')level.rails!.push(line(0,0,75,0));
  if(omit==='side')level.structuralWalls!.shift();
  return {sheet:{width,height,pixels},level,guard,lip,cheek,side,tail};
}

describe('Adjacent balcony and flush glazing',()=>{
  it('keeps the balcony guard, the solid cheek and both openings',()=>{
    const {sheet,level,guard,lip,cheek,side,tail}=balcony();
    const result=recessRails(sheet,level);
    expect(result.structuralWalls).toEqual([side,cheek]);
    expect(result.rails).toEqual([guard,lip,{a:guard.a,b:tail.a}]);
    expect(result.openings).toBe(level.openings);
    expect(recessRails(sheet,result)).toBe(result);
  });
  it.each(['edge','solid','overlap','gauge','door','rail','side'])('preserves disputed edges (%s)',reason=>{
    const {sheet,level}=balcony(reason);
    expect(recessRails(sheet,level)).toBe(level);
  });
});

function tracedJambs(angle=0,omit=''){
  const width=1150,height=560,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const p=(x:number,y:number)=>({x:(400+c*x-s*y)*100/width,y:(200+s*x+c*y)*100/height});
  const local=(q:{x:number;y:number})=>{
    const x=q.x*width/100-400,y=q.y*height/100-200;
    return {x:x*c+y*s,y:y*c-x*s};
  };
  const line=(x:number,y:number,r:number,b:number)=>({a:p(x,y),b:p(r,b)});
  const track=line(166,76,166,52);
  const level:VolumeLevel={id:'unit',label:'',width,height,pins:[],rooms:[],
    footprints:[[p(-2,0),p(320,0),p(320,200),p(-2,200)]],
    rails:[line(320,0,0,0),line(82,12,164,12)],
    sliders:[{...line(82,18,0,18),panels:2},{...line(164,20,318,20),panels:4}],
    structuralWalls:[{...line(0,160,0,0),widthPct:400/width},line(164,12,164,52),line(164,76,164,180),
      line(82,12,82,120),line(82,93,164,93)],
    slidingAccess:[track],thresholds:[{...track}]};
  for(let j=80;j<470;j++)for(let i=310;i<640;i++){
    const x=(i+.5-400)*c+(j+.5-200)*s,y=(j+.5-200)*c-(i+.5-400)*s;
    const corner=y>=0&&y<21&&(Math.abs(x-8)<.65||omit!=='rib'&&Math.abs(x-5.5)<.65);
    const cap=omit!=='cap'&&x>=0&&x<=8.5&&Math.abs(y-21)<.8;
    const side=omit!=='side'&&Math.abs(Math.abs(x-166)-2.7)<.75&&
      (y>=17&&y<=52||y>=76&&y<=180);
    const head=omit!=='head'&&Math.abs(x-166)<3&&Math.abs(y-17)<.8;
    const leaf=y>=52&&y<=76&&Math.abs(x-166)<(omit==='solid'?3:.85);
    if(corner||cap||side||head||leaf)pixels[j*width+i]=corner&&omit==='annotation'?0xff0000ff:0xff000000;
  }
  return {sheet:{width,height,pixels},level,track,line,local};
}

describe('Recess jambs and clear spans',()=>{
  it.each([0,.31,-.23])('cuts the glass at the measured faces, preserving both wall and track axes (%f)',angle=>{
    const {sheet,level,track,local}=tracedJambs(angle);
    const result=recessJambs(sheet,level);
    const [west,head,rear,divider,back,corner]=result.structuralWalls!;
    const [short,wide]=result.sliders!;
    expect(result.structuralWalls).toHaveLength(6);
    expect(local(west.b).x).toBeCloseTo(0);
    expect(local(west.b).y).toBeCloseTo(local(corner.b).y);
    const half=corner.widthPct!*sheet.width/200;
    expect(local(corner.a).x-half).toBeCloseTo(-2);
    expect(local(corner.a).x+half).toBeCloseTo(local(short.b).x);
    expect(Math.abs(local(short.b).x-8)).toBeLessThan(.7);
    expect(Math.abs(local(head.a).y-17)).toBeLessThan(1.2);
    expect(local(wide.a).x).toBeCloseTo(local(head.a).x+head.widthPct!*sheet.width/200);
    expect(head.b).toBe(track.b);
    expect(rear.a).toBe(track.a);
    expect([divider,back]).toEqual(level.structuralWalls!.slice(3));
    expect(result.rails).toBe(level.rails);
    expect(result.thresholds).toBe(level.thresholds);
    expect(result.slidingAccess).toBe(level.slidingAccess);
    expect(level.structuralWalls).toHaveLength(5);
    expect(recessJambs(sheet,result)).toBe(result);
  });
  it.each(['rib','annotation','cap','side','solid','head','door','wall','track','sill','gauge'])(
    'keeps existing geometry when a jamb is unconfirmed or disputed (%s)',reason=>{
      const {sheet,level,line}=tracedJambs(0,reason);
      if(reason==='door')level.doors=[line(166,30,166,48)];
      if(reason==='wall')level.structuralWalls!.push(line(2,10,14,10));
      if(reason==='track')level.slidingAccess!.push(line(0,5,8,5));
      if(reason==='sill')level.thresholds=undefined;
      if(reason==='gauge')level.structuralWalls![1].widthPct=.2;
      expect(recessJambs(sheet,level)).toBe(level);
    });
});
