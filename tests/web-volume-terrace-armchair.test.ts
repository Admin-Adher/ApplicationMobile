import {describe,expect,it} from 'vitest';
import {terraceArmchairs} from '../vercel-app/app/web/plan-reserve-workspace/volume-seating';
function sample(mode:string,flip=false){
  const w=540,h=200,pixels=new Uint32Array(w*h).fill(0xffffffff);
  const rotate=(x:number,y:number)=>[260+x*.974-y*.226,84+x*.226+y*.974];
  const point=(x:number,y:number)=>{
    const [i,j]=rotate(flip?-x:x,y);
    return {x:i*100/w,y:j*100/h};
  };
  const rect=(x:number,y:number,a:number,b:number)=>[point(x,y),point(a,y),point(a,b),point(x,b)];
  const tables=[rect(-8,-15,8,15)],seats=[rect(-34,-21,-16,21)],decks=[rect(-50,-37,76,37)];
  const mark=(x:number,y:number)=>{
    const [i,j]=rotate(flip?-x:x,y);
    pixels[Math.floor(j)*w+Math.floor(i)]=0xffaaaaaa;
  };
  for(let i=0;i<180;i++){
    const a=Math.PI*(i/180-.5);
    for(const r of [7,8.5]){
      if(mode!=='open')mark(27+r*Math.cos(a),r*Math.sin(a));
      for(const sign of [-1,1])mark(27-8*i/180,r*sign);
    }
    mark(19,14*i/180-7);
  }
  return {sheet:{width:w,height:h,pixels},tables,seats,decks};
}
describe('Curved terrace chair',()=>{
  it.each([false,true])('follows the return and faces the table, reflected = %s',flip=>{
    const {sheet,tables,seats,decks}=sample('complete',flip);
    const result=terraceArmchairs(sheet,tables,seats,decks);
    expect(result).toHaveLength(1);
    expect(result[0][0].x>result[0][3].x).toBe(!flip);
  });
  it('requires a clear cushion, a measured back and one supported deck',()=>{
    const {sheet,tables,seats,decks}=sample('complete');
    expect(terraceArmchairs(sample('open').sheet,tables,seats,decks)).toEqual([]);
    expect(terraceArmchairs(sheet,tables,seats,[...decks,...decks])).toEqual([]);
    expect(terraceArmchairs(sheet,tables,[],decks)).toEqual([]);
    expect(terraceArmchairs(sheet,tables,seats,[])).toEqual([]);
  });
});
