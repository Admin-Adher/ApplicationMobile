// Four-connected white components in sheet order. Callers mark real ink
// with 1 and crop boundaries with 2. A component reaching the crop is
// always rejected, including a one-pixel contact. The outermost row and
// column must be nonzero. Disjoint runs then use at most two endpoints
// per pair of pixels, so the existing pixel queue is sufficient.
export function* clearRegions(mask:Uint8Array,w:number,queue:Int32Array,min:number,max:number){
  let used=0,area=0,border=false;
  function add(k:number){
    let l=k,r=k+1;
    while(mask[l-1]===0)l--;
    while(mask[r]===0)r++;
    if(mask[l-1]===2||mask[r]===2)border=true;
    mask.fill(1,l,r);
    queue[used++]=l;queue[used++]=r;
    area+=r-l;
    return r;
  }
  function visit(a:number,b:number){
    for(let k=a;k<b;){
      if(mask[k]===0)k=add(k);
      else {if(mask[k]===2)border=true;k++;}
    }
  }
  for(let first=mask.indexOf(0);first>=0;first=mask.indexOf(0,first+1)){
    used=0;area=0;border=false;
    add(first);
    for(let i=0;i<used;i+=2){
      const a=queue[i],b=queue[i+1];
      visit(a-w,b-w);visit(a+w,b+w);
    }
    if(border||area<min||area>max)continue;
    // All sums are exact integers at the supported raster size. Leave the
    // moment arithmetic untouched, including the half-pixel centre offset.
    let x=0,y=0,xx=0,xy=0,yy=0;
    for(let i=0;i<used;i+=2){
      const a=queue[i],v=Math.floor(a/w),u=a-v*w,n=queue[i+1]-a;
      const sum=n*(2*u+n-1)/2;
      x+=sum;y+=v*n;xy+=sum*v;yy+=v*v*n;
      xx+=n*u*(u+n-1)+n*(n-1)*(2*n-1)/6;
    }
    x/=area;y/=area;
    yield {x:x+.5,y:y+.5,xx:xx/area-x*x,xy:xy/area-x*y,yy:yy/area-y*y,area};
  }
}
