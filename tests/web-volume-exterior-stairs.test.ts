import {describe,expect,it} from 'vitest';
import {outsideRuns} from '../vercel-app/app/web/plan-reserve-workspace/volume-exterior-stairs';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import {prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import type {PlanAnalysis} from '../lib/copilot/plan-intelligence';

function paths(missing='',mirror=false,words=['DOWN','UP']){
  const width=760,height=430,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const xPos=(x:number)=>mirror?width-x:x;
  const p=(x:number,y:number)=>({x:xPos(x)*100/width,y:y*100/height});
  const rect=(x:number,a:number)=>[p(x,25),p(a,25),p(a,404),p(x,404)];
  const lines:PlanAnalysis['lines']=[];
  const rings=[rect(10,100),rect(290,440),rect(630,750)];
  function stroke(x:number,y:number,a:number,b:number){
    const len=Math.hypot(a-x,b-y);
    for(let i=0;i<=len;i+=.3)for(const d of [-.6,0,.6]){
      const u=xPos(x+(a-x)*i/len+d*(b-y)/len),v=y+(b-y)*i/len-d*(a-x)/len;
      pixels[Math.floor(v)*width+Math.floor(u)]=0xff161616;
    }
  }
  function flight(x:number,y:number,angle:number,n:number){
    const c=Math.cos(angle),s=Math.sin(angle);
    const pos=(t:number,d:number):[number,number]=>[x+t*c+d*s,y+t*s-d*c];
    for(let i=0;i<=n;i++)stroke(...pos(i*6,-12),...pos(i*6,12));
    for(const d of [-12,0,12])if(d||missing!=='spine')stroke(...pos(0,d),...pos(n*6,d));
  }
  for(const x of [160,500]){
    for(const [index,t] of [p(x,160),p(x+67,164)].entries())lines.push([t.x,t.y,words[index]]);
    if(missing!=='far')stroke(x-60,88,x+130,88);
    if(missing!=='near')stroke(x-60,150,x+130,150);
    flight(x,160,Math.PI/2,10);
    const angle=Math.PI*70/180;
    if(missing!=='tail')flight(x+15*Math.cos(angle),235+15*Math.sin(angle),angle,missing==='unequal'&&x>300?8:12);
    flight(x+67,164,Math.PI/2,missing==='few'?4:6);
    if(['break','diagonal','noTread','continuation'].includes(missing)||(missing==='one'&&x<300)){
      const cx=x+67;
      if(missing!=='noTread')stroke(cx-11,206,cx-3,206);
      if(missing==='diagonal')stroke(cx-12,212,cx+12,200);
      else {
        stroke(cx-12,212,cx-2,207);
        stroke(cx-2,207,cx-1,203);
        stroke(cx-1,203,cx+1,209);
        stroke(cx+1,209,cx+2,205);
        stroke(cx+2,205,cx+12,200);
      }
      if(missing==='continuation')stroke(cx+2,206,cx+12,206);
    }
  }
  const level:VolumeLevel={id:'a',label:'A',width,height,pins:[],rooms:[],footprints:rings,
    structuralWalls:rings.map(r=>({a:r[0],b:r[1]}))};
  return {sheet:{width,height,pixels},lines,rings,p,level};
}

describe('Exterior flights between detached slabs',()=>{
  it.each([[false,'BAJA','SUBE'],[true,'DESCENTE','MONTÉE'],[true,'B','S']] as const)(
    'fits both bearings and stops at the last printed tread (%s %s %s)',(mirror,d,u)=>{
      const {sheet,lines,rings}=paths('',mirror,[d,u]);
      const pairs=outsideRuns(sheet,lines,rings);
      expect(pairs).toHaveLength(2);
      for(const {whole,partial,bridge} of pairs!){
        expect(whole.steps).toBe(22);
        expect(whole.lowerSteps).toBe(12);
        expect(whole.tail[3].x-whole.tail[0].x).toBeCloseTo((mirror?-1:1)*72*Math.cos(Math.PI*70/180)*100/760,0);
        expect(partial.steps).toBe(6);
        expect(bridge).toHaveLength(4);
      }
    });
  it.each(['spine','near','far','tail','unequal','few'])('rejects missing or contradictory evidence (%s)',missing=>{
    const {sheet,lines,rings}=paths(missing);
    expect(outsideRuns(sheet,lines,rings)).toBeUndefined();
  });
  it('does not infer a third bank or direction from the flights alone',()=>{
    const {sheet,lines,rings}=paths();
    expect(outsideRuns(sheet,lines.slice(1),rings)).toBeUndefined();
    expect(outsideRuns(sheet,lines,rings.slice(1))).toBeUndefined();
    expect(outsideRuns(sheet,[...lines,lines[0]],rings)).toBeUndefined();
    expect(outsideRuns({...sheet,pixels:new Uint32Array(2)},lines,rings)).toBeUndefined();
  });
  it('preserves the original slabs, partial review and projected landing',()=>{
    const {sheet,lines,level}=paths();
    const before=JSON.stringify(level);
    const result=auditVolume(sheet,level,{lines,automatic:['wall','outline']});
    expect(JSON.stringify(level)).toBe(before);
    expect(result.level.footprints).toBe(level.footprints);
    expect(result.report.issues).toContainEqual({kind:'stairs',status:'review',count:2});
    const floors=prepareVolumes([result.level],'a');
    expect(floors[0].stairs).toHaveLength(4);
    expect(floors[0].stairRuns[0]).toMatchObject({steps:22,arrival:true,ascent:-1});
    expect(floors[0].stairRuns[1]?.exterior?.visibleFraction).toBeCloseTo(6/22);
    const view=projectVolumes(floors,{yaw:137,elevation:40,zoom:1,dx:0,dy:0},800,400,'a',false,false)[0];
    const projected=view.stairRuns[0]?.exterior;
    expect(projected?.tail).toHaveLength(4);
    expect(projected?.bridge).not.toEqual(floors[0].stairRuns[0]?.exterior?.bridge);
    expect(projected?.entry.every(t=>Number.isFinite(t.x+t.y))).toBe(true);
  });
  it.each([false,true])('accepts a zigzag with a clipped tread and retains only full steps (mirror %s)',mirror=>{
    const {sheet,lines,level}=paths('break',mirror);
    const result=auditVolume(sheet,level,{lines});
    expect(result.report.coverage?.stairCuts).toBe(2);
    expect(result.report.issues.filter(i=>i.kind==='stairs')).toEqual([{kind:'stairs',status:'corrected',count:4}]);
    expect(result.level.stairRuns?.map(q=>q.steps)).toEqual([22,6,22,6]);
    expect(result.level.footprints).toBe(level.footprints);
    expect(result.level.stairRuns?.[1].exterior?.entry.slice(2)).toEqual(result.level.stairs?.[1].slice(0,2).reverse());
  });
  it('keeps the other well in review when only one break is printed',()=>{
    const {sheet,lines,level}=paths('one');
    const result=auditVolume(sheet,level,{lines});
    expect(result.report.coverage?.stairCuts).toBe(1);
    expect(result.report.issues).toContainEqual({kind:'stairs',status:'review',count:1});
  });
  it.each(['diagonal','noTread','continuation'])('retains the alert for an ambiguous end (%s)',kind=>{
    const {sheet,lines,level}=paths(kind);
    const report=auditVolume(sheet,level,{lines}).report;
    expect(report.coverage?.stairCuts).toBeUndefined();
    expect(report.issues).toContainEqual({kind:'stairs',status:'review',count:2});
  });
  it('rejects conflicts and preserves explicit checks',()=>{
    const {sheet,lines,level,p}=paths();
    expect(auditVolume(sheet,level,{lines,watch:['stairs']}).level.stairs).toBeUndefined();
    expect(auditVolume(sheet,level,{lines,conservative:true}).level.stairs).toBeUndefined();
    const door={a:p(135,180),b:p(185,180)};
    expect(auditVolume(sheet,{...level,doors:[door]},{lines}).level.stairs).toBeUndefined();
    expect(auditVolume(sheet,{...level,structuralWalls:[door]},{lines}).level.stairs).toBeUndefined();
  });
});
