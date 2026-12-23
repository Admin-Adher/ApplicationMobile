import {scanPaths} from './magnet-vector.js';
import {scanInk} from './magnet-raster.js';

const MAX_LINES=12000;
const empty=()=>({lines:[],source:'none'});

// Clip the segment parametrically. Clamping its two endpoints independently
// would create a new angle when a diagonal crosses the crop box.
function collector(height){
  const sheet=[0,0,1000,height];
  let items=new Map(),minLength2=2.5**2;
  function trim(){
    const best=Array.from(items).sort((a,b)=>b[1].length2-a[1].length2).slice(0,MAX_LINES);
    items=new Map(best);
    minLength2=best.at(-1)[1].length2;
  }
  function add(x,y,u,v,[left,top,right,bottom]=sheet,inkWidth=0){
    if(!(right>left&&bottom>top))return;
    const dx=u-x,dy=v-y;
    let lo=0,hi=1;
    if(dx){
      lo=Math.max(lo,((dx>0?left:right)-x)/dx);
      hi=Math.min(hi,((dx>0?right:left)-x)/dx);
    }else if(x<left||x>right)return;
    if(dy){
      lo=Math.max(lo,((dy>0?top:bottom)-y)/dy);
      hi=Math.min(hi,((dy>0?bottom:top)-y)/dy);
    }else if(y<top||y>bottom)return;
    const length2=(hi-lo)**2*(dx*dx+dy*dy);
    if(!(hi>lo&&length2>=minLength2&&Number.isFinite(length2)))return;
    const a={x:x+dx*lo,y:y+dy*lo},b={x:x+dx*hi,y:y+dy*hi};
    const p=Math.round(a.x*10)+','+Math.round(a.y*10),q=Math.round(b.x*10)+','+Math.round(b.y*10);
    const key=p<q?p+' '+q:q+' '+p;
    if(!items.has(key))items.set(key,{a,b,length2,inkWidth});
    if(items.size>=MAX_LINES*2)trim();
  }
  return {
    add,get count(){return items.size;},
    lines(){if(items.size>MAX_LINES)trim();return Array.from(items.values(),({a,b,inkWidth})=>inkWidth?{a,b,raster:true,inkWidth}:{a,b});},
  };
}

async function scanPage(page,base,signal,emit,checkpoint){
  // The viewer's canvas is a zoom tile. Render the whole sheet separately
  // without annotations, under 2.4 MP even for A0 or a high-DPI phone.
  const scale=Math.min(1920/Math.max(base.width,base.height),Math.sqrt(2_400_000/(base.width*base.height)));
  const viewport=page.getViewport({scale}),units=1000/viewport.width;
  const canvas=document.createElement('canvas');
  canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
  const canvasContext=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
  const task=page.render({canvasContext,viewport,background:'#fff',annotationMode:0});
  const cancel=()=>task.cancel();
  signal?.addEventListener('abort',cancel,{once:true});
  let image;
  try{
    await task.promise;
    await checkpoint();
    image=canvasContext.getImageData(0,0,canvas.width,canvas.height);
  }finally{
    signal?.removeEventListener('abort',cancel);
    canvas.width=canvas.height=0;
  }
  await scanInk(image,(x,y,u,v,width)=>emit(x*units,y*units,u*units,v*units,undefined,width*units),checkpoint);
}

// Both axes use the displayed PDF width as 1000 SVG units. No document,
// image or operator list is retained here. The editor owns the page cache.
export async function detectPlanLines(viewer,{signal}={}){
  const {doc,pageNumber,documentVersion}=viewer;
  function check(){
    if(signal?.aborted||viewer.doc!==doc||viewer.pageNumber!==pageNumber||viewer.documentVersion!==documentVersion)
      throw new DOMException('Analyse interrompue','AbortError');
  }
  let deadline=performance.now()+8;
  async function checkpoint(){
    check();
    if(performance.now()>=deadline){
      await new Promise(resolve=>setTimeout(resolve,0));
      check();deadline=performance.now()+8;
    }
  }
  check();
  if(!doc)return empty();
  const page=await doc.getPage(pageNumber);
  check();
  const base=page.getViewport({scale:1}),ratio=base.height/base.width;
  if(!Number.isFinite(ratio)||ratio<=0||ratio>100)return empty();
  const viewport=page.getViewport({scale:1000/base.width});
  const out=collector(viewport.height);
  let scan=true;
  try{
    const layers=await doc.getOptionalContentConfig?.();
    check();
    scan=await scanPaths(page,viewport,layers,out.add,checkpoint);
  }catch{check();}
  const vector=out.count;
  if((!vector||scan&&vector<MAX_LINES)&&typeof document!=='undefined'){
    try{await scanPage(page,base,signal,out.add,checkpoint);}catch{check();}
  }
  check();
  const lines=out.lines();
  const source=!lines.length?'none':!vector?'raster':lines.some(l=>l.raster)?'mixed':'vector';
  return {lines,source};
}
