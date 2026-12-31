import {serviceFloor,trimAddedCorners} from '../vercel-app/app/web/plan-reserve-workspace/volume-footprint';
import {describe,expect,it} from 'vitest';
import {serviceEquipment} from '../vercel-app/app/web/plan-reserve-workspace/volume-service-equipment';
import {prepareVolumes,projectVolumes,initialCamera} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const labels:[number,number,string][]=[[72,18,'BODEGA'],[79,24,'BODEGA'],[81,37,'ENFRIADOR'],[82,44,'ENFRIADOR'],[82,54,'COCINA']];
function drawing(count=6,ink=0xff999999){
  const width=1600,height=250,pixels=new Uint32Array(width*height).fill(0xffffffff);
  for(let n=0;n<count;n++){
    const put=(x:number,y:number)=>{pixels[(80+y)*width+120+n*40+x]=ink;};
    for(let i=0;i<=26;i++){
      put(i,0);put(i,18);
      if(i<=18){put(0,i);put(26,i);}
      if(n===0){put(i,Math.round(i*18/26));put(i,Math.round((26-i)*18/26));}
    }
  }
  return {width,height,pixels};
}
describe('service area layouts',()=>{
  it('distinguishes a braced shelf from generic units and keeps the footprint through projection',()=>{
    const sheet=drawing();
    const fit=serviceEquipment(sheet,labels,()=>true);
    expect(fit.racks).toHaveLength(1);
    expect(fit.equipment).toHaveLength(5);
    const level={id:'a',label:'',width:sheet.width,height:sheet.height,pins:[],rooms:[],
      footprints:[[{x:2,y:5},{x:85,y:5},{x:85,y:80},{x:2,y:80}]],structuralWalls:[],...fit};
    const scene=projectVolumes(prepareVolumes([level],level.id),initialCamera,820,510,level.id,false,false);
    expect(scene[0].racks).toHaveLength(1);
    expect(scene[0].equipment).toHaveLength(5);
  });
  it('requires local evidence, enough service labels, and repeated outlines',()=>{
    expect(serviceEquipment(drawing(),[],()=>true).equipment).toHaveLength(0);
    expect(serviceEquipment(drawing(),labels.slice(1),()=>true).racks).toHaveLength(0);
    expect(serviceEquipment(drawing(3),labels,()=>true).equipment).toHaveLength(0);
    expect(serviceEquipment(drawing(6,0xff111111),labels,()=>true).equipment).toHaveLength(0);
  });
  it('rejects overlaps and checks the drawing bounds before sampling',()=>{
    const sheet=drawing();
    expect(serviceEquipment(sheet,labels,()=>false).racks).toHaveLength(0);
    expect(serviceEquipment(sheet,labels,q=>q[0].x>8).equipment).toHaveLength(5);
    expect(serviceEquipment({...sheet,width:4200},labels,()=>true).equipment).toHaveLength(0);
  });
});

describe('equipment within an enclosed service cell',()=>{
  function cell(){
    const width=400,height=300,pixels=new Uint32Array(width*height).fill(0xffffffff);
    const slab=new Uint8Array(width*height);
    for(let i=40;i<260;i++)slab.fill(1,i*width+20,i*width+380);
    for(let i=126;i<154;i++)for(let j=186;j<214;j++){
      slab[i*width+j]=0;
      if(j%4===0)pixels[i*width+j]=0xffaaaaaa;
    }
    const box=(cx:number)=>[{x:cx-1,y:45},{x:cx+1,y:45},{x:cx+1,y:48},{x:cx-1,y:48}];
    const units=Array.from({length:12},(_,i)=>box(20+i*3));
    return {sheet:{width,height,pixels},slab,units};
  }
  it('requires ink, a unit centre and contact with the known slab',()=>{
    const {sheet,slab,units}=cell();
    expect(serviceFloor(sheet,slab,labels,units)).toHaveLength(1);
    expect(slab[140*sheet.width+200]).toBe(0);
    expect(serviceFloor(sheet,slab,labels,units.filter((_,i)=>i!==10))).toBeUndefined();
    expect(serviceFloor(sheet,slab,labels,units.map(q=>q.map(p=>({...p,x:p.x*.5}))))).toBeUndefined();
    expect(serviceFloor(sheet,new Uint8Array(slab.length),labels,units)).toBeUndefined();
    sheet.pixels.fill(0xffffffff);
    expect(serviceFloor(sheet,slab,labels,units)).toBeUndefined();
  });
  it('keeps explicitly marked voids open',()=>{
    const {sheet,slab,units}=cell();
    expect(serviceFloor(sheet,slab,[...labels,[50,46,'VACÍO']],units)).toBeUndefined();
  });
});

describe('a service room between aligned wall bands',()=>{
  function layout(breach=false){
    const width=1000,height=800,pixels=new Uint32Array(width*height).fill(0xffffffff);
    const slab=new Uint8Array(width*height);
    for(let y=300;y<=450;y++){
      for(let x=400;x<=520;x++){
        if(x<403||x>517||y<303||y>447&&(!breach||x<432||x>488))pixels[y*width+x]=0xff111111;
        if(y<360)slab[y*width+x]=1;
      }
    }
    const units=Array.from({length:12},(_,i)=>{
      const x=41+i%6*1.9,y=i<6?41:51;
      return [{x,y},{x:x+1,y},{x:x+1,y:y+1},{x,y:y+1}];
    });
    return {sheet:{width,height,pixels},slab,units};
  }
  it('keeps the existing coordinates and closes only the verified room',()=>{
    const {sheet,slab,units}=layout();
    const result=serviceFloor(sheet,slab,labels,units);
    expect(result).toHaveLength(1);
    expect(Math.max(...result![0].map(p=>p.y*sheet.height/100))).toBeCloseTo(451);
    expect(slab[440*sheet.width+440]).toBe(0);
  });
  it('does not bridge a broken rim, a void, or an unsupported half',()=>{
    const {sheet,slab,units}=layout();
    expect(serviceFloor(layout(true).sheet,slab,labels,units)).toBeUndefined();
    expect(serviceFloor(sheet,slab,[...labels,[45,49,'SHAFT']],units)).toBeUndefined();
    expect(serviceFloor(sheet,slab,labels,units.map(q=>q.map(p=>({...p,y:p.y>50?p.y-8:p.y}))))).toBeUndefined();
  });
});

describe('contact between equipment repairs and existing room references',()=>{
  it('withdraws only the inferred corner in each orientation without mutating either mask',()=>{
    for(const [prior,added] of [[5,10],[10,5],[6,9],[9,6]]){
      const slab=new Uint8Array(16);
      slab[prior]=1;
      const result=slab.slice();
      result[added]=1;
      expect(trimAddedCorners(result,slab,4)).toEqual(slab);
      expect(result[added]).toBe(1);
      expect(slab[prior]).toBe(1);
    }
  });
  it('preserves pre-existing corners, shared edges and row breaks',()=>{
    const slab=Uint8Array.from([0,0,0,1,1,0,0,0,0,0,0,1]);
    expect(trimAddedCorners(slab,slab,4)).toBeUndefined();
    const edge=slab.slice();
    edge[5]=1;
    expect(trimAddedCorners(edge,slab,4)).toBeUndefined();
    const many=Uint8Array.from({length:400},(_,i)=>(i+Math.floor(i/20))%2);
    expect(trimAddedCorners(many,new Uint8Array(400),20)).toBeUndefined();
  });
});
