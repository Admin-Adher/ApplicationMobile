import {describe,expect,it} from 'vitest';
import {contours} from '../vercel-app/app/web/plan-reserve-workspace/volume-seat-dining';
import {staffDining} from '../vercel-app/app/web/plan-reserve-workspace/volume-staff-dining';

type Omission='chair'|'setting'|'support'|'';
function sample(round:boolean,turn=false,missing:Omission='',scale=1){
  const n=230;
  const ink=(i:number,j:number)=>{
    const x=((turn?j:i)+.5-115)/scale,y=((turn?i:j)+.5-115)/scale;
    const a=Math.abs(x),b=Math.abs(y);
    if(round){
      const r=Math.hypot(x,y);
      const u=(a+b)/Math.SQRT2,v=Math.abs(a-b)/Math.SQRT2;
      if(Math.abs(r-29)<.7||a<12&&Math.abs(b-5)<1)return true;
      if(missing==='chair'&&x>0&&y<0)return false;
      return u>=26&&u<=47&&v<10&&(v>8.6||u>44);
    }
    for(const t of [-36,0,36]){
      const across=Math.abs(y-t);
      if(Math.abs(Math.max(a,across)-18)<.7)return true;
      if(t||missing!=='setting'){
        const r=Math.hypot(x,y-t);
        if(Math.abs(r-12)<.6&&Math.min(a,across)>1.4||a<5&&across<1)return true;
      }
      if(missing==='chair'&&x<0&&!t)continue;
      if(a>18&&a<41&&across<10.5&&(a>39||across>9))return true;
    }
    return false;
  };
  const shapes=contours({left:0,top:0,right:n,bottom:n},ink);
  const point=(x:number,y:number)=>({x:x/n*100,y:y/n*100});
  return staffDining(ink,point,p=>missing!=='support'||p.x<55,shapes);
}

describe('Compact dining layouts',()=>{
  it('accepts a round top behind a label only with four independent seats',()=>{
    const result=sample(true);
    expect(result.tables.length).toBe(1);
    expect(result.chairs.length).toBe(4);
    expect(sample(true,false,'chair').tables.length).toBe(0);
    expect(sample(true,false,'support').tables.length).toBe(0);
  });
  for(const turn of [false,true])it('joins the three contiguous places without copying missing chairs, turn '+turn,()=>{
    const result=sample(false,turn);
    expect(result.tables.length).toBe(1);
    expect(result.chairs.length).toBe(6);
    const [a,b,,d]=result.tables[0];
    const distance=(p:typeof a)=>Math.hypot(p.x-a.x,p.y-a.y);
    expect(distance(b)).toBeGreaterThan(2.8*distance(d));
    for(const omitted of ['chair','setting','support'] as const)expect(sample(false,turn,omitted).tables.length).toBe(0);
    expect(sample(false,turn,'',.5).tables.length).toBe(0);
  });
});

function terrace(angle:number,change:'none'|'split'|'lost'|'solid'|'not supported'){
  const n=128;
  const ink=(i:number,j:number)=>{
    const x=i+.5-n/2,y=j+.5-n/2;
    if(Math.abs(Math.hypot(x,y)-19)<.82)return true;
    for(let k=0;k<6;k++){
      const a=angle+k*Math.PI/3;
      const s=x*Math.cos(a)+y*Math.sin(a),t=Math.abs(x*Math.sin(a)-y*Math.cos(a));
      if(!k&&change==='lost')continue;
      if(s>17&&s<29&&t<6.5&&(s>27||t>5||!k&&(change==='solid'||change==='split'&&t<1.6)))return true;
    }
    return false;
  };
  const shapes=contours({left:0,top:0,right:n,bottom:n},ink);
  const point=(x:number,y:number)=>({x:x/n*100,y:y/n*100});
  return staffDining(ink,point,p=>change!=='not supported'||p.x<69,shapes);
}

describe('Six seats on a terrace',()=>{
  it('follows the rotation of the seat backs and checks all six chairs',()=>{
    for(const angle of [0,.17,.48]){
      const group=terrace(angle,'none');
      expect(group.tables.length).toBe(1);
      expect(group.chairs.length).toBe(6);
      for(const [a,b] of group.chairs)
        expect(Math.hypot(a.x-50,a.y-50)).toBeGreaterThan(Math.hypot(b.x-50,b.y-50));
    }
  });
  it('checks the printed outer edges when one cushion is split by a line',()=>{
    expect(terrace(.17,'split').chairs.length).toBe(6);
  });
  it('never fills an empty position, a solid mark or a missing slab',()=>{
    for(const change of ['lost','solid','not supported'] as const)
      expect(terrace(.17,change).chairs.length).toBe(0);
  });
});
