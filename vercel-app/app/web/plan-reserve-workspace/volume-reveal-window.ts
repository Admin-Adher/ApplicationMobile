import type {Point} from '../../../../lib/copilot/plan-intelligence';
type RGB=[number,number,number];
// The plan fixes width and reveal depth only. Heights are illustrative.
export function revealWindow(a:Point,b:Point,gauge:number,sine:number,cut:boolean,blue:boolean,_deep:boolean,
  strip:(a:Point,b:Point,gauge:number,from:number,to:number,body?:RGB,lid?:RGB)=>void){
  if(!(sine>0))return;
  const dx=b.x-a.x,dy=(b.y-a.y)/sine,span=Math.hypot(dx,dy);
  if(!(span>.1&&gauge>0))return;
  const depth=gauge,fit=Math.min(1,depth/(span*.24));
  const p=(u:number,v=0)=>({x:a.x+dx*u-dy*v*fit,y:a.y+sine*(dy*u+dx*v*fit)});
  const metal:RGB=blue?[59,90,137]:[56,72,78],trim:RGB=blue?[139,161,205]:[153,168,166];
  const sill:RGB=blue?[202,215,244]:[219,214,199],glint:RGB=[215,241,245];
  const start=.32,end=.87;
  if(cut){
    strip(a,b,depth,0,.085,trim,sill);
    strip(p(.05),p(.95),.11*span*fit,.085,.118,metal,glint);
    for(const u of [0,1])strip(p(u-.056),p(u+.056),depth,0,.12);
    return;
  }
  strip(a,b,depth,0,start);
  strip(p(-.032),p(1.032),depth,start,start+.022,sill,[248,245,236]);
  for(const u of [0,1])strip(p(u-.056),p(u+.056),depth,0,1);
  strip(a,b,depth,end,1);
  for(const u of [.078,.922])strip(p(u-.028),p(u+.028),.145*span*fit,start+.022,end,metal,trim);
  strip(p(.1),p(.9),.145*span*fit,start+.022,start+.045,metal,trim);
  const top=end-.025;
  const bands=span>40?32:6;
  for(let i=0;i<bands;i++){
    const shade=5*i/(bands-1);
    const c:RGB=blue?[144+6*shade,174+6*shade,215+4*shade]:[135+9*shade,178+7*shade,190+6*shade];
    strip(p(.105),p(.895),.044*span*fit,start+.045+(top-start-.045)*i/bands,start+.045+(top-start-.045)*(i+1)/bands,c,glint);
  }
  for(const v of [-.04,.04])strip(p(.105,v),p(.895,v),span*.013*fit,top-.009,top,trim,metal);
  strip(p(.1),p(.9),.145*span*fit,top,end,metal,trim);
  strip(p(.84,-.093),p(.927,-.093),.048*span*fit,start+.23,start+.25,metal,trim);
}
