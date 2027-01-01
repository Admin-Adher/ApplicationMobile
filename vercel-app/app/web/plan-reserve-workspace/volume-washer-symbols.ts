import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {VolumeLevel} from './volume-geometry';

// A front-loader is a thin, empty square with a bowed double stroke on the
// front and a wall behind the back. A plain cupboard square is insufficient.
export function washerSymbols(sheet:SheetPixels,base:VolumeLevel):VolumeLevel{
  const {width:w,height:h,pixels}=sheet,scale=Math.max(w,h)/2000;
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<100||
    scale<.7||scale>1.5||pixels.length!==w*h||base.purpose||
    !base.footprints?.length||!base.structuralWalls?.length||(base.fittings?.length??0)>=320)return base;
  const items=[...base.fittings??[]];
  const white=(i:number)=>(pixels[i]&255)>171;
  const seen=new Uint8Array(w*h),limit=Math.ceil(205*scale*scale),queue=new Int32Array(limit+4);
  const step=Math.max(3,Math.floor(7*scale)),border=Math.ceil(12*scale);
  let candidates=0;
  // Bound each flood. Only seed narrow gaps on sampled scanlines.
  for(let y=border;y<h-border;y+=step){
    let start=0;
    for(let x=0;x<w;x++){
      const index=y*w+x;
      if(white(index))continue;
      const run=x-start;start=x+1;
      if(run<11*scale||run>19*scale||seen[index-1]||x<border||x>=w-border+6*scale)continue;
      const mid=index-Math.ceil(run/2),stride=Math.floor(step/2)*w;
      if(!white(mid-stride)&&!white(mid+stride))continue;
      queue[0]=index-1;seen[index-1]=1;
      let count=1,sx=0,sy=0;
      for(let i=0;i<count&&count<limit;i++){
        const j=queue[i];
        sx+=j%w;sy+=Math.floor(j/w);
        for(let d=0;d<4;d++){
          const a=j+(d===0?w:d===1?-w:d===2?1:-1);
          if(!seen[a]&&white(a)){seen[a]=1;queue[count++]=a;}
        }
      }
      if(count<181*scale*scale||count>=limit)continue;
      const cx=sx/count+.5,cy=sy/count+.5;
      if(cx<border||cx>=w-border||cy<border||cy>=h-border)continue;
      // The fourth central moment recovers the axes of a rotated square
      // modulo a quarter turn, without assuming the page's north direction.
      let A=0,B=0,radius2=0;
      for(let i=0;i<count;i++){
        const u=(queue[i]%w+.5-cx)/scale,v=(Math.floor(queue[i]/w)+.5-cy)/scale;
        radius2=Math.max(radius2,u*u+v*v);
        A-=u**4-6*u*u*v*v+v**4;B-=4*(u*u-v*v)*u*v;
      }
      if(radius2>105||Math.hypot(A,B)<105*count)continue;
      if(++candidates>512)return base;
      const angle=Math.atan2(B,A)/4;
      const a=Math.cos(angle),b=-Math.sin(angle);
      const profile=(a:number,b:number)=>{
        // Bilinear sampling resolves the second trace just beyond the face.
        const ink=(r:number)=>{
          let sum=0;
          for(let t=-5;t<=5;t++){
            const X=cx+scale*(a*t-b*r)-.5,Y=cy+scale*(b*t+a*r)-.5;
            const i=Math.floor(X),j=Math.floor(Y),k=j*w+i,u=X-i,v=Y-j;
            sum+=(1-u)*((1-v)*(pixels[k]&255)+v*(pixels[k+w]&255))+
              u*((1-v)*(pixels[k+1]&255)+v*(pixels[k+w+1]&255));
          }
          return 1-sum/(255*11);
        };
        const inside=ink(6.6),edge=ink(7.3),lip=ink(8),rim=ink(8.7),outside=ink(9.4),wall=ink(10.1);
        return {panel:edge+lip>.77,back:edge+lip>.89&&rim<.49&&wall>.40,
          front:lip>.7&&rim>.56&&inside<.28&&edge<.68&&outside<.65};
      };
      const directions=[[a,-b],[b,a],[-a,b],[-b,-a]];
      const sides=directions.map(([u,v])=>profile(u,v));
      const faces=sides.flatMap((side,d)=>side.front&&sides[(d+2)%4].back&&
        sides[(d+1)%4].panel&&sides[(d+3)%4].panel?[d]:[]);
      if(faces.length!==1)continue;
      const [u,v]=directions[faces[0]];
      // The rounded lip shifts the centroid slightly toward the front.
      const point=(r:number,s:number)=>({x:100*(cx+scale*(u*r-v*(s-.2)))/w,y:100*(cy+scale*(v*r+u*(s-.2)))/h});
      const ring=[point(-7.5,-7.5),point(7.5,-7.5),point(7.5,7.5),point(-7.5,7.5)];
      if(items.some(f=>f.ring.some(p=>Math.hypot(p.x*w/100-cx,p.y*h/100-cy)<11.5*scale)))continue;
      if(items.length>=320)return base;
      items.push({kind:'washer',room:'',ring});
    }
  }
  return items.length===(base.fittings?.length??0)?base:{...base,fittings:items};
}
