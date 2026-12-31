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
