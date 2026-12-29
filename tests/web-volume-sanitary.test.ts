import {describe,expect,it} from 'vitest';
import {traceSanitary} from '../vercel-app/app/web/plan-reserve-workspace/volume-sanitary';

const slab=[{x:5,y:5},{x:95,y:5},{x:95,y:95},{x:5,y:95}];
function symbols({drain=true,outer=true,tank=true,single=false,transpose=false}={}){
  const pixels=new Uint32Array(200*200).fill(0xffffffff);
  for(let y=0;y<200;y++)for(let x=0;x<200;x++){
    const a=Math.abs(x-90),b=Math.abs(y-67);
    const capsule=(len:number)=>Math.hypot(Math.max(0,a-len),b);
    const well=Math.abs(capsule(6)-4)<=.8;
    const lip=outer&&Math.abs(capsule(10)-8)<=1.1;
    const tap=drain&&a===0&&b===0;
    const wc=x-112,d=Math.abs(y-127.5);
    const bowl=wc<=5&&Math.abs(Math.hypot(Math.max(0,-wc-1.5),d)-4)<.99;
    const back=wc>=4&&wc<=5&&d<=4.5;
    const cistern=tank&&wc>=7&&wc<=12&&d<=6;
    const sink=[65,...(single?[]:[87])].some(cx=>{
      const t=Math.abs(x-cx),s=Math.abs(y-100);
      return t<=6&&s<=4&&(t>=5||s>=2||t<=1);
    });
    if(well||lip||tap||bowl||back||cistern||sink)pixels[transpose?x*200+y:y*200+x]=0xff111111;
  }
  return {pixels,width:200,height:200};
}

describe('Printed bathroom fixtures',()=>{
  it.each([false,true])('preserves the tank side and counts only paired basins, transpose=%s',transpose=>{
    const fittings=traceSanitary(symbols({transpose}),[slab]);
    expect(fittings.baths).toHaveLength(1);
    expect(fittings.basins).toHaveLength(2);
    expect(fittings.toilets).toHaveLength(1);
    const [back,,,front]=fittings.toilets[0];
    expect(transpose?back.y:back.x).toBeGreaterThan(transpose?front.y:front.x);
  });
  it('rejects a plain oval, a missing drain, an isolated basin and an unsupported bowl',()=>{
    for(const sheet of [symbols({drain:false}),symbols({outer:false})]){
      expect(traceSanitary(sheet,[slab]).baths).toEqual([]);
    }
    const partial=traceSanitary(symbols({single:true,tank:false}),[slab]);
    expect(partial.basins).toEqual([]);
    expect(partial.toilets).toEqual([]);
  });
  it('never promotes fixtures outside the slab or in a courtyard',()=>{
    const sheet=symbols();
    for(const rings of [[],[slab,slab],[[...slab,{x:101,y:50}]]])
      expect(traceSanitary(sheet,rings)).toEqual({baths:[],basins:[],toilets:[]});
    expect(traceSanitary({...sheet,width:201},[slab]).baths).toEqual([]);
  });
});

describe('Sanitary symbols crossed by other strokes',()=>{
  it('requires the inner and outer rims and a drain through diagonal hatching',()=>{
    const read=(rim:boolean,drain:boolean)=>{
      const width=80,height=50,pixels=new Uint32Array(width*height).fill(0xffffffff);
      for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        const a=Math.abs(x-40),b=Math.abs(y-25);
        const capsule=(len:number)=>Math.hypot(Math.max(0,a-len),b);
        const well=Math.abs(capsule(7)-5)<=.7;
        const lip=rim&&Math.abs(capsule(11)-8)<=.91;
        const tap=drain&&Math.hypot(a,b)<=1.5;
        const hatch=(x+y)%5===0&&a<=22&&b<=12;
        if(well||lip||tap||hatch)pixels[y*width+x]=0xff111111;
      }
      return traceSanitary({width,height,pixels},[slab]).baths;
    };
    expect(read(true,true)).toHaveLength(1);
    expect(read(true,false)).toEqual([]);
    expect(read(false,true)).toEqual([]);
  });
  it('requires both raised rims around a partly covered basin',()=>{
    const sheet=symbols();
    for(const y of [99,101])sheet.pixels.fill(0xff111111,200*y+89,200*y+92);
    expect(traceSanitary(sheet,[slab]).basins).toHaveLength(2);
    sheet.pixels.fill(0xffffffff,200*96+83,200*96+92);
    expect(traceSanitary(sheet,[slab]).basins).toEqual([]);
  });
});
