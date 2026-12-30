import { describe, expect, it } from 'vitest';
import { lightBuffer, panContact } from '../vercel-app/app/web/plan-reserve-workspace/volume-light';
import { prepareVolumes, projectVolumes, initialCamera, type VolumeLevel } from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import { traceVolumeWalls } from '../vercel-app/app/web/plan-reserve-workspace/volume-walls';

const width=100,height=100;
function target(blue=false){
  const pixels=new Uint8ClampedArray(width*height*4);
  const buffer=lightBuffer(width,height,pixels,24,Math.PI/4,blue,true);
  return {pixels,buffer,color:(x:number,y:number)=>[...pixels.slice(4*(y*width+x),4*(y*width+x+1))]};
}

describe('Depth-tested section rendering',()=>{
  it('resolves a crossing by depth, independent of painter order',()=>{
    function run(reverse:boolean) {
      const t=target();
      const near=()=>t.buffer.strip({x:15,y:60},{x:85,y:60},6);
      const far=()=>t.buffer.strip({x:30,y:46},{x:70,y:46},4,0,1,[180,120,100]);
      if(reverse){near();far();}else{far();near();}
      t.buffer.finish();return t;
    }
    const a=run(false),b=run(true);
    expect(a.color(50,41)).toEqual(b.color(50,41));
    expect(a.color(50,41)[2]).toBeGreaterThan(170);
    expect(a.color(50,27)[2]).toBeLessThan(110);
    expect(a.color(50,75)[3]).toBe(0);
  });
  it('opens a gap between segments and only draws glass on explicit request',()=>{
    const t=target(true);
    t.buffer.strip({x:0,y:55},{x:31,y:55},6);
    t.buffer.strip({x:61,y:55},{x:99,y:55},6);
    expect(t.color(42,40)[3]).toBe(0);
    t.buffer.opening({x:31,y:55},{x:61,y:55},6);
    expect(t.color(42,40)[3]).toBe(255);
    expect(t.color(42,40)[2]).toBeGreaterThan(t.color(42,40)[0]);
  });
  it('keeps furniture behind walls and clips offscreen faces',()=>{
    const t=target();
    t.buffer.bed([{x:24,y:15},{x:74,y:15},{x:74,y:54},{x:24,y:54}]);
    expect(t.color(40,38)[3]).toEqual(255);
    t.buffer.strip({x:-5000,y:59},{x:5000,y:59},4);
    t.buffer.finish();
    expect(t.color(40,38)).toEqual(t.color(95,38));
    expect(t.color(0,92)[3]).toBe(0);
  });
  it('projects symbols with the same sheet registration, without changing room geometry',()=>{
    const rect=[{x:10,y:15},{x:35,y:15},{x:35,y:55},{x:10,y:55}];
    const level:VolumeLevel={id:'a',label:'1',width:200,height:100,rooms:[],pins:[],offset:{x:1,y:3},
      footprints:[rect],structuralWalls:[],beds:[rect,[],[...rect,{x:6,y:NaN}]],stairs:[rect],
      openings:[{a:rect[0],b:rect[1]},{a:rect[0],b:rect[0]}]};
    const floors=prepareVolumes([level],'a');
    for(const yaw of [-75,7,130]){
      const [f]=projectVolumes(floors,{...initialCamera,yaw},480,400,'a',false);
      expect(f.beds).toEqual(f.footprints);expect(f.stairs).toEqual(f.footprints);
      expect(f.openings).toEqual([{a:f.footprints[0][0],b:f.footprints[0][1]}]);
      expect(f.walls).toHaveLength(0);expect(f.rooms).toHaveLength(0);
    }
  });
  it('does not turn short crossed hatching into diagonal partitions',()=>{
    const w=1000,h=200,pixels=new Uint32Array(w*h).fill(0xffffffff);
    for(let i=0;i<21;i++){
      pixels.fill(0,w*(i+50)+200+i,w*(i+50)+204+i);
      pixels.fill(0,w*(i+50)+220-i,w*(i+50)+224-i);
    }
    pixels.fill(0,42*w,46*w);
    const line=traceVolumeWalls({width:w,height:h,pixels},[[{x:0,y:0},{x:100,y:0},{x:100,y:96},{x:0,y:96}]]);
    expect(line.length).toBeGreaterThan(0);
    expect(line.every(l=>l.a.y===l.b.y)).toBe(true);
  });
});

describe('Measured stair flights',()=>{
  const flight=[{x:36,y:20},{x:58,y:20},{x:58,y:77},{x:36,y:77}];
  it('uses the numbered end of the run and retains tread edges in the depth buffer',()=>{
    const a=target(),b=target();
    a.buffer.stair(flight,12,1);
    b.buffer.stair(flight,12,-1);
    expect(a.color(46,8)[3]).toBe(0);
    expect(b.color(46,8)[3]).toBe(255);
    // The projected noses can coincide at individual rows. Compare
    // the whole tread profile, not a single symmetric crossing.
    const profile=(buffer:ReturnType<typeof target>)=>Array.from({length:34},(_,i)=>buffer.color(46,i+20)[0]);
    expect(profile(a)).not.toEqual(profile(b));
    expect(new Set(profile(a)).size).toBeGreaterThan(1);
    expect(a.color(15,35)[3]).toBe(0);
    const ignored=target();
    for(const n of [0,1,1.2,NaN,500])ignored.buffer.stair(flight,n,1);
    expect(ignored.pixels.some(Boolean)).toBe(false);
  });
  it('keeps projected direction and step counts on the correct stair after dropping a malformed symbol',()=>{
    const level:VolumeLevel={id:'a',label:'L',width:200,height:100,rooms:[],pins:[],
      footprints:[flight],structuralWalls:[],stairs:[[],flight],stairRuns:[{steps:12,ascent:1},{steps:18,ascent:-1}]};
    const floors=prepareVolumes([level],'a');
    for(const yaw of [-90,0,120]){
      const [f]=projectVolumes(floors,{...initialCamera,yaw},640,420,'a',false);
      expect(f.stairs).toEqual(f.footprints);
      expect(f.stairRuns).toEqual([{steps:18,ascent:-1}]);
    }
    expect(prepareVolumes([{...level,stairRuns:[]}],'a')[0].stairRuns).toEqual([undefined]);
  });
});

describe('Terrace furniture',()=>{
  it('only projects symbols on the slab and preserves courtyard openings',()=>{
    const rect=(x:number,y:number,d:number)=>[{x,y},{x:x+d,y},{x:x+d,y:y+d},{x,y:y+d}];
    const visible=rect(10,10,8),voidItem=rect(33,33,8),outside=rect(90,90,7);
    const level:VolumeLevel={id:'a',label:'L',width:200,height:100,rooms:[],pins:[],
      footprints:[rect(5,5,80),rect(30,30,20)],structuralWalls:[],tables:[visible,voidItem],loungers:[visible,outside]};
    const [f]=projectVolumes(prepareVolumes([level],'a'),initialCamera,800,400,'a',false);
    expect(f.tables).toHaveLength(1);
    expect(f.loungers).toEqual(f.tables);
    const t=target();
    t.buffer.roundTable(rect(24,24,16));
    t.buffer.lounger(rect(61,62,18));
    expect(t.color(32,28)[3]).toBe(255);
    expect(t.color(69,68)[3]).toBe(255);
    expect(t.color(50,50)[3]).toBe(0);
  });
});

describe('Bathroom fixtures',()=>{
  it.each([-1,1])('casts a curved foot and a separate tank on the correct side of the partition, sign %i',sign=>{
    const at=(u:number,v:number)=>({x:100+sign*(v*60+u*5),y:25+u*22-v*6});
    const outline=[at(0,0),at(1,0),at(1,1),at(0,1)];
    const [foot,cistern]=panContact(outline,true);
    expect(foot.length).toBeGreaterThan(12);
    expect(cistern).toHaveLength(4);
    const span=(ring:typeof foot)=>ring.map(p=>(p.x-100)*sign);
    expect(Math.max(...span(cistern))).toBeLessThan(Math.min(...span(foot)));
    expect(Math.min(...span(cistern))).toBeGreaterThan(0);
    expect(Math.max(...span(foot))).toBeLessThan(60);
    expect(panContact(outline,false)).toHaveLength(1);
  });
  it.each(['baths','basins','toilets','bidets'] as const)('shows a recessed bowl and respects the measured width for %s',kind=>{
    const t=target();
    t.buffer.fixture([{x:25,y:24},{x:75,y:24},{x:75,y:80},{x:25,y:80}],kind);
    expect(t.color(50,53)[3]).toBe(255);
    expect(t.color(50,53)[2]).toBeGreaterThan(t.color(50,53)[0]);
    expect(t.color(22,53)[3]).toBe(0);
    expect(t.color(78,53)[3]).toBe(0);
    t.buffer.strip({x:10,y:63},{x:90,y:63},6);
    expect(t.color(50,53)[0]).toBeGreaterThan(170);
  });
});

describe('Interior seating rendering',()=>{
  const shape=[{x:22,y:28},{x:78,y:28},{x:78,y:70},{x:22,y:70}];
  it.each(['sofas','armchairs','lowTables'] as const)('renders raised %s within the measured bounds and behind partitions',kind=>{
    const t=target();
    t.buffer.livingPiece(shape,kind);
    expect(t.color(50,45)[3]).toBe(255);
    expect(t.color(15,45)[3]).toBe(0);
    expect(t.color(85,45)[3]).toBe(0);
    t.buffer.strip({x:1,y:59},{x:99,y:59},4);
    expect(t.color(50,45)).toEqual(t.color(15,45));
  });
  it('distinguishes a rounded chair from a sofa and keeps the selected floor tint',()=>{
    const sofa=target(),chair=target(),highlight=target(true);
    sofa.buffer.livingPiece(shape,'sofas');
    chair.buffer.livingPiece(shape,'armchairs');
    highlight.buffer.livingPiece(shape,'sofas');
    expect(chair.color(24,28)[3]).toBe(0);
    expect(sofa.color(24,28)[3]).toBe(255);
    expect(sofa.color(50,49)[0]).toBeGreaterThan(sofa.color(50,49)[2]);
    expect(highlight.color(50,49)[0]).toBeLessThan(highlight.color(50,49)[2]);
  });
});
