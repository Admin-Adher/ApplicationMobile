import {describe,expect,it} from 'vitest';
import {connectedPassages,connectingDoors,connectionChecks,joinDoorReturns} from '../vercel-app/app/web/plan-reserve-workspace/volume-connecting';
import {openDoors,passageJambs} from '../vercel-app/app/web/plan-reserve-workspace/volume-doors';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type { VolumeLevel } from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function drawing(angle:number,mark:(x:number,y:number)=>boolean){
  const width=2000,height=300,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(195.5+c*x-s*y)*100/width,y:(142.5+s*x+c*y)*100/height});
  const line=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  for(let i=-100;i<=100;i++)for(let j=-100;j<=100;j++)
    if(mark(i*c+j*s,j*c-i*s))pixels[(142+j)*width+i+195]=0xff171717;
  const level:VolumeLevel={id:'a',label:'L',width,height,rooms:[],pins:[],
    footprints:[[point(-70,-70),point(95,-70),point(95,85),point(-70,85)]]};
  return {sheet:{width,height,pixels},line,point,level};
}

function lobby(angle=0,omit=''){
  const w=42,h=31,r=22;
  const {sheet,point,line,level}=drawing(angle,(x,y)=>{
    if(Math.abs(x-w/2)<=w/2&&Math.min(Math.abs(y),Math.abs(y-h))<=1.4)return true;
    if(omit==='filled'&&x>=-18&&x<0&&y>=0&&y<=h)return true;
    if(omit==='solid'&&Math.abs(x-2)<5&&y>=0&&y<=h)return true;
    if(omit==='barrier'&&Math.abs(x-w/2)<2&&y>=0&&y<=h)return true;
    for(const mirror of [false,true]){
      const u=(mirror?w-x:x)-3,v=(mirror?h-y:y)-4;
      if(u>=0&&u<=r&&Math.abs(v)<.8&&(!mirror||omit!=='leaf'))return true;
      if(Math.abs(u)<1.2&&v>=0&&v<=r&&(!mirror||omit!=='sill'))return true;
      if(u>=0&&v>=0&&Math.abs(Math.hypot(u,v)-r)<.8&&(!mirror||omit!=='arc'))return true;
    }
    return false;
  });
  const a=line(0,-29,0,61),b=line(w,-29,w,61);
  const caps=[line(0,0,w,0),line(0,h,w,h)];
  const walls=[a,b,...caps];
  return {sheet,a,b,caps,walls,point,line,level:{...level,structuralWalls:walls}};
}

describe('Opposite doors of a connecting lobby',()=>{
  it('rechecks every veto, obstruction and shifted return when reusing the printed arcs',()=>{
    const {sheet,walls,line,a,b,caps}=lobby(.31);
    const check=connectionChecks(sheet),accept=()=>true;
    expect(check(walls,accept).size).toBe(2);
    expect(check(walls,()=>false).size).toBe(0);
    for(const next of [[...walls,line(21,-30,21,60)],[...walls,a],[a,...caps],
      [a,b,caps[0],line(0,27,42,27)],[...walls].reverse(),walls]){
      expect(check(next,accept)).toEqual(connectingDoors(sheet,next,accept));
    }
    const other=lobby(.31,'arc');
    expect(connectionChecks(other.sheet)(walls,accept).size).toBe(0);
  });

  it.each([0,.31,-.42,Math.PI/2])('locates the two sills and keeps both transverse returns at angle %s',angle=>{
    const {sheet,walls,level,caps}=lobby(angle);
    for(const segments of [walls,walls.slice().reverse().map(({a,b})=>({a:b,b:a}))]){
      const cuts=connectingDoors(sheet,segments,()=>true);
      expect(cuts.size).toBe(2);
      for(const [wall,spans] of cuts){
        expect(segments).toContain(wall);
        expect(spans).toHaveLength(1);
        expect(Math.abs((spans[0].hi-spans[0].lo)*90-22)).toBeLessThan(3);
      }
    }
    const result=auditVolume(sheet,level);
    for(const cap of caps)expect(result.level.structuralWalls).toContain(cap);
    expect(result.level.doors).toHaveLength(2);
    expect(auditVolume(sheet,result.level).report.repaired).toBe(0);
    expect(auditVolume(sheet,level,{watch:['door']}).level).toBe(level);
  });

  it.each(['arc','sill','leaf','filled','solid','barrier'])('leaves ambiguous lobbies intact (%s)',omit=>{
    const {sheet,walls}=lobby(0,omit);
    expect(connectingDoors(sheet,walls,()=>true).size).toBe(0);
  });

  it('requires clear floor on both sides and never cuts a central divider',()=>{
    const {sheet,line,walls,a,b,caps}=lobby();
    expect(connectingDoors(sheet,walls,gap=>gap.a.x<=a.a.x).size).toBe(0);
    expect(connectingDoors(sheet,[a,b,caps[0]],()=>true).size).toBe(0);
    expect(connectingDoors(sheet,[...walls,line(21,-30,21,60)],()=>true).size).toBe(0);
    expect(connectingDoors(sheet,[b,...caps,line(0,7,0,18)],()=>true).size).toBe(0);
    expect(connectingDoors(sheet,[...walls,a],()=>true).size).toBe(0);
    expect(connectingDoors(sheet,[a,...caps],()=>true).size).toBe(1);
  });

  it('only reports an original gap if both sills are finally open',()=>{
    const {sheet,a,b,caps,line}=lobby();
    const initial=[b,...caps];
    const gaps=connectedPassages(sheet,initial,caps,[],()=>true);
    expect(gaps).toHaveLength(1);
    expect(gaps[0].a.x).toBeCloseTo(a.a.x);
    expect(gaps[0].b.y).toBeGreaterThan(gaps[0].a.y);
    expect(connectedPassages(sheet,initial,caps,gaps,()=>true)).toEqual([]);
    expect(connectedPassages(sheet,initial,caps,[],()=>false)).toEqual([]);
    for(const block of [a,b,line(-5,12,8,17),line(31,11,45,20)]){
      expect(connectedPassages(sheet,initial,[...caps,block],[],()=>true)).toEqual([]);
    }
    expect(connectedPassages(sheet,[a,...initial],caps,[],()=>true)).toEqual([]);
  });

  it('reports both hinge positions only after both sides have passed the veto',()=>{
    const {sheet,walls}=lobby();
    let pairs=0;
    const accepted=connectingDoors(sheet,walls,()=>true,(a,b)=>{
      pairs++;
      expect(a.a.y).toBeLessThan(a.b.y);
      expect(b.a.y).toBeGreaterThan(b.b.y);
    });
    expect(accepted.size).toBe(2);
    expect(pairs).toBe(1);
    connectingDoors(sheet,walls,()=>false,()=>pairs++);
    expect(pairs).toBe(1);
  });
});

function recessed(mode='',angle=0){
  const {sheet,line}=drawing(angle,(x,y)=>{
    if(x>=-5&&x<=29&&(Math.abs(y)<.82||Math.abs(y-3)<.82))return true;
    if(x>=-5&&x<=-2&&Math.abs(y)<9||x>=25&&x<=29&&Math.abs(y)<9)return true;
    if(mode!=='leaf'&&Math.abs(x)<.82&&y>=0&&y<=26)return true;
    return mode!=='arc'&&x>=0&&y>=3&&Math.abs(Math.hypot(x,y-3)-23)<.81;
  });
  const walls=[line(-43,-4,-4,-4),line(28,-4,68,-4),line(-4,-4,-4,51),line(28,-4,28,51)];
  return {sheet,line,walls};
}

describe('Already open recess',()=>{
  it.each([0,.29,Math.PI/2])('annotates the existing opening once at angle %s',angle=>{
    const {sheet,walls}=recessed('',angle);
    const gaps=openDoors(sheet,walls);
    expect(gaps).toHaveLength(1);
    expect(walls).toHaveLength(4);
  });
  it.each(['arc','leaf'])('requires the %s on a recessed entrance',mode=>{
    const {sheet,walls}=recessed(mode);
    expect(openDoors(sheet,walls)).toHaveLength(0);
  });
  it('rejects a solid partition across the opening',()=>{
    const {sheet,line,walls}=recessed();
    expect(openDoors(sheet,[...walls,line(-4,0,28,0)])).toHaveLength(0);
  });
});

describe('Frame details outside the clear passage',()=>{
  function frame(angle=0,mode=''){
    const {sheet,point,line}=drawing(angle,(x,y)=>{
      if(mode==='missing'&&Math.abs(x+2)<1)return false;
      return x>=-6&&x<=31&&Math.abs(y)<(mode==='line'?.6:3);
    });
    const gap=line(0,0,24,0),walls=[line(-4,37,-4,-1),line(28,-2,28,40)];
    return {sheet,point,line,gap,walls};
  }
  it.each([0,.37,Math.PI/2])('joins the frame to both returns without widening the gap at %s',angle=>{
    const {sheet,point,line,gap,walls}=frame(angle);
    for(const door of [gap,{a:gap.b,b:gap.a}]){
      const jambs=passageJambs(sheet,[door],walls);
      expect(jambs).toHaveLength(2);
      for(const jamb of jambs){
        const target=point(jamb.a===gap.a?-4:28,0);
        expect(jamb.b.x).toBeCloseTo(target.x);
        expect(jamb.b.y).toBeCloseTo(target.y);
      }
    }
    expect(gap).toEqual(line(0,0,24,0));
    expect(walls).toEqual([line(-4,37,-4,-1),line(28,-2,28,40)]);
  });
  it('skips missing strokes, an isolated hairline and already touching ends',()=>{
    const {sheet,line,gap,walls}=frame();
    expect(passageJambs(sheet,[gap],[line(0,0,0,32),walls[1]])).toHaveLength(1);
    expect(passageJambs(frame(0,'line').sheet,[gap],walls)).toEqual([]);
    const one=passageJambs(frame(0,'missing').sheet,[gap],walls);
    expect(one).toHaveLength(1);
    expect(one[0].a).toEqual(gap.b);
  });
  it('rejects uncertain supports, overlapping openings and barriers',()=>{
    const {sheet,line,gap,walls}=frame();
    for(const extra of [line(0,0,0,36),line(10,0,10,45),line(-2,-3,-5,25),line(-8,0,-1,0)])
      expect(passageJambs(sheet,[gap],[...walls,extra])).toEqual([]);
    for(const other of [line(-1,-18,-1,3),gap])expect(passageJambs(sheet,[gap,other],walls)).toEqual([]);
    expect(passageJambs(sheet,[gap],[walls[1]])).toEqual([]);
    expect(passageJambs(sheet,[gap],[line(-21,0,-21,32),walls[1]])).toEqual([]);
  });
});

describe('Floor traces in a connecting lobby',()=>{
  function arcTrace({point}:ReturnType<typeof lobby>){
    const arc=Array.from({length:10},(_,i)=>Math.PI*(9-i)/18);
    return [point(4,5),...arc.map(t=>point(4+17*Math.cos(t),5+17*Math.sin(t)))];
  }
  it.each([0,.31,-.42])('removes only the negative quarter disc between two verified doors at %s',angle=>{
    const f=lobby(angle),{level,sheet,point}=f;
    const remote=[point(-59,0),point(-59,22),point(-37,22),point(-37,0)];
    const original=[...level.footprints!,arcTrace(f),remote];
    const input={...level,footprints:original};
    const out=auditVolume(sheet,input);
    expect(out.level.footprints).toEqual([...level.footprints!,remote]);
    expect(out.level.doors).toHaveLength(2);
    expect(out.report.issues).toContainEqual({kind:'slab',status:'corrected',count:1});
    expect(original).toHaveLength(3);
    expect(auditVolume(sheet,out.level).report.repaired).toBe(0);
    for(const options of [{conservative:true},{watch:['slab'] as const},{watch:['door'] as const}])
      expect(auditVolume(sheet,input,options).level.footprints).toEqual(original);
  });
  it('keeps courtyards, detached islands, nested shapes, lone arcs and rejected stairs',()=>{
    for(const mode of ['rectangle','reverse','nested','arc','stairs','offset']){
      const f=lobby(0,mode),{point,sheet,level}=f;
      const voids=[arcTrace(f)];
      if(mode==='rectangle')voids[0]=[point(3,5),point(3,24),point(22,24),point(22,5)];
      if(mode==='reverse')voids[0].reverse();
      if(mode==='nested')voids.push([point(6,7),point(9,7),point(9,10),point(6,10)]);
      if(mode==='stairs')level.stairs=[[point(38,10),point(62,10),point(62,20),point(38,20)]];
      if(mode==='offset')voids[0]=voids[0].map(p=>({...p,x:p.x-1.6}));
      const footprints=[...level.footprints!,...voids];
      expect(auditVolume(sheet,{...level,footprints}).level.footprints,mode).toEqual(footprints);
    }
  });
});

describe('Duplicate returns behind a connecting door',()=>{
  function threshold(angle:number,mode=''){
    const {sheet,point,line}=drawing(angle,(x,y)=>{
      if(x<0||x>22)return mode!=='isolated'&&y>-.4&&y<2.6;
      if(mode==='filled')return y>-.4&&y<2.6;
      return Math.abs(y)<.45||mode!=='missing'&&Math.abs(y-2)<.45;
    });
    const door=line(0,0,22,0);
    const walls=[line(0,0,-4,0),line(22,0,27,0),line(-39,1,.75,1),line(22,2,56,2),
      line(-4,-41,-4,0),line(27,2,27,-41)];
    return {sheet,door,point,line,walls};
  }
  it.each([0,Math.PI/2,Math.PI])('joins both ends to the same threshold at %s',angle=>{
    const {sheet,door,point,walls}=threshold(angle);
    const old=JSON.stringify(walls);
    for(const gap of [door,{a:door.b,b:door.a}]){
      const fix=joinDoorReturns(sheet,walls,[gap],[],()=>true);
      expect(fix.walls).toHaveLength(4);
      expect(fix.doors).toHaveLength(1);
      expect(fix.walls[0].b.x).toBeCloseTo(point(0,1).x);
      expect(fix.walls[0].b.y).toBeCloseTo(point(0,1).y);
      expect(fix.walls[1].a.x).toBeCloseTo(point(22,1).x);
      expect(fix.walls[1].a.y).toBeCloseTo(point(22,1).y);
      expect([fix.walls[0].b,fix.walls[1].a]).toContain(fix.doors[0].a);
      expect([fix.walls[0].b,fix.walls[1].a]).toContain(fix.doors[0].b);
      expect(fix.walls[2].a).toBe(walls[4].a);
      expect(fix.walls[3].b).toBe(walls[5].b);
      expect(joinDoorReturns(sheet,fix.walls,fix.doors,[],()=>true).walls).toBe(fix.walls);
    }
    expect(JSON.stringify(walls)).toBe(old);
  });
  it.each(['filled','missing','isolated'])('requires the two printed edges and the free channel (%s)',mode=>{
    const {sheet,door,walls}=threshold(0,mode);
    expect(joinDoorReturns(sheet,walls,[door],[],()=>true).walls).toBe(walls);
  });
  it('respects protected doors, crossing walls, unmatched ends and floor vetoes',()=>{
    const {sheet,door,walls,line}=threshold(0);
    for(const fixed of [[door],[line(11,-12,11,4)]]){
      expect(joinDoorReturns(sheet,walls,[door],fixed,()=>true).walls).toBe(walls);
    }
    for(const list of [walls.slice(1),[...walls,line(11,-14,11,2)],
      [...walls.slice(0,3),line(22,5,45,5),...walls.slice(4)],
      [...walls.slice(0,3),line(22,-2,45,-2),...walls.slice(4)]]){
      expect(joinDoorReturns(sheet,list,[door],[],()=>true).walls).toBe(list);
    }
    expect(joinDoorReturns(sheet,walls,[door],[],g=>g===door).walls).toBe(walls);
  });
});
