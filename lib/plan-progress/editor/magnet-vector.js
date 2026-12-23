// PDF.js 6.2 OPS and DrawOPS, as bundled in this editor. No second PDF
// parser or document is loaded. Unexpected formats fall back to the scan.
const OPS={
  state:9,save:10,restore:11,transform:12,stroke:20,closeStroke:21,fill:22,eoFill:23,
  closeFillStroke:26,closeEOFillStroke:27,endPath:28,clip:29,eoClip:30,text:31,endText:32,
  strokeRGB:58,fillRGB:59,beginMarked:69,beginProps:70,endMarked:71,
  form:74,endForm:75,group:76,endGroup:77,image:85,inlineImage:86,imageGroup:87,imageRepeat:88,
  path:91,transparentStroke:92,transparentFill:93,
};
const MOVE=0,LINE=1,CUBIC=2,QUADRATIC=3,CLOSE=4;
const transform=([a,b,c,d,e,f],[g,h,i,j,k,l])=>
  [a*g+c*h,b*g+d*h,a*i+c*j,b*i+d*j,a*k+c*l+e,b*k+d*l+f];
const X=(m,x,y)=>m[0]*x+m[2]*y+m[4];
const Y=(m,x,y)=>m[1]*x+m[3]*y+m[5];

function intersect(clip,m,[x,y,u,v]){
  const left=X(m,x,y),top=Y(m,x,y),dx=u-x,dy=v-y;
  return [
    Math.max(clip[0],left+Math.min(0,m[0]*dx)+Math.min(0,m[2]*dy)),
    Math.max(clip[1],top+Math.min(0,m[1]*dx)+Math.min(0,m[3]*dy)),
    Math.min(clip[2],left+Math.max(0,m[0]*dx)+Math.max(0,m[2]*dy)),
    Math.min(clip[3],top+Math.max(0,m[1]*dx)+Math.max(0,m[3]*dy)),
  ];
}

async function draw(path,{m,clip},close,emit,checkpoint){
  let x,y,firstX,firstY;
  for(let i=0,tick=0;i<path.length;){
    if(++tick===2048){await checkpoint();tick=0;}
    const cmd=path[i++];
    if(cmd===CLOSE){
      emit(x,y,firstX,firstY,clip);
      x=firstX;y=firstY;
      continue;
    }
    // Never approximate an arc by a magnetic chord.
    if(cmd===CUBIC)i+=4;
    else if(cmd===QUADRATIC)i+=2;
    else if(cmd!==MOVE&&cmd!==LINE)return;
    const px=path[i++],py=path[i++],u=X(m,px,py),v=Y(m,px,py);
    if(cmd===MOVE){
      if(close&&firstX!==undefined)emit(x,y,firstX,firstY,clip);
      firstX=u;firstY=v;
    }else if(cmd===LINE)emit(x,y,u,v,clip);
    x=u;y=v;
  }
  if(close)emit(x,y,firstX,firstY,clip);
}

export async function scanPaths(page,viewport,layers,emit,checkpoint){
  const {fnArray,argsArray}=await page.getOperatorList({annotationMode:0});
  await checkpoint();
  let state={m:viewport.transform,clip:[0,0,1000,viewport.height],stroke:true,fill:true,ca:1,CA:1};
  const stack=[],marked=[];
  let visible=true,text=false,clipNext=false,imageArea=0,budget=3_000_000;
  for(let i=0;i<fnArray.length&&i<500_000;i++){
    if(!(i%2048))await checkpoint();
    const op=fnArray[i],args=argsArray[i];
    switch(op){
      case OPS.save:case OPS.group:case OPS.form:
        if(stack.length>=256)return true;
        stack.push(state);
        state={...state};
        if(op===OPS.form){
          if(args[0])state.m=transform(state.m,args[0]);
          if(args[1])state.clip=intersect(state.clip,state.m,args[1]);
        }
        break;
      case OPS.restore:case OPS.endGroup:case OPS.endForm:
        state=stack.pop()||state;
        break;
      case OPS.transform:state.m=transform(state.m,args);break;
      case OPS.text:text=true;break;
      case OPS.endText:text=false;break;
      case OPS.beginMarked:case OPS.beginProps:
        if(marked.length>=256)return true;
        marked.push(visible);
        if(op===OPS.beginProps&&args[0]==='OC'&&layers&&args[1])visible=visible&&layers.isVisible(args[1]);
        break;
      case OPS.endMarked:visible=marked.pop()??true;break;
      case OPS.strokeRGB:state.stroke=args[0]!=='#ffffff';break;
      case OPS.fillRGB:state.fill=args[0]!=='#ffffff';break;
      case OPS.transparentStroke:state.stroke=false;break;
      case OPS.transparentFill:state.fill=false;break;
      case OPS.state:
        for(const [name,value] of args[0])if(name==='ca'||name==='CA')state[name]=value;
        break;
      case OPS.clip:case OPS.eoClip:clipNext=true;break;
      case OPS.path:{
        const [paint,paths,bbox]=args;
        const stroke=paint!==OPS.fill&&paint!==OPS.eoFill&&state.stroke&&state.CA>0;
        const fill=paint>=OPS.fill&&state.fill&&state.ca>0;
        if(visible&&!text&&paint>=OPS.stroke&&paint<OPS.endPath&&(stroke||fill)){
          const close=fill||paint===OPS.closeStroke||paint===OPS.closeFillStroke||paint===OPS.closeEOFillStroke;
          for(const path of paths){
            if(!path?.length)continue;
            budget-=path.length;
            if(budget<0)return true;
            await draw(path,state,close,emit,checkpoint);
          }
        }
        if(clipNext&&bbox)state.clip=intersect(state.clip,state.m,bbox);
        clipNext=false;
        break;
      }
      case OPS.image:case OPS.inlineImage:case OPS.imageGroup:case OPS.imageRepeat:{
        if(!visible)break;
        const [x,y,u,v]=intersect(state.clip,state.m,[0,0,1,1]);
        imageArea+=Math.max(0,u-x)*Math.max(0,v-y);
        break;
      }
    }
  }
  // Support scans with a vector frame, title block or a small CAD overlay.
  return imageArea>viewport.height*1000*.12||fnArray.length>500_000;
}
