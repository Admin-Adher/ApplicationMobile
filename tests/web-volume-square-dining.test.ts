import {describe,expect,it} from 'vitest';
import {squareDining} from '../vercel-app/app/web/plan-reserve-workspace/volume-square-dining';
import {contours} from '../vercel-app/app/web/plan-reserve-workspace/volume-seat-dining';

function drawing(angle:number,pitch:number,paired=false,change=''){
  const width=220,height=160,mask=new Uint8Array(width*height);
  const u=Math.cos(angle),v=Math.sin(angle);
  const half=paired?1:.5;
  function seat(s:number,t:number,omit=false){
    if(omit&&change==='missing')return false;
    const d=Math.abs(t);
    if(d>.285||s<.47||s>1.035)return false;
    const back=change!=='backs'&&(Math.abs(s-1)<.035||Math.abs(s-.9)<.035);
    return back||Math.abs(d-.25)<.035;
  }
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const dx=(x+.5-width/2)/pitch,dy=(y+.5-height/2)/pitch;
    const s=dx*u+dy*v,t=dy*u-dx*v,a=Math.abs(s),b=Math.abs(t);
    const top=change==='round'?Math.abs(Math.hypot(s,t)-.5)<.035:
      Math.abs(a-half)<.035&&b<=.535||Math.abs(b-.5)<.035&&a<=half+.035;
    const divider=paired&&change!=='divider'&&a<.035&&b<=.5;
    const backed=change==='backing'||change==='one row';
    const chairs=paired?(!backed||t>0)&&seat(b,a-.5,s>0&&t>0):seat(a,b,s>0)||seat(b,a);
    const backing=change==='backing'&&Math.abs(t+1)<.035&&a<=1.4;
    if(top||divider||chairs||backing)mask[y*width+x]=1;
  }
  const ink=(x:number,y:number)=>!!mask[y*width+x];
  const shapes=contours({left:0,top:0,right:width,bottom:height},ink);
  const point=(x:number,y:number)=>({x:(x-width/2)/pitch,y:(y-height/2)/pitch});
  return squareDining(ink,point,p=>{
    if(change==='no slab')return false;
    if(change==='table void')return Math.hypot(p.x,p.y)>.2;
    if(change==='seat void')return Math.abs(p.x*u+p.y*v)<.7;
    return true;
  },shapes);
}

describe('Small square table groups',()=>{
  it.each([[0,20],[Math.PI/4,20],[-Math.PI/4,24],[.24,22]])('checks the four corners and facing seats at %f radians',(a,pitch)=>{
    const {tables,chairs}=drawing(a,pitch);
    expect(tables).toHaveLength(1);
    expect(chairs).toHaveLength(4);
    for(const p of tables[0])expect(Math.abs(Math.hypot(p.x,p.y)-Math.SQRT1_2)).toBeLessThan(.08);
    for(const [back,front] of chairs)
      expect(Math.hypot(back.x,back.y)).toBeGreaterThan(Math.hypot(front.x,front.y));
  });

  it.each([0,Math.PI/2])('keeps a pair of touching panels together at %f radians',a=>{
    const {tables,chairs}=drawing(a,20,true);
    expect(tables).toHaveLength(1);
    expect(chairs).toHaveLength(4);
    for(const p of tables[0])expect(Math.abs(Math.hypot(p.x,p.y)-Math.sqrt(1.25))).toBeLessThan(.08);
    const row=drawing(a,20,true,'backing');
    expect(row.tables).toHaveLength(1);
    expect(row.chairs).toHaveLength(2);
  });

  it.each(['missing','backs','round','no slab','table void','seat void'])('rejects a square setting with %s',change=>{
    expect(drawing(Math.PI/4,20,false,change)).toEqual({tables:[],chairs:[]});
  });
  it.each(['missing','backs','one row','divider','no slab','table void'])('rejects a double setting with %s',change=>{
    expect(drawing(0,20,true,change)).toEqual({tables:[],chairs:[]});
  });
});
