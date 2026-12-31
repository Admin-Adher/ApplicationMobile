import {describe,expect,it} from 'vitest';
import {bedsideRenderer,bedsideUnits} from '../vercel-app/app/web/plan-reserve-workspace/volume-bedside-mesh';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

const rect=(x:number,y:number,r:number,b:number)=>[{x,y},{x:r,y},{x:r,y:b},{x,y:b}];
const top=rect(30,130,390,180).reverse();
const left=rect(40,130,120,176),right=rect(300,130,380,176);

describe('Bedside joinery',()=>{
  it('associates by geometry, carries the drawer end through projection and never spans two bases',()=>{
    const spare=rect(30,200,110,250);
    const units=bedsideUnits([spare,right],[top]);
    expect(units).toHaveLength(2);
    expect(units[0].ring).toEqual(spare.slice().reverse());
    expect(units[1].ring).toBe(top);
    expect(units[1].drawer).toBeGreaterThan(.8);
    expect(bedsideUnits([left],[top])[0].drawer).toBeLessThan(.2);
    const transform=(q:typeof top)=>q.map(({x,y})=>({x:2*x-y+70,y:(x+2*y)*.43}));
    const rotated=bedsideUnits([transform(right)],[transform(top)])[0];
    expect(rotated.drawer).toBeCloseTo(units[1].drawer);
    expect(rotated.span).toBeCloseTo(units[1].span);
    expect(bedsideUnits([left,right],[top]).map(u=>u.span)).toEqual([1,1]);
    expect(bedsideUnits([left],[top,top])[0].span).toBe(1);
  });

  it('keeps rails, hardware and the top inside the symbol in both directions and at both detail levels',()=>{
    for(const detail of [false,true])for(const base of [left,right]){
      let panels=0,highest=0,pulls=0,plinth=false,shelf=false;
      const draw=bedsideRenderer({sine:.5,rise:250,top:.2,width:420,height:230,blue:false,detail,stone:[225,215,201],
        quadAt:([a,b,,d],u,v)=>({x:a.x+u*(b.x-a.x),y:a.y+v*(d.y-a.y)}),
        panel:(q,z,h)=>{
          panels++;
          expect(q.every(p=>p.x>=30&&p.x<=390&&p.y>=130&&p.y<=180)).toBe(true);
          highest=Math.max(highest,h);
          if(z===0&&q.every(p=>p.y<174))plinth=true;
          if(z>.1&&h<.111&&q.every(p=>p.y<175))shelf=true;
          if(q.every(p=>p.y>178)&&h-z<.006){
            expect(q.every(p=>base===left?p.x<145:p.x>275)).toBe(true);
            pulls++;
          }
        }});
      draw(bedsideUnits([base],[top])[0]);
      expect(highest).toBeCloseTo(.2);
      expect(plinth&&shelf).toBe(true);
      expect(pulls).toBeGreaterThanOrEqual(2);
      expect(panels).toBeLessThan(detail?240:48);
    }
  });

  it('draws a continuous cabinet to both ends, with relief on compact units too',()=>{
    for(const blue of [true,false])for(const detail of [true,false]){
      const w=425,h=234,rgba=new Uint8ClampedArray(w*h*4);
      const mesh=lightBuffer(w,h,rgba,300,Math.PI/6,blue,detail);
      const pixel=(x:number,y:number,c=3)=>rgba[(w*y+x)*4+c];
      mesh.bedside(bedsideUnits([left],[top])[0]);
      for(const x of [45,110,330,375])expect(pixel(x,158)).toBe(255);
      expect(pixel(20,158)).toBe(0);
      expect(pixel(395,158)).toBe(0);
      expect(pixel(60,125,blue?2:0)).toBeGreaterThan(pixel(60,125,blue?0:2));
      const flat=new Uint8ClampedArray(w*h*4);
      lightBuffer(w,h,flat,300,Math.PI/6,blue,detail).bedside(bedsideUnits([left])[0]);
      expect(flat[(w*142+60)*4+3]).toBe(255);
      expect(flat[(w*142+150)*4+3]).toBe(0);
      expect(flat[(w*138+60)*4]).toBeGreaterThan(flat[(w*155+60)*4]);
    }
  });
});
