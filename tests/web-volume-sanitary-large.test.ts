import {describe,expect,it} from 'vitest';
import {traceSanitary} from '../vercel-app/app/web/plan-reserve-workspace/volume-sanitary';

const slab=[{x:0,y:0},{x:100,y:0},{x:100,y:100},{x:0,y:100}];
function drawing({angle=0,deck=false,split=false,drain=true,outer=true,rectangle=false,scale=1}={}){
  const pixels=new Uint32Array(200*200).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  for(let j=0;j<200;j++)for(let i=0;i<200;i++){
    const t=((i-100)*c+(j-100)*s)/scale,d=(-(i-100)*s+(j-100)*c)/scale;
    const edge=(half:number,r:number)=>{
      const x=Math.abs(t)-half;
      return Math.abs((rectangle?Math.max(x,Math.abs(d)):Math.hypot(Math.max(0,x),d))-r)<=.72;
    };
    if(edge(16,11)||outer&&(deck?edge(24,20):edge(16,13))||
       drain&&Math.hypot(t-(deck?0:16),d)<1.6||split&&Math.abs(t-(deck?6:0))<.7)
      pixels[j*200+i]=0xffadadad;
  }
  return {pixels,width:200,height:200};
}
describe('Large bath symbols',()=>{
  it.each([
    {angle:.26},{angle:Math.PI/2,split:true,scale:1.3},
    {angle:0,deck:true,split:true},{angle:-.46,deck:true},
  ])('measures a rounded shell in the observed frame %o',settings=>{
    const result=traceSanitary(drawing(settings),[slab]);
    expect(result.baths).toHaveLength(1);
    const [a,,,b]=result.baths[0];
    const axis=Math.atan2(b.y-a.y,b.x-a.x);
    expect(Math.abs(Math.sin(axis-settings.angle))).toBeLessThan(.06);
    const length=2*Math.hypot(b.x-a.x,b.y-a.y);
    expect(Math.abs(length/((settings.deck?88:58)*(settings.scale??1))-1)).toBeLessThan(.07);
    expect([...result.toilets,...result.basins,...result.bidets]).toEqual([]);
  });
  it.each([{drain:false},{split:true,drain:false},{outer:false},{rectangle:true},
    {deck:true,split:true,drain:false},{deck:true,outer:false}])('rejects ambiguous marks %o',settings=>{
    expect(traceSanitary(drawing(settings),[slab]).baths).toEqual([]);
  });
  it('does not place a shell in a courtyard',()=>{
    const hole=[{x:25,y:25},{x:75,y:25},{x:75,y:75},{x:25,y:75}];
    expect(traceSanitary(drawing(),[slab,hole]).baths).toEqual([]);
  });
});

describe('Paired vanity at the larger scale',()=>{
  function pair(single=false,tap=true){
    const sheet=drawing({deck:true});
    for(const x of (single?[75]:[75,125])){
      for(let j=-9;j<=9;j++)for(let i=-13;i<=13;i++){
        const a=Math.abs(i),b=Math.abs(j);
        if(a===13||b===9||(a===8&&b<=4)||(a<=8&&b===4)||(a<=1&&b<=1)||tap&&i===0&&j<=-4)
          sheet.pixels[(155+j)*200+x+i]=0xff959595;
      }
    }
    return sheet;
  }
  it('requires two separate wells and preserves their front direction',()=>{
    const result=traceSanitary(pair(),[slab]);
    expect(result.basins).toHaveLength(2);
    for(const [a,,,b] of result.basins)expect(b.y).toBeGreaterThan(a.y);
  });
  it('does not extrapolate a basin across a void or from a tapless pair',()=>{
    const hole=[{x:48,y:70},{x:52,y:70},{x:52,y:89},{x:48,y:89}];
    expect(traceSanitary(pair(true),[slab]).basins).toEqual([]);
    expect(traceSanitary(pair(false,false),[slab]).basins).toEqual([]);
    expect(traceSanitary(pair(),[slab,hole]).basins).toEqual([]);
  });
});
