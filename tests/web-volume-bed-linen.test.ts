import {describe,expect,it} from 'vitest';
import {bedRenderer} from '../vercel-app/app/web/plan-reserve-workspace/volume-bed-linen';
import {bedCamera} from '../vercel-app/app/web/plan-reserve-workspace/volume-bedside-view';
import {prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';
import {material,surfaceTile,surfaceBasis} from '../vercel-app/app/web/plan-reserve-workspace/volume-furniture-materials';

const rect=(x:number,y:number,r:number,b:number)=>[{x,y},{x:r,y},{x:r,y:b},{x,y:b}];
const width=440,height=450;
const render=(span:number,angle=0,detail=true,blue=false)=>{
  const tilt=.79,rise=220,sine=Math.sin(tilt),c=Math.cos(angle),s=Math.sin(angle);
  const rgba=new Uint8ClampedArray(width*height*4),depth=new Float32Array(width*height);
  const bed=bedRenderer({width,height,rgba,depth,detail,blue,tilt,rise,nominalRise:rise,levels:{headboard:.35,headboardBase:.1}});
  const ring=rect(-span/2,-138,span/2,138).map(({x,y})=>({x:220+c*x-s*y,y:266+sine*(s*x+c*y)}));
  bed(ring);
  return {rgba,depth,sine,c,s};
};

describe('Upholstered beds and furniture finishes',()=>{
  it('keeps the quilt, sheet, pillows and upholstered base on the printed bed under rotation',()=>{
    for(const span of [156,249])for(const angle of [0,.5,1.57,3.8])for(const detail of [true,false]){
      const {depth,rgba,sine,c,s}=render(span,angle,detail);
      let visible=0,outside=0,highest=0;
      for(let k=0;k<depth.length;k++){
        if(!rgba[k*4+3])continue;
        const x=k%width+.5-220,y=(Math.floor(k/width)+.5-266+depth[k])/sine;
        if(Math.abs(x*c+y*s)>span/2+.01||Math.abs(y*c-x*s)>138.01)outside++;
        visible++;highest=Math.max(highest,depth[k]);
      }
      expect(visible).toBeGreaterThan(24000);
      expect(outside).toBe(0);
      expect(highest).toBeCloseTo(77,1);
    }
  });
  it('retains the depth profile in blue and keeps the rendered weave deterministic',()=>{
    const a=render(246),b=render(246,0,true,true),next=render(246);
    expect(a.depth.every((z,i)=>z===b.depth[i])).toBe(true);
    expect(a.rgba.every((v,i)=>v===next.rgba[i])).toBe(true);
    const colors=new Set<number>();
    for(let i=3;i<a.rgba.length;i+=4)if(a.rgba[i]){
      colors.add(a.rgba[i-3]*256+a.rgba[i-2]);
    }
    expect(colors.size).toBeGreaterThan(500);
    expect(a.rgba.some((v,i)=>Math.abs(v-b.rgba[i])>36)).toBe(true);
  });
  it('uses only shared material samples and respects the selected finish',()=>{
    const samples=new Set<Int8Array>();
    for(const kind of ['wood','cane','fabric','stone','metal','ceramic','leather'] as const){
      const texture=surfaceTile(kind);
      expect(texture).toBe(surfaceTile(kind));
      expect(texture).toHaveLength(65536);
      samples.add(texture);
      const points=rect(10,20,110,60).map(p=>({...p,z:2}));
      const color=material([188,147,108],kind);
      expect(surfaceBasis(points,color,true,.63,300)?.tile).toBe(texture);
      expect(surfaceBasis(points,[188,147,108],true,.63,300)).toBeUndefined();
      expect(surfaceBasis(points,color,true,.63,10)).toBeUndefined();
    }
    expect(samples.size).toBe(7);
  });
  it('does not draw damaged or off-screen bed symbols or pierce an opaque panel',()=>{
    const rgba=new Uint8ClampedArray(width*height*4);
    const mesh=lightBuffer(width,height,rgba,205,.74,false,true);
    mesh.bed(rect(-50,-90,-10,-20));mesh.bed([]);mesh.bed(rect(10,40,NaN,40));
    expect(rgba.some(Boolean)).toBe(false);
    mesh.wallPanel(rect(90,240,290,320));
    const i=4*(85*width+180),before=rgba.slice(i,i+4);
    mesh.bed(rect(80,72,320,350));
    expect(rgba.slice(i,i+4)).toEqual(before);
  });
  it('limits oversized furniture on large sheets without changing the cut or a known scale',()=>{
    const level:VolumeLevel={id:'a',label:'L',width:1000,height:1000,pins:[],footprints:[rect(5,5,85,85)],
      rooms:[],structuralWalls:[],beds:[rect(24,22,26,25),rect(35,22,37,25)]};
    const camera={yaw:15,elevation:44,zoom:1,dx:0,dy:0};
    const project=(l:VolumeLevel)=>projectVolumes(prepareVolumes([l],l.id),camera,760,590,l.id,!!l.metersPerWidth)[0];
    const f=project(level);
    expect(f.furnitureRise!).toBeLessThan(f.rise*.62);
    expect(f.rise).toBe(project({...level,beds:[]}).rise);
    expect(project({...level,beds:level.beds!.slice(0,1)}).furnitureRise).toBeUndefined();
    expect(project({...level,metersPerWidth:18}).furnitureRise).toBeUndefined();
  });

  it('frames both bedding and headboard from the foot with view offsets',()=>{
    const level:VolumeLevel={id:'a',label:'L',width:1000,height:1000,pins:[],footprints:[rect(5,5,85,85)],
      rooms:[{kind:'room',id:'s',x:25,y:23,label:'Bedroom',polygon:rect(20,20,60,55)}],
      structuralWalls:[{a:{x:20,y:20},b:{x:60,y:20}}],beds:[rect(24,22,44,47)]};
    const target={id:'a',kind:'beds' as const,index:0};
    for(let i=0;i<4;i++){
      const q=level.beds![0];q.push(q.shift()!);
      const model=prepareVolumes([level],level.id);
      for(const [w,h] of [[320,550],[850,590]]){
        const view=bedCamera(model,target,w,h,false,15,26)!;
        const f=projectVolumes(model,{...view,yaw:view.yaw+15,elevation:view.elevation+26},w,h,level.id,false,false,target)[0];
        expect(f.beds[0][0].y).toBeLessThan(f.beds[0][3].y);
        expect(f.beds[0].every(p=>p.x>0&&p.x<w&&p.y>.416*f.rise&&p.y<h)).toBe(true);
      }
    }
  });
});
