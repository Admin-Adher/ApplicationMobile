import {describe,expect,it} from 'vitest';
import {meetingDining} from '../vercel-app/app/web/plan-reserve-workspace/volume-meeting-dining';
import {contours} from '../vercel-app/app/web/plan-reserve-workspace/volume-seat-dining';

function drawing(n:number,vertical:boolean,change=''){
  const width=260,mask=new Uint8Array(width*width);
  for(let y=0;y<width;y++)for(let x=0;x<width;x++){
    const s=((vertical?y:x)+.5-130)/24,t=((vertical?x:y)+.5-130)/24;
    const a=Math.abs(s),b=Math.abs(t);
    const top=a<n/2+.03&&Math.abs(b-.77)<.035;
    const end=b<.8&&(Math.abs(a-n/2)<.035||n===8&&change!=='divider'&&a<.035);
    const k=Math.round(s+n/2-.5),q=Math.abs(s+n/2-.5-k);
    const frame=q<=.35&&((Math.abs(q-.32)<.035&&b>=.84&&b<1.6)||
      Math.abs(b-.85)<.035||Math.abs(b-1.42)<.035||change!=='back'&&Math.abs(b-1.58)<.035);
    const seat=k>=0&&k<n&&frame&&!(change==='missing'&&k===1&&t<0);
    if((top||end)&&change!=='top'||seat)mask[y*width+x]=1;
  }
  const ink=(x:number,y:number)=>!!mask[y*width+x];
  const shapes=contours({left:0,top:0,right:width,bottom:width},ink);
  const point=(x:number,y:number)=>({x:x-130,y:y-130});
  return meetingDining(ink,point,p=>{
    if(change==='no slab')return false;
    if(change==='seat void')return !(p.x>28&&p.y>23);
    return true;
  },shapes);
}

describe('Opposite rows of conference seating',()=>{
  it.each([4,8])('keeps the printed panels and %i chairs on each side',n=>{
    for(const vertical of [false,true]){
      const {tables,chairs}=drawing(n,vertical);
      expect(tables).toHaveLength(n/4);
      expect(chairs).toHaveLength(n*2);
      for(const [back,front] of chairs)
        expect(Math.hypot(back.x,back.y)).toBeGreaterThan(Math.hypot(front.x,front.y));
    }
  });
  it.each(['missing','back','top','divider','no slab','seat void'])('rejects unsupported panels (%s)',change=>{
    expect(drawing(8,false,change)).toEqual({tables:[],chairs:[]});
  });
});
