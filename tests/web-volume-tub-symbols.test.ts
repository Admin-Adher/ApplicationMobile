import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {liveTubSymbols} from '../vercel-app/app/web/plan-reserve-workspace/volume-tub-symbols';

function drawing(rotation:number,size:number,omit=''){
  const width=400,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const [a,d]=[[1,0],[0,1],[-1,0],[0,-1]][rotation];
  for(let x=-90;x<=90;x++)for(let y=-90;y<=90;y++){
    const u=x/size,v=y/size;
    const ring=(flat:number,r:number)=>Math.abs(Math.hypot(Math.max(0,Math.abs(u)-flat),v)-r)*size;
    const index=(200+a*x-d*y)+(200+d*x+a*y)*width;
    if((ring(.594,.456)<1.12&&omit!=='outer')||(ring(.378,.246)<.84&&omit!=='inner')||
       (Math.hypot(x,y)<2.6&&omit!=='drain'))pixels[index]=0xffc7c7c7;
    if(omit==='broken'&&Math.hypot(x,y)<2.6&&Math.abs(x)===2)pixels[index]=0xffe2e2e2;
    if(u>.81&&u<1.07&&Math.abs(u-v-.627)*size<1.38&&omit!=='mixer')pixels[index]=0xff343434;
  }
  const polygon=[{x:10,y:10},{x:90,y:10},{x:90,y:90},{x:10,y:90}];
  const level:VolumeLevel={width,height,id:'floor',label:'level',pins:[],
    rooms:[{id:'room',label:'Bathroom',kind:'room',x:50,y:50,polygon}]};
  return liveTubSymbols({width,height,pixels},level);
}
describe('Tub symbol on an unprepared sheet',()=>{
  it('orients the tap at the third vertex over multiple scales',()=>{
    for(const scale of [33,42])for(const turn of [0,1,2,3]){
      const matches=drawing(turn,scale);
      expect(matches).toHaveLength(1);
      const [x,y]=matches[0][1][2];
      expect([x>50,y>50]).toEqual([[true,true],[false,true],[false,false],[true,false]][turn]);
    }
  });
  it('preserves a drain with two pale edges after raster compression',()=>{
    for(const turn of [0,1,2,3])expect(drawing(turn,37,'broken')).toHaveLength(1);
  });
  it('requires both rims, the drain and mixer',()=>{
    for(const part of ['drain','inner','outer','mixer'])expect(drawing(0,35,part)).toEqual([]);
  });
});
