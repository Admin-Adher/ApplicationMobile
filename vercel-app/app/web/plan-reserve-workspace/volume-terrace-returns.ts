type P={x:number;y:number};
type Slider={a:P;b:P;panels?:number;stagger?:number;gauge?:number};

// Deck corners describe the outside of the slab. Use the actual jamb
// faces to carry both side walls inwards, independently of camera yaw.
export function terraceReturns(deck:P[],sliders:Slider[],sine:number){
  if(deck.length!==4||sine<.01)return;
  const [a,b,c,d]=deck;
  const dx=d.x-a.x,dy=(d.y-a.y)/sine,size=Math.hypot(dx,dy);
  if(size<1)return;
  const along=(p:P)=>((p.x-a.x)*dx+(p.y-a.y)*dy/sine)/size;
  const normal=(p:P)=>((p.y-a.y)*dx/sine-(p.x-a.x)*dy)/size;
  // These are projected lengths. A fixed pixel tolerance makes the
  // junction switch back to a centred wall as the user zooms in.
  // Allow sub-per-mille drafting drift, but not a skew terrace.
  const length=normal(b),tolerance=size*.00035;
  if(length<=0||Math.abs(along(b))>tolerance||Math.abs(along(c)-size)>tolerance||Math.abs(normal(c)-length)>tolerance)return;
  const rows=sliders.filter(s=>s.stagger&&s.gauge&&Math.abs(normal(s.a))<s.gauge&&
    Math.abs(normal(s.b)-normal(s.a))<tolerance&&along(s.a)>0&&along(s.b)<size&&along(s.b)-along(s.a)>size*.25)
    .sort((u,v)=>along(u.a)-along(v.a));
  if(!rows.length||rows.length>2)return;
  const first=rows[0],last=rows[rows.length-1];
  if(first===last){
    if(first.panels!==5&&first.panels!==6)return;
  }else if(first.panels!==3||(last.panels!==3&&last.panels!==2)||
    first.stagger===last.stagger||along(first.b)>=along(last.a)||Math.abs(normal(first.a)-normal(last.a))>tolerance)return;
  const l=along(first.a),r=size-along(last.b),edge=first.gauge!*.45;
  if(Math.min(l,r)<edge||Math.max(l,r)>size*.06||edge>length*.12)return;
  const at=(u:number,v:number)=>({x:a.x+(dx*u-dy*v)/size,y:a.y+sine*(dy*u+dx*v)/size});
  return [{a:at(l/2,0),b:at(l/2,length-edge),width:l},
    {a:at(0,length-edge/2),b:at(size,length-edge/2),width:edge},
    {a:at(size-r/2,0),b:at(size-r/2,length-edge),width:r}];
}
