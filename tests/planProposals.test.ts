import {describe,expect,it} from 'vitest';
import {additionalEnclosures} from '../lib/copilot/plan-proposals';
import {inside} from '../lib/copilot/plan-extract-raster';

function image(width=600,height=400){
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  function stroke(x:number,y:number,a:number,b:number,grey:number){
    for(let i=y;i<=b;i++)pixels.fill(0xff000000+grey*0x010101,i*width+x,i*width+a+1);
  }
  function frame(x:number,y:number,a:number,b:number,grey=0){
    for(const d of [0,3]){
      stroke(x+d,y+d,a-d,y+d,grey);stroke(x+d,b-d,a-d,b-d,grey);
      stroke(x+d,y+d,x+d,b-d,grey);stroke(a-d,y+d,a-d,b-d,grey);
    }
  }
  return {sheet:{width,height,pixels},frame,stroke};
}

describe('Additional room candidates from page pixels',()=>{
  it('finds separated enclosures of different ink densities without mutating the raster',()=>{
    const {sheet,frame}=image();
    frame(60,40,180,180);frame(240,110,400,260,175);
    const original=sheet.pixels.slice();
    const polys=additionalEnclosures(sheet).map(t=>t.poly);
    expect(polys.filter(p=>inside({x:20,y:25},p))).toHaveLength(1);
    expect(polys.filter(p=>inside({x:52,y:44},p))).toHaveLength(1);
    expect(polys.every(p=>p.length>=4&&p.length<=32&&p.every(q=>q.x>0&&q.x<100&&q.y>0&&q.y<100))).toBe(true);
    expect(sheet.pixels.every((p,i)=>original[i]===p)).toBe(true);
  });
  it('does not close unbounded spans or process malformed page dimensions',()=>{
    const {sheet,stroke}=image();
    stroke(100,50,299,52,10);stroke(100,50,102,220,10);stroke(297,50,299,220,10);
    expect(additionalEnclosures(sheet)).toEqual([]);
    expect(additionalEnclosures({...sheet,height:401})).toEqual([]);
    expect(additionalEnclosures({...sheet,width:Infinity})).toEqual([]);
  });
  it('limits the number of provisional cells even on a dense grid',()=>{
    const {sheet,frame}=image();
    for(let y=20;y<355;y+=20)for(let x=28;x<550;x+=20)frame(x,y,x+20,y+20);
    const found=additionalEnclosures(sheet).map(t=>t.poly);
    expect(found.length).toBeGreaterThan(0);
    expect(found.length).toBeLessThanOrEqual(200);
    expect(new Set(found.map(p=>JSON.stringify(p))).size).toBe(found.length);
  });
  it('projects oblique walls back into page percentages',()=>{
    const {sheet}=image();
    const {width:w,height:h,pixels}=sheet;
    const theta=Math.PI/12,u=Math.cos(theta),v=Math.sin(theta);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const dx=x-250,dy=y-180;
      const edge=Math.max(Math.abs(u*dx+v*dy)-90,Math.abs(-v*dx+u*dy)-60);
      if(Math.abs(edge)<1.2||Math.abs(edge-4)<1.2)pixels[y*w+x]=0xff000000;
    }
    const found=additionalEnclosures(sheet).map(t=>t.poly);
    const room=found.find(poly=>inside({x:250*100/w,y:180*100/h},poly));
    expect(room).toBeDefined();
    expect(room!.some((a,i)=>{
      const b=room![(i+1)%room!.length];
      return Math.abs(a.x-b.x)>2 && Math.abs(a.y-b.y)>2;
    })).toBe(true);
  });
});
