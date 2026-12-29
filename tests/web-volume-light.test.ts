import { describe, expect, it } from 'vitest';
import { lightBuffer } from '../vercel-app/app/web/plan-reserve-workspace/volume-light';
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
