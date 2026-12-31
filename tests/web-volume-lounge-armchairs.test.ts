import {describe,expect,it} from 'vitest';
import {loungeArmchairs} from '../vercel-app/app/web/plan-reserve-workspace/volume-lounge-armchairs';

function lounge({angle=0,missing=false,thin=false,marker=true,blocked=false,filled=false}={}){
  const w=218,h=182,pixels=new Uint32Array(w*h).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const seat=(x:number,y:number)=>Math.abs(x)<=10&&y>=-10&&y<=(thin?9:13)&&
    (Math.abs(x)>=7||y>=8||y< -8||filled);
  for(let i=0;i<w;i++)for(let j=0;j<h;j++){
    const dx=i+.5-109,dy=j+.5-79;
    const x=dx*c+dy*s,y=dy*c-dx*s;
    const radius=Math.hypot(x,y-25);
    if(seat(x-18,y-29)||!missing&&seat(x+18,y-29)||marker&&radius>=6&&radius<8)pixels[j*w+i]=0xff333333;
  }
  const point=(x:number,y:number)=>({x:(109+x*c-y*s)*100/w,y:(79+y*c+x*s)*100/h});
  const table=[point(-24,-20),point(24,-20),point(24,0),point(-24,0)];
  return loungeArmchairs({width:w,height:h,pixels},table,q=>!blocked||q[0].x<50);
}

describe('Armchairs facing a low table',()=>{
  it('finds both drawn chairs at oblique angles and keeps their backs away from the table',()=>{
    for(const angle of [0,.16,-.29]){
      const seats=lounge({angle});
      expect(seats).toHaveLength(2);
      for(const seat of seats)expect(seat[0].y).toBeGreaterThan(seat[3].y);
    }
  });

  it('keeps the group absent for a blocked seat, ambiguous marks, thin frames or solid equipment',()=>{
    for(const options of [{blocked:true},{missing:true},{thin:true},{marker:false},{filled:true}]){
      expect(lounge(options)).toHaveLength(0);
    }
  });
});
