import {describe,expect,it} from 'vitest';
import {pairedCushionSofas} from '../vercel-app/app/web/plan-reserve-workspace/volume-paired-sofas';

function lounge({mirror=false,grid=false,short=false,single=false,missing=false,open=false,
  black=false,hole=false,gap=false}={}){
  const bounds={left:0,top:0,right:310,bottom:275};
  const ink=(x:number,y:number)=>{
    const couch=(u:number,v:number,closed:boolean)=>{
      const s=Math.abs(u);
      const arm=s>=25&&s<=34&&Math.abs(v)<=9&&(s===25||s===34||Math.abs(v)===9||black);
      const pad=s>=1&&s<=25&&v>=-14&&v<=-3&&(s===1||s===25||v===-3||v<=-13||black);
      const seat=closed&&!open&&s<=35&&v>=-3&&v<=15&&
        (v===-3&&s<=25||v===15||s===35||s===0);
      const axis=grid&&!closed&&u===14&&v>=(short?-14:-36)&&v<=15;
      return arm||pad&&(!missing||u<0)||seat||axis;
    };
    const sign=mirror?-1:1;
    return couch(x-91,(y-88)*sign,false)||!single&&couch(y-169,(x-197)*sign,true);
  };
  return pairedCushionSofas(bounds,ink,(x,y)=>({x,y}),p=>(!hole||p.x<180)&&(!gap||p.x<=135||p.x>=150));
}

describe('Paired sofas',()=>{
  it('requires matched arms, double back cushions and the seat panels of a perpendicular neighbour',()=>{
    for(const mirror of [false,true]){
      const sofas=lounge({mirror});
      expect(sofas).toHaveLength(2);
      const sign=mirror?-1:1;
      expect((sofas[0][3].y-sofas[0][0].y)*sign).toBeGreaterThan(0);
      expect((sofas[1][3].x-sofas[1][0].x)*sign).toBeGreaterThan(0);
    }
  });

  it('accepts a single grid line crossing a cushion only if the axis continues beyond it',()=>{
    expect(lounge({grid:true})).toHaveLength(2);
    expect(lounge({grid:true,short:true})).toHaveLength(0);
  });

  it('ignores solid fixtures, isolated cushions, missing panels and unsupported pairs',()=>{
    for(const options of [{black:true},{single:true},{missing:true},{open:true},{hole:true},{gap:true}]){
      expect(lounge(options)).toHaveLength(0);
    }
  });
});
