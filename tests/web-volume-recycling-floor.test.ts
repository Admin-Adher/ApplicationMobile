import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {recyclingFloor} from '../vercel-app/app/web/plan-reserve-workspace/volume-recycling-floor';

function drawing(rotate=false,mode='normal'){
  const width=rotate?300:420,height=rotate?420:300;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:(rotate?width-y:x)*100/width,y:(rotate?x:y)*100/height});
  const box=(x:number,y:number,u:number,v:number)=>[point(x,y),point(u,y),point(u,v),point(x,v)];
  for(let i=97;i<210;i++){
    if(mode==='dashed'&&i%8<3)continue;
    pixels[rotate?i*width+width-170:169*width+i]=0xff333333;
    if(mode==='solid')pixels[rotate?i*width+width-173:172*width+i]=0xff333333;
  }
  const modules=[90,130,170].map(x=>box(x,110,x+40,135));
  const holes=[94,134,174].map(x=>box(x,115,x+24,130).reverse());
  const front=[point(210,170),point(190,170),point(190,164),point(175,164),point(175,170),
    point(145,170),point(145,mode==='deep'?149:163),point(120,mode==='deep'?149:163),point(120,170),point(97,170)];
  const outside=[point(22,40),point(242,40),point(242,170),...front,point(97,256),point(22,256)];
  const untouched=box(56,180,69,199).reverse();
  const level:VolumeLevel={id:'local',label:'',width,height,pins:[],footprints:[outside,...holes,untouched],
    rooms:[{kind:'room',...point(154,150),id:'zone',label:mode==='hall'?'Hall':'Recycling bay',polygon:box(89,135,211,165)}]};
  if(mode==='offset')modules[1]=box(130,100,170,125);
  if(mode==='incomplete')modules.pop();
  if(mode==='straddles')holes[0][0]=point(87,130);
  return {sheet:{width,height,pixels},level,modules,outside,untouched};
}

describe('Recycling apron',()=>{
  it.each([false,true])('retains the printed rim endpoints and unrelated aisle and cutout, rotated=%s',rotate=>{
    const {sheet,level,modules,outside,untouched}=drawing(rotate);
    const before=JSON.stringify(level);
    const floor=recyclingFloor(sheet,level,modules);
    expect(floor).toEqual([[...outside.slice(0,4),...outside.slice(-3)],untouched]);
    expect(floor[1]).toBe(untouched);
    expect(JSON.stringify(level)).toBe(before);
    expect(recyclingFloor(sheet,{...level,footprints:floor},modules)).toBe(floor);
  });
  it.each(['hall','dashed','solid','deep','offset','incomplete'])('leaves an ambiguous edge and its surroundings untouched, %s',mode=>{
    const {sheet,level,modules}=drawing(false,mode);
    expect(recyclingFloor(sheet,level,modules)).toBe(level.footprints);
  });
  it('does not fill a void extending past the measured module',()=>{
    const {sheet,level,modules}=drawing(false,'straddles');
    expect(recyclingFloor(sheet,level,modules).slice(1)).toEqual(level.footprints!.slice(1));
  });
});
