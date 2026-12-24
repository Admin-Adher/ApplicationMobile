import {describe,it,expect} from 'vitest';
import {nonRoomSymbol} from '../lib/copilot/plan-symbols';

function drawing(size=60){
  const n=1000;
  const pixels=new Uint32Array(n*n).fill(0xffffffff);
  const x=230,y=370;
  const polygon=[[0,0],[size,0],[size,size],[0,size]].map(([u,v])=>({x:(x+u)/10,y:(y+v)/10}));
  const stroke=(a:number,b:number,c:number,d:number)=>{
    const steps=Math.max(Math.abs(c-a),Math.abs(d-b));
    for(let i=0;i<=steps;i++){
      const u=Math.round(a+i*(c-a)/steps),v=Math.round(b+i*(d-b)/steps);
      pixels[(v+y)*n+u+x]=0xff000000;
    }
  };
  const reject=(lines:[number,number,string][]=[])=>nonRoomSymbol({width:n,height:n,pixels},polygon,lines);
  return {stroke,reject};
}

describe('Non-room symbols in proposed closed contours',()=>{
  it('distinguishes an empty crossed shaft from a terrace with drainage slopes',()=>{
    const r=drawing();
    r.stroke(0,0,60,60);
    expect(r.reject()).toBe(false);
    r.stroke(0,60,60,0);
    expect(r.reject()).toBe(true);
    expect(r.reject([[26,40,'2%'],[25,41,'N -0.10']])).toBe(false);
  });
  it('requires the inner frame and corner connectors of a lift',()=>{
    const r=drawing();
    r.stroke(12,9,48,9);r.stroke(12,51,48,51);
    r.stroke(12,9,12,51);r.stroke(48,9,48,51);
    expect(r.reject()).toBe(false);
    r.stroke(0,0,12,9);r.stroke(0,60,12,51);
    r.stroke(60,0,48,9);r.stroke(60,60,48,51);
    expect(r.reject()).toBe(true);
  });
  it('rejects a small dimension box and a title legend, preserving room labels and larger spaces',()=>{
    const r=drawing(20);
    expect(r.reject([[24,38,'0.51'],[24,38.5,'0.57']])).toBe(true);
    expect(r.reject([[24,38,'0,49RESULT.']])).toBe(true);
    expect(r.reject([[24,38,'0.51'],[24,38.5,'WC']])).toBe(false);
    expect(r.reject([[42,42,'0.51']])).toBe(false);
    expect(drawing().reject([[26,40,'0.51']])).toBe(false);
    expect(drawing().reject([[26,40,'LEYENDA']])).toBe(true);
  });
});
