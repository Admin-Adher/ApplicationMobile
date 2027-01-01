import type {Point} from '../../../../lib/copilot/plan-intelligence';
type Color=[number,number,number];
type Panel=(q:Point[],from:number,to:number,body:Color,lid:Color)=>void;

// Rectangular well in local plan coordinates, landing on the last edge.
export function liftCar(q:Point[],cut:boolean,paint:Panel,empty=false){
  if(q.length!==4||!q.every(v=>Number.isFinite(v.x+v.y)))return;
  const [a,b,,d]=q;
  const at=(x:number,y:number)=>({x:a.x+x*(b.x-a.x)+y*(d.x-a.x),y:a.y+x*(b.y-a.y)+y*(d.y-a.y)});
  const box=(x:number,y:number,r:number,t:number,z:number,h:number,body:Color,lid:Color=body)=>
    paint([at(x,y),at(r,y),at(r,t),at(x,t)],z,h,body,lid);
  const dark:Color=[74,82,86],steel:Color=[153,161,162],silver:Color=[214,220,218],oak:Color=[174,135,94];
  const high=cut?.115:.79;
  box(0,0,1,1,0,.003,dark,[102,110,112]);
  if(!empty){
    box(.228,.105,.772,.855,.004,.014,steel,[209,203,189]);
    box(.228,.105,.772,.131,.014,high,steel,silver);
    for(const x of [.228,.746]){
      box(x,.131,x+.026,.855,.014,high,steel,silver);
      if(!cut)box(x+.004,.17,x+.022,.81,.24,.31,oak);
    }
  }else{
    for(const x of [.06,.925])box(x,.15,x+.015,.85,.005,high,dark,steel);
  }
  box(.217,empty?.985:.854,.783,1.15,.004,.018,steel,silver);
  for(const z of [1.01,1.075,1.125])box(.25,z,.75,z+.009,.018,.02,dark);
  for(const x of [.226,.689])box(x,empty?.986:.839,x+.085,1.15,.016,high,steel,silver);
  box(.31,1.02,.69,1.07,.018,high,dark);
  for(const x of [.31,.503])box(x,1.01,x+.187,1.085,.019,high+.002,steel,silver);
  if(!cut){
    if(!empty){
      for(let i=0;i<5;i++)box(.254+.1*i,.13,.35+.1*i,.14,.032,.745,oak);
      box(.255,.154,.745,.169,.31,.327,silver);
    }
    box(.217,1.08,.783,1.16,high,1,steel,silver);
    box(.698,1.15,.744,1.161,.32,.49,dark);
    box(.71,1.16,.732,1.166,.35,.37,silver);
    box(.71,1.16,.732,1.166,.43,.45,[214,173,108]);
  }
}
