import type {Point} from '../../../../lib/copilot/plan-intelligence';
type Color=[number,number,number];
// Both width and depth belong to the traced opening. Vertical extents
// are schematic. All trims terminate inside the two jambs.
export function sideGlass(a:Point,b:Point,gauge:number,sine:number,cut:boolean,blue:boolean,
  strip:(a:Point,b:Point,gauge:number,from:number,to:number,body?:Color,lid?:Color)=>void,pairedProfile=false){
  const dx=b.x-a.x,dy=b.y-a.y;
  if(!(sine>0&&gauge>0))return;
  const length=Math.hypot(dx,dy/sine);
  if(!(length>.1))return;
  const border=Math.min(.09,.18*gauge/length);
  const at=(u:number)=>({x:a.x+dx*u,y:a.y+dy*u});
  const frame:Color=blue?[81,103,148]:[68,79,85];
  const cap:Color=blue?[148,179,201]:[164,180,185];
  const glass:Color=blue?[165,196,231]:[163,204,215];
  const glint:Color=[217,242,246];
  const top=cut?.115:1;
  if(pairedProfile){
    const shift=(q:Point,k:number)=>({x:q.x-k*dy/sine/length,y:q.y+k*dx*sine/length});
    strip(a,b,gauge,0,.002,frame,cap);
    for(const k of [-.39,.39]){
      const offset=gauge*k;
      strip(shift(a,offset),shift(b,offset),gauge*.22,0,top,[203,202,198],[246,244,238]);
    }
    return;
  }
  strip(a,b,gauge,0,cut?.035:.055,frame,cap);
  for(const u of [0,1-border])strip(at(u),at(u+border),gauge,0,top,frame,cap);
  const start=at(border),end=at(1-border);
  if(cut){
    strip(start,end,gauge*.63,.035,.075,frame,frame);
    strip(start,end,gauge*.42,.075,.09,glass,glint);
    return;
  }
  strip(start,end,gauge*.45,.055,.085,frame,cap);
  strip(start,end,gauge*.19,.085,.93,glass,glint);
  strip(start,end,gauge*.45,.93,.95,frame,cap);
  strip(start,end,gauge,.95,1,frame,cap);
}
