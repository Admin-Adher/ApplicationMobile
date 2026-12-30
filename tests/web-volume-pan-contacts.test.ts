import {describe,expect,it} from 'vitest';
import {seatPans} from '../vercel-app/app/web/plan-reserve-workspace/volume-pan-contacts';
import {initialCamera,prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {panContact,wallGauge} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

function bathroom(angle=0,offset=2.8,wc=true) {
  const width=2000,height=500,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const u=Math.cos(angle),v=Math.sin(angle);
  const p=(s:number,t:number)=>({x:(400.5+u*s-v*t)*100/width,y:(200.5+v*s+u*t)*100/height});
  const line=(s:number,t:number,e:number,f:number)=>({a:p(s,t),b:p(e,f)});
  const rect=(s:number,t:number,e:number,f:number)=>[p(s,t),p(e,t),p(e,f),p(s,f)];
  const box=rect(-4,offset,4,offset+12);
  const level:VolumeLevel={id:'a',label:'Floor',width,height,rooms:[],pins:[],metersPerWidth:90,
    footprints:[rect(-34,-35,34,32)],structuralWalls:[line(-24,0,24,0)],
    toilets:wc?[box]:[],bidets:wc?[]:[box]};
  for(let i=340;i<460;i++)for(let j=145;j<255;j++){
    const across=(i-400)*u+(j-200)*v,along=-(i-400)*v+(j-200)*u;
    if(Math.abs(across)<24&&Math.abs(along)<1.1)pixels[j*width+i]=0xff141414;
  }
  return {sheet:{width,height,pixels},level,box,line,rect};
}

describe('WC cisterns and bidets against measured backing',()=>{
  it.each([[0,2.8,true],[.58,-.15,true],[-.41,2.5,false],[1.75,1.35,true]] as const)(
    'retains the nose, width and wall when seating a pan at angle %s, offset %s, WC %s',(angle,offset,wc)=>{
      const {sheet,level,box}=bathroom(angle,offset,wc);
      const before=JSON.stringify(level);
      const result=seatPans(sheet,level)!;
      expect(result.changed).toHaveLength(1);
      const fitted={...level,toilets:result.toilets,bidets:result.bidets};
      const q=result.changed[0];
      const nose=(quad:typeof q,key:'x'|'y')=>{
        const [a,b,c,d]=quad.map(p=>p[key]),lip=wc?.995:.99;
        return ((a+b)*(1-lip)+(c+d)*lip)/2;
      };
      for(const key of ['x','y'] as const)expect(nose(q,key)).toBeCloseTo(nose(box,key),8);
      expect(Math.hypot((q[1].x-q[0].x)*20,(q[1].y-q[0].y)*5)).toBeCloseTo(8,8);
      expect(JSON.stringify(level)).toBe(before);
      expect(seatPans(sheet,fitted)).toBeUndefined();
      const floors=prepareVolumes([{...fitted,ceilingMeters:3.8}],'a');
      for(const yaw of [-63,0,108])for(const zoom of [2,8,16]){
        const [f]=projectVolumes(floors,{...initialCamera,yaw,zoom},720,420,'a',true);
        const {a,b}=f.walls[0],sin=Math.sin(f.tilt);
        const dx=b.x-a.x,dy=(b.y-a.y)/sin;
        const [l,r,,d]=f.bidets[0]??f.toilets[0];
        const rear=wc?panContact(f.toilets[0],true)[1].slice(0,2):
          [{x:(l.x+r.x)/2+(d.x-l.x)*.01,y:(l.y+r.y)/2+(d.y-l.y)*.01}];
        for(const p of rear){
          const across=Math.abs((p.y-a.y)*dx/sin-(p.x-a.x)*dy)/Math.hypot(dx,dy);
          expect(across).toBeCloseTo(wallGauge(f.nominalRise,f.tilt)*.5,6);
        }
      }
    });

  it('refuses unsupported or ambiguous walls, solid hatching and distant fixtures',()=>{
    const {sheet,level,line}=bathroom();
    expect(seatPans(sheet,{...level,metersPerWidth:undefined})).toBeUndefined();
    expect(seatPans(sheet,{...level,structuralWalls:[line(-8,0,6,0)]})).toBeUndefined();
    expect(seatPans(sheet,{...level,structuralWalls:[...level.structuralWalls!,line(-25,.3,25,.3)]})).toBeUndefined();
    expect(seatPans(sheet,bathroom(0,6).level)).toBeUndefined();
    sheet.pixels.fill(0xffffffff);
    expect(seatPans(sheet,level)).toBeUndefined();
    sheet.pixels.fill(0xff000000);
    expect(seatPans(sheet,level)).toBeUndefined();
  });

  it('does not disturb a crossing doorway, furniture, sanitary fixtures or a small slab hole',()=>{
    const {level,sheet,line,rect}=bathroom(.4);
    for(const key of ['doors','passages','jambs','halls','sliders','posts','rails','panelTracks'])
      expect(seatPans(sheet,{...level,[key]:[line(-20,2,20,2)]})).toBeUndefined();
    const blocker=rect(-1,2,1,2.3);
    for(const key of ['basins','stairs','baths','wardrobes','serviceCounters'])
      expect(seatPans(sheet,{...level,[key]:[blocker]})).toBeUndefined();
    expect(seatPans(sheet,{...level,footprints:[...level.footprints!,blocker]})).toBeUndefined();
  });
});
