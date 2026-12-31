import {describe,expect,it} from 'vitest';
import {traceSanitary} from '../vercel-app/app/web/plan-reserve-workspace/volume-sanitary';

function sample({rotation=0,mirror=false,tap=true,well=true,hatched=true,back=true,lip=true,blocked=false,hole=false}={}){
  const width=210,height=176,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(rotation),s=Math.sin(rotation);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const dx=x+.5-width/2,dy=y+.5-height/2;
    const u=dx*c+dy*s,v=(dy*c-dx*s)*(mirror?-1:1);
    const d=Math.abs(Math.abs(u)-15);
    let z=255;
    if(Math.abs(u)<=30){
      if(back&&v>=-7&&v<=-3)z=31;
      if(Math.abs(u)>28&&v>=-3&&v<=10)z=42;
      if(v>=-3&&v<=8&&hatched&&Math.abs(u-v-5*Math.round((u-v)/5))<.88)z=182;
      if(lip&&Math.abs(v-8.5)<=.85)z=174;
      if((well||u<0)&&d<=6.75&&v>=-.75&&v<=7.15)z=d>=5.25||v<.75||v>5.65?174:255;
      if((tap||u<0)&&d<.91&&Math.abs(v)<1.3)z=26;
      if(blocked&&u>0&&d<=6&&Math.abs(v-4)<1)z=35;
    }
    pixels[y*width+x]=0xff000000|z*65793;
  }
  const rings=[[{x:1,y:1},{x:99,y:1},{x:99,y:99},{x:1,y:99}]];
  if(hole)rings.push([{x:49,y:51},{x:51,y:51},{x:51,y:53},{x:49,y:53}]);
  return traceSanitary({width,height,pixels},rings);
}

describe('Light rectangular vanities',()=>{
  it('finds two individually tapped basins on a single measured counter',()=>{
    for(const rotation of [0,.17,Math.PI/2])for(const mirror of [false,true]){
      const group=sample({rotation,mirror});
      expect(group.insetCounters).toHaveLength(1);
      expect(group.basins).toHaveLength(2);
      for(const [a,,,d] of group.basins){
        const face=(d.y-a.y)*176*Math.cos(rotation)-(d.x-a.x)*210*Math.sin(rotation);
        expect(face*(mirror?-1:1)).toBeGreaterThan(0);
      }
    }
  });

  it('requires the full pair, the cabinet and uninterrupted floor support',()=>{
    for(const options of [{tap:false},{well:false},{hatched:false},{back:false},{lip:false},{blocked:true},{hole:true}]){
      const group=sample(options);
      expect(group.insetCounters).toBeUndefined();
      expect(group.basins).toHaveLength(0);
    }
  });
});
