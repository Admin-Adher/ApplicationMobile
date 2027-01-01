import {describe,it,expect} from 'vitest';
import {prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {courtPockets} from '../vercel-app/app/web/plan-reserve-workspace/volume-court-pockets';

function fixture(scale:number){
  const width=1800,height=880,pixels=new Uint32Array(width*height).fill(0xff000000);
  const p=(u:number,v:number)=>({x:(301+scale*u)*100/width,y:(70+scale*v)*100/height});
  const line=(u:number,v:number,r:number,b:number)=>({a:p(u,v),b:p(r,b)});
  const box=(l:number,t:number,r:number,b:number)=>[p(l,t),p(r,t),p(r,b),p(l,b)];
  for(let i=0;i<1000;i++){
    const q=p(481.5,49+13*i/1000);
    pixels[Math.floor(q.y*height/100)*width+Math.floor(q.x*width/100)]=0xffffffff;
  }
  const outer=[[0,0],[1000,0],[1000,525],[987.5,525],[987.5,489.5],[887.5,489.5],[887.5,525],[0,525],
    [0,511],[-212,511],[-212,14],[0,14]].map(([x,y])=>p(x,y));
  const level={id:'court',label:'',width,height,rooms:[],pins:[],stairs:[],stairRuns:[],
    envelope:{kind:'garden',width:18,length:40,pool:16,depth:3,terrace:7,annex:4},
    structuralWalls:[line(0,1,996,1),line(478,66,532,66),line(364,65,364,118),line(493,377,493,402),
      line(886,416,886,525),line(899,410,899,489),line(493,-7,493,66)],
    terracePools:[box(-204,41,-109,480)],decks:[box(-212,14,0,511)],
    footprints:[outer,box(480.5,48.5,488.5,64.5),box(343.5,73.5,359.5,86.5),
      box(478.5,378.5,489.5,395.5),box(887.5,434.5,894.5,450.5),box(214,221,243,259)]
  } as VolumeLevel;
  return {sheet:{width,height,pixels},level,p,box,line};
}

describe('garden plan wall recesses',()=>{
  it.each([.8,1,1.3])('retains the survey and the real floor opening at %s',s=>{
    const {sheet,level,p}=fixture(s);
    const fixed=courtPockets(sheet,level);
    expect(fixed.slabRepairs).toHaveLength(4);
    expect(fixed.footprints).toBe(level.footprints);
    expect(fixed.serviceVoids).toHaveLength(6);
    expect(fixed.liningInserts).toHaveLength(3);
    expect(fixed.structuralWalls![6].a.y).toBeCloseTo(p(493,1).y);
    const project=(l:VolumeLevel)=>projectVolumes(prepareVolumes([l],l.id),
      {yaw:-45,elevation:74,dx:0,dy:0,zoom:1},700,420,l.id,false)[0];
    const scene=project(JSON.parse(JSON.stringify(fixed)));
    expect(scene.footprints.map(q=>q.length)).toEqual([12,4]);
    expect(scene.liningInserts).toHaveLength(3);
    expect(scene.serviceVoids).toHaveLength(6);
    expect(courtPockets(sheet,fixed)).toBe(fixed);
    expect(project({...fixed,slabRepairs:[level.footprints![0]]}).footprints).toHaveLength(6);
  });
  it('recovers a dimension joined to the edge of a passage on re-extraction',()=>{
    const {level,sheet,p}=fixture(.9);
    level.footprints![2]=[[345,73],[344,74],[344,77],[344,86],[355,86],[355,114],
      [363,114],[363,91],[359,91],[359,73]].map(([x,y])=>p(x,y));
    expect(courtPockets(sheet,level).slabRepairs).toContain(level.footprints![2]);
  });
  it.each(['split','unbroken','measured','untitled'])('checks the vestibule dimension chain %s',type=>{
    const {sheet,level,p,line}=fixture(1);
    const marks=[[823,358,'MANTENER'],[867,354,'ALINEAR'],[813,358,'1.20'],[813,449,'4.90'],[775,383,'VESTIBULO']] as const;
    const notes=marks.map(([u,v,label]):[number,number,string]=>[p(u,v).x,p(u,v).y,label]);
    const lead=line(832,340,832,523),stub=line(831,341,886,341);
    const real=line(913,319,932,319),leaf=line(802,341,826,341);
    level.doors=type==='unbroken'?[real]:[real,leaf];
    level.structuralWalls!.push(lead,stub,...(type==='unbroken'?[line(799,341,827,341)]:
      [line(799,341,802,341),{...line(826,341,827,341),widthPct:type==='measured'?.2:undefined}]));
    for(let i=0;i<1000;i++){
      const clear=(x:number,y:number)=>{
        const t=p(x,y);
        sheet.pixels[Math.floor(t.y*sheet.height/100)*sheet.width+Math.floor(t.x*sheet.width/100)]=0xffffffff;
      };
      for(const y of [338.5,339.5,342.5,343.5])clear(800+72*i/1000,y);
      clear(833.5,345+172*i/1000);
    }
    const fixed=courtPockets(sheet,level,type==='untitled'?[]:notes);
    if(type==='measured'||type==='untitled'){
      expect(fixed.doors).toContain(leaf);
      expect(fixed.structuralWalls).toContain(lead);
    }else{
      expect(fixed.doors).toEqual([real]);
      expect(fixed.structuralWalls).not.toContain(lead);
    }
  });
  it.each(['stairs','access','furniture','uncertain','no print','scope'])('rejects %s',reason=>{
    const {sheet,level,box,line}=fixture(1);
    if(reason==='stairs')level.stairs!.push(box(457,212,496,263));
    if(reason==='access')level.doors=[line(484,48,484,65)];
    if(reason==='furniture')level.consoles=[box(345,71,360,87)];
    if(reason==='uncertain')level.footprints!.splice(2,1);
    if(reason==='no print')sheet.pixels.fill(0xffffffff);
    if(reason==='scope')delete level.envelope;
    expect(courtPockets(sheet,level)).toBe(level);
  });
});
