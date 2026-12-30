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
    expect(fittings.bidets).toHaveLength(0);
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
      expect(traceSanitary(sheet,rings)).toEqual({baths:[],basins:[],toilets:[],bidets:[]});
    expect(traceSanitary({...sheet,width:201},[slab]).baths).toEqual([]);
  });
  it('does not use a sink in a courtyard or across a gap as proof of a paired vanity',()=>{
    const sheet=symbols();
    for(const [x,right] of [[80,95],[75,78]]){
      const gap=[{x:x/2,y:45},{x:right/2,y:45},{x:right/2,y:55},{x:x/2,y:55}];
      const fixtures=traceSanitary(sheet,[slab,gap]);
      expect(fixtures.baths).toHaveLength(1);
      expect(fixtures.toilets).toHaveLength(1);
      expect(fixtures.basins).toEqual([]);
    }
  });
});

describe('Sanitary symbols crossed by other strokes',()=>{
  function shortTaps(mode='both',transpose=false){
    const sheet=symbols({tank:mode!=='no-pan',drain:mode!=='no-bath'});
    const ink=(x:number,y:number,dark=true)=>{sheet.pixels[y*200+x]=dark?0xff111111:0xffffffff;};
    for(let y=91;y<=108;y++)for(let x=51;x<105;x++)ink(x,y,false);
    if(mode!=='no-backing')for(let x=56;x<98;x++)ink(x,93);
    for(const mid of [65,87]){
      if(mid===87&&mode==='solo')continue;
      for(let y=96;y<=104;y++)for(let x=mid-6;x<=mid+6;x++){
        const rim=Math.abs(x-mid)>=5||Math.abs(y-100)>=3;
        const tap=Math.abs(x-mid)<=1&&(mid===87&&mode==='opposed'?y>=101:y<=99);
        ink(x,y,rim||(tap&&mode!=='no-taps'));
      }
    }
    if(transpose)sheet.pixels=sheet.pixels.map((_,k)=>sheet.pixels[(k%200)*200+Math.floor(k/200)]);
    return traceSanitary(sheet,[slab]).basins;
  }
  it.each([false,true])('keeps the direction of short taps on a shared counter, transpose=%s',transpose=>{
    const pair=shortTaps('both',transpose);
    expect(pair).toHaveLength(2);
    for(const [back,,,front] of pair)expect(transpose?front.x:front.y).toBeGreaterThan(transpose?back.x:back.y);
  });
  it.each(['no-backing','no-taps','opposed','solo','no-pan','no-bath'])('does not infer short-tap pairs with %s',mode=>{
    expect(shortTaps(mode)).toEqual([]);
  });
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

function compact({secondary=true,opposite=true,joined=false}={}){
  const sheet=symbols({single:true});
  for(let y=116;y<=152;y++)for(let x=45;x<=133;x++){
    const dx=x-112,d=Math.abs(y-127.5);
    const bowl=Math.abs(dx)<=5&&d<5&&(Math.abs(dx)>=4||d>=3);
    const back=dx>=4&&dx<=5&&d<=4.5;
    const cistern=dx>=5&&dx<=12&&d<=6;
    const e=Math.abs(y-141.5);
    const bidet=secondary&&(Math.abs(Math.hypot(Math.max(0,Math.abs(dx)-2),e)-3.5)<.95||(dx===2&&e<1));
    const a=Math.abs(y-128),b=Math.abs(x-69);
    const basin=opposite&&a<=6&&b<=4&&(a>=5||b>=2||a<=1);
    sheet.pixels[y*200+x]=(bowl||back||cistern||bidet||basin||(joined&&Math.abs(dx)<4&&y>=133&&y<=136))?0xff111111:0xffffffff;
  }
  return traceSanitary(sheet,[slab]);
}
it('requires a separate companion bowl on a compact pan, and a visible basin opposite it',()=>{
  const all=compact();
  expect(all.toilets).toHaveLength(1);
  expect(all.bidets).toHaveLength(1);
  expect(all.bidets[0][0].y).toBeGreaterThan(all.toilets[0][0].y);
  expect(all.basins).toHaveLength(1);
  const [back,,,front]=all.basins[0];
  expect(front.x).toBeGreaterThan(back.x);
  const solo=compact({secondary:false});
  expect(solo.toilets).toEqual([]);
  expect(solo.bidets).toEqual([]);
  expect(compact({joined:true}).bidets).toEqual([]);
  expect(solo.basins).toEqual([]);
  expect(compact({opposite:false}).basins).toEqual([]);
});

describe('Hand basins in separate WCs',()=>{
  function cloakroom(mode='full',transpose=false,slabs=[slab]){
    const sheet=symbols({single:true,tank:mode!=='no-pan'});
    for(let y=114;y<=141;y++)for(let x=69;x<=102;x++){
      const t=84-x,z=Math.abs(y-127);
      const back=mode!=='no-backing'&&t===5&&z<=12;
      const lip=Math.abs(t)<=4&&z<=6&&(Math.abs(t)===4||z>=5);
      const inset=mode.startsWith('inset')&&Math.abs(t)<=2&&z<=3&&(Math.abs(t)===2||z===3);
      const tap=!mode.endsWith('no-tap')&&t>=(mode==='stripe'?-4:0)&&t<=3&&z===0;
      const ink=mode==='solid'&&z<=4&&Math.abs(t)<4;
      const wall=mode==='wall'&&x>=97&&x<=99;
      if(back||tap||inset||ink||wall||(lip&&mode!=='no-rim'))sheet.pixels[y*200+x]=0xff111111;
    }
    if(transpose)sheet.pixels=sheet.pixels.map((_,k)=>sheet.pixels[(k%200)*200+Math.floor(k/200)]);
    return traceSanitary(sheet,slabs);
  }
  it.each([false,true])('measures a printed hand basin facing the pan, transpose=%s',transpose=>{
    for(const mode of ['full','inset']){
      const {basins,toilets}=cloakroom(mode,transpose);
      expect(toilets).toHaveLength(1);
      expect(basins).toHaveLength(1);
      const [back,,corner,front]=basins[0];
      expect(transpose?back.y:back.x).toBeLessThan(transpose?front.y:front.x);
      expect(Math.abs((back.x+corner.x)-(transpose?127.5:84.5))).toBeLessThan(1);
      expect(Math.abs((back.y+corner.y)-(transpose?84.5:127.5))).toBeLessThan(1);
    }
  });
  it.each(['no-pan','no-backing','no-rim','no-tap','inset-no-tap','stripe','solid','wall'])('requires distinct evidence with %s',mode=>{
    expect(cloakroom(mode).basins).toEqual([]);
  });
  it('does not pair a hand basin and pan across a hole in the slab',()=>{
    const gap=[{x:48,y:58},{x:49,y:58},{x:49,y:69},{x:48,y:69}];
    expect(cloakroom('full',false,[slab,gap]).basins).toEqual([]);
    const notch=[{x:41,y:59},{x:42,y:59},{x:42,y:62},{x:41,y:62}];
    expect(cloakroom('full',false,[slab,notch]).basins).toEqual([]);
  });
});
