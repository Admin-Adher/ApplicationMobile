import {describe,expect,it} from 'vitest';
import {bedroomCasework} from '../vercel-app/app/web/plan-reserve-workspace/volume-bedroom-casework';
import {prepareVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function room(rotate=false,twin=false){
  const width=2000,height=500;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  const x=(u:number,v:number)=>width/2+(rotate?v:u);
  const y=(u:number,v:number)=>height/2+(rotate?u:v);
  const at=(u:number,v:number)=>({x:x(u,v)*100/width,y:y(u,v)*100/height});
  const rect=(a:number,b:number,c:number,d:number)=>[at(a,b),at(a,d),at(c,d),at(c,b)];
  const mark=(u:number,v:number,color=0xffaaaaaa)=>{pixels[y(u,v)*width+x(u,v)]=color;};
  const light=(v:number,edge=true)=>{
    for(let i=-3;i<=3;i++)for(let j=-3;j<=3;j++)if(Math.hypot(i,j)<=3.3)mark(5+i,v+j,0xff111111);
    if(edge)for(let i=-5;i<=5;i++)mark(10,v+i);
  };
  const cabinet=(hatch=true)=>{
    for(let v=-35;v<35;v++){
      mark(74,v);mark(85,v,0xff222222);
      if(hatch)for(let u=76;u<84;u++)if((v-u)%6===0)mark(u,v);
    }
  };
  const second=(pillows=true)=>{
    light(22);light(66);
    for(let u=12;u<=44;u++)if(u%12<7){mark(u,29);mark(u,59);}
    for(let v=29;v<=59;v++)if(v%12<7)mark(44,v);
    if(pillows)for(const sign of [-1,1]){
      for(let v=2;v<13;v++)mark(10,44+v*sign);
      for(let u=1;u<=10;u++)mark(u,44+2*sign);
    }
  };
  const half=twin?15:20;
  const level:VolumeLevel={width,height,id:'one',label:'',pins:[],rooms:[],
    structuralWalls:[],footprints:[rect(-40,-100,130,100)],beds:[rect(0,-half,44,half)],
    bedroomOwners:{beds:['room'],consoles:[],nightstands:[]}};
  const sheet={width,height,pixels};
  const detect=()=>bedroomCasework(sheet,level);
  return {sheet,level,light,cabinet,detect,rect,at,second};
}

describe('bedroom casework from local print',()=>{
  it('orients drawer fronts into the room and keeps one shared cabinet',()=>{
    for(const mirror of [false,true]){
      const {light,cabinet,detect,level,sheet}=room(mirror);
      light(-29);light(29);cabinet();
      const model=detect();
      expect(model.nightstands).toHaveLength(2);
      expect(model.consoles).toHaveLength(1);
      expect(model.bedroomOwners?.nightstands).toEqual(['room','room']);
      expect(model.bedroomOwners?.consoles).toEqual(['room']);
      expect(level.nightstands).toBeUndefined();
      expect(level.bedroomOwners?.nightstands).toHaveLength(0);
      expect(model.beds).toEqual(level.beds);
      expect(bedroomCasework(sheet,model)).toBe(model);
      const axis=mirror?'y':'x';
      const [a,,,d]=model.consoles![0];
      expect(a[axis]).toBeLessThan(d[axis]);
      const [floor]=prepareVolumes([model],model.id);
      expect(floor.nightstands).toHaveLength(2);
      expect(floor.consoles).toHaveLength(1);
    }
  });
  it('requires independent evidence for both sides and diagonal hatch at the foot',()=>{
    const {light,cabinet,detect,level}=room();
    expect(detect()).toBe(level);
    light(-28,false);cabinet(false);
    expect(detect()).toBe(level);
    light(29);
    const model=detect();
    expect(model.nightstands).toHaveLength(1);
    expect(model.consoles).toHaveLength(0);
  });
  it('respects slab holes, walls, passages and previously placed fittings',()=>{
    const {light,cabinet,detect,level,rect,at}=room();
    light(29);light(-29);cabinet();
    level.footprints!.push(rect(7,26,9,29));
    level.passages=[{a:at(7,-40),b:at(7,-20)}];
    level.structuralWalls=[{a:at(77,-40),b:at(77,40)}];
    expect(detect()).toBe(level);
    level.structuralWalls=[];
    level.wardrobes=[rect(71,-30,82,30)];
    expect(detect()).toBe(level);
  });
  it('recovers a second measured mattress only with its own sides, foot and paired pillows',()=>{
    for(const complete of [false,true]){
      const {second,level,detect,sheet}=room(false,true);
      second(complete);
      const model=detect();
      expect(model.beds).toHaveLength(complete?2:1);
      expect(model.nightstands).toHaveLength(complete?2:1);
      expect(model.bedroomOwners?.beds).toHaveLength(complete?2:1);
      expect(bedroomCasework(sheet,model)).toBe(model);
      expect(level.beds).toHaveLength(1);
    }
  });
  it('rejects invalid rasters and unsafe inputs',()=>{
    const {sheet,level,light,detect}=room();
    light(28);
    expect(bedroomCasework({...sheet,width:1},level)).toBe(level);
    level.beds=Array(80).fill(level.beds![0]);
    expect(detect()).toBe(level);
  });
});
