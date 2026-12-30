import {describe,expect,it} from 'vitest';
import {traceSanitary} from '../vercel-app/app/web/plan-reserve-workspace/volume-sanitary';

const slab=[{x:5,y:5},{x:95,y:5},{x:95,y:95},{x:5,y:95}];

function bathroom(mode:string,{angle=0,pair=false,transpose=false}={}){
  const width=177,height=154,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const rad=Math.PI*angle/180,u=Math.cos(rad),v=Math.sin(rad);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const a=Math.abs(x-79),b=Math.abs(y-32),cap=(l:number)=>Math.hypot(Math.max(0,a-l),b);
    const bath=Math.abs(cap(6)-4)<=.8||Math.abs(cap(10)-8)<=1.1||a===0&&b===0;
    const X=pair&&x>111?123-x:x-99,Y=y-108.5;
    const t=X*u+Y*v,z=Y*u-X*v,d=Math.abs(z);
    const pan=t<=5&&Math.abs(Math.hypot(Math.max(0,-t-1.5),d)-4)<.99;
    const tank=(t>=4&&t<=5&&d<=4.5)||(t>=7&&t<=12&&d<=6);
    // Two pixels on the rim bias the apparent long axis of the clear well.
    const ink=t>-3.1&&t< -1.9&&z>=2&&z<=3;
    const backing=mode==='crossing'?Math.abs(t-.38*z-9)<=1.1:
      Math.abs(t-9)<=1.1&&(mode==='long'||mode==='short'&&d<=7||mode==='one-sided'&&z<0);
    if(bath||pan||tank||backing||ink)pixels[transpose?x*height+y:y*width+x]=0xff111111;
  }
  const sheet={pixels,width:transpose?height:width,height:transpose?width:height};
  return traceSanitary(sheet,[slab]).toilets.map(q=>{
    const [a,b,c,d]=q.map(p=>({x:p.x*sheet.width/100,y:p.y*sheet.height/100}));
    return {x:(a.x+c.x)/2,y:(a.y+c.y)/2,width:Math.hypot(b.x-a.x,b.y-a.y),
      length:Math.hypot(d.x-a.x,d.y-a.y),angle:Math.atan2(d.y-a.y,d.x-a.x)*180/Math.PI};
  });
}

describe('WC alignment on the observed backing',()=>{
  it.each([false,true])('keeps mirrored pans facing away from their shared shaft, transpose=%s',transpose=>{
    const raw=bathroom('none',{pair:true,transpose}),fitted=bathroom('long',{pair:true,transpose});
    expect(raw).toHaveLength(2);
    expect(fitted.map(p=>p.angle)).toEqual(transpose?[-90,90]:[180,0]);
    for(const [i,p] of fitted.entries()){
      expect(Math.abs(Math.sin((p.angle-raw[i].angle)*Math.PI/180))).toBeGreaterThan(.08);
      for(const field of ['x','y','width','length'] as const)expect(p[field]).toBeCloseTo(raw[i][field],8);
    }
  });
  it.each([20,-12,30])('follows a sloping support at %s degrees',angle=>{
    const [pan]=bathroom('long',{angle});
    expect(Math.abs(pan.angle-(angle>0?angle-180:angle+180))).toBeLessThan(.5);
  });
  it.each(['short','one-sided','crossing'])('keeps the original symbol with a %s stroke',mode=>{
    const original=bathroom('none',{angle:20});
    expect(original).toHaveLength(1);
    expect(bathroom(mode,{angle:20})).toEqual(original);
  });
});
