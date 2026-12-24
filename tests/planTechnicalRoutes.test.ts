import {describe,expect,it} from 'vitest';
import type { PlanFeature } from '../lib/copilot/plan-intelligence';
import {fitTechnicalRoutes,type TechnicalLink} from '../lib/copilot/plan-technical-routes';

function fixture(){
  const view={width:1000,height:1000,transform:[1,0,0,1,0,0]};
  const sheet={width:1000,height:1000,pixels:new Uint32Array(1e6).fill(0xffffffff)};
  const ops={fnArray:[] as number[],argsArray:[] as unknown[][]};
  const paint=(x:number,y:number)=>{sheet.pixels[Math.floor(y)*1000+Math.floor(x)]=0xff000000;};
  const line=(x:number,y:number,u:number,v:number,visible=true)=>{
    ops.fnArray.push(91);
    ops.argsArray.push([20,[[0,x,y,1,u,v]]]);
    if(visible)for(let k=0;k<=1000;k++)paint(x+(u-x)*k/1000,y+(v-y)*k/1000);
  };
  const features:PlanFeature[]=[];
  for(const [y,size] of [[200,200],[400,100],[600,250]]){
    line(200,y-size/20,440,y-size/20);line(200,y+size/20,440,y+size/20);
    features.push({kind:'network',label:size+'x150 SA',id:'tag'+y,x:32,y:y/10,polygon:[{x:20,y:y/10},{x:44,y:y/10}]});
  }
  function bend(n:number){
    line(450,220,450,345);line(470,220,470,345);
    for(const radius of [10,30].slice(0,n))for(let j=0;j<=140;j++){
      const angle=Math.PI*j/280;
      paint(440+radius*Math.sin(angle),220-radius*Math.cos(angle));
    }
  }
  const last:PlanFeature={kind:'network',label:'200ø EA',id:'last',x:65.8,y:52};
  features.push(last);
  function arrow(){
    ops.fnArray.push(91);ops.argsArray.push([20,[[0,600,520,1,606,519,1,606,521,1,600,520,4]]]);
    line(600,520,645,520);
  }
  const links:TechnicalLink[]=[];
  return {features,last,bend,line,paint,arrow,links,fit:()=>fitTechnicalRoutes(view,ops,sheet,features,links)};
}
describe('Vector network routes',()=>{
  it('extends along both visible arcs, keeping the original label point and open ends',()=>{
    const f=fixture();f.bend(2);f.fit();
    const first=f.features[0];
    expect(first).toMatchObject({x:32,y:20,id:'tag200'});
    expect(first.polygon).toHaveLength(9);
    expect(first.polygon?.[0]).toEqual({x:20,y:20});
    expect(first.polygon?.at(-1)).toEqual({x:46,y:34.5});
  });
  it('ignores a crossing, a missing inner or outer edge and an inconsistent drawing scale',()=>{
    for(const n of [0,1,2]){
      const f=fixture();f.bend(n);f.line(320,125,320,350);
      if(n===2)f.features[1].label='600x150 SA';
      f.fit();
      expect(f.features[0].polygon).toHaveLength(2);
    }
  });
  it('follows a printed leader only to the uniquely corroborated pair of rails',()=>{
    for(const variant of ['ok','no leader','clipped','bad size','confirmed']){
      const f=fixture();
      if(variant!=='no leader')f.arrow();
      if(variant==='bad size')f.last.label='300ø EA';
      if(variant==='confirmed')f.last.confirmed=true;
      f.line(590,460,590,570);f.line(610,460,610,570,variant!=='clipped');
      f.fit();
      expect(f.last.polygon).toEqual(variant==='ok'?[{x:60,y:46},{x:60,y:57}]:undefined);
    }
  });
});

describe('Connections between distinct network features',()=>{
  it('requires two visible taper edges, matching services and unique ports',()=>{
    for(const variant of ['ok','other service','one edge','clipped','ambiguous']){
      const f=fixture();
      const next:PlanFeature={kind:'network',label:variant==='other service'?'100x150 EA':'100x150 SA',
        id:'next',x:56,y:20,polygon:[{x:46,y:20},{x:66,y:20}]};
      f.features.push(next);
      if(variant==='ambiguous')f.features.push({...next,id:'duplicate'});
      f.line(460,195,660,195);f.line(460,205,660,205);
      f.line(440,190,460,195);
      if(variant!=='one edge')f.line(440,210,460,205,variant!=='clipped');
      f.fit();
      expect(f.links,variant).toEqual(variant==='ok'?
        [{type:'transition',from:'tag200',to:'next',path:[{x:44,y:20},{x:46,y:20}]}]:[]);
      expect(next.polygon).toHaveLength(2);
    }
  });
  it('verifies both radii and a long straight leg between a reduction and an elbow',()=>{
    for(const variant of ['ok','broken','one radius']){
      const f=fixture();
      f.features.push({kind:'network',label:'100x150 SA',id:'small',x:46,y:43,
        polygon:[{x:46,y:34},{x:46,y:52}]});
      f.line(455,340,455,520);f.line(465,340,465,520);
      f.line(455,340,450,330);f.line(465,340,470,330);
      f.line(450,220,450,330);f.line(470,220,470,235);
      f.line(470,242,470,variant==='broken'?305:330);
      for(const r of variant==='one radius'?[30]:[10,30])for(let i=0;i<200;i++){
        const angle=i*Math.PI/400;
        f.paint(440+r*Math.sin(angle),220-r*Math.cos(angle));
      }
      f.fit();
      if(variant!=='ok')expect(f.links,variant).toEqual([]);
      else{
        expect(f.links).toHaveLength(1);
        expect(f.links[0].type).toBe('transition');
        expect(f.links[0].path).toHaveLength(9);
        expect(f.links[0].path[0]).toEqual({x:46,y:34});
        expect(f.links[0].path.at(-1)).toEqual({x:44,y:20});
      }
    }
  });
  it('requires a bevel and a separately drawn mouth at a branch',()=>{
    for(const variant of ['ok','no bevel','no mouth','other service']){
      const f=fixture();
      f.features.push({kind:'network',label:variant==='other service'?'200x250 EA':'200x250 SA',
        id:'main',x:45.3,y:25,polygon:[{x:45.3,y:12},{x:45.3,y:34}]});
      f.line(443,120,443,340);f.line(463,120,463,340);
      f.line(440,190,443,190);
      if(variant!=='no bevel')f.line(440,210,443,213);
      if(variant!=='no mouth')f.line(443,190,443,213);
      f.fit();
      expect(f.links,variant).toEqual(variant==='ok'?
        [{type:'branch',from:'tag200',to:'main',path:[{x:44,y:20},{x:45.3,y:20}]}]:[]);
    }
  });
  it('terminates at the near face of an enclosed unit with a printed flange or collars',()=>{
    for(const variant of ['flange','collars','one collar','no flange','open','note','ambiguous']){
      const f=fixture(),collars=variant.includes('collar'),face=collars?453:442;
      const unit:PlanFeature={id:'eq',kind:'equipment',label:variant==='note'?'ACCESS PANEL':'FCU-9',x:face/10+2.8,y:20};
      f.features.push(unit);
      if(variant==='ambiguous')f.features.push({...unit,id:'other'});
      f.line(face,186,face+56,186);f.line(face,214,face+56,214);
      f.line(face,186,face,214);
      if(variant!=='open')f.line(face+56,186,face+56,214);
      if(collars){
        f.line(444,189,face,189);
        if(variant==='collars')f.line(444,211,face,211);
      }else if(variant!=='no flange')f.line(441,190,441,210);
      f.fit();
      expect(f.links,variant).toEqual(['flange','collars'].includes(variant)?
        [{type:'equipment',from:'tag200',to:'eq',path:[{x:44,y:20},{x:face/10,y:20}]}]:[]);
    }
  });
});
