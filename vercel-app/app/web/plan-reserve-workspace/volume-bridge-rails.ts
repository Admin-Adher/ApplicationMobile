type Mesh={depth:Float32Array;railPixels:number[]};

// Only a small part of an exterior handrail crosses the next floor datum.
// Keep these already shaded pixels, using device coordinates so differently
// clipped storeys can still compare heights at the same sample.
export function bridgeRails(incoming:number[],mesh:Mesh,rgba:Uint8ClampedArray,width:number,
  left:number,top:number,pitch:number,thickness:number,onSlab:(x:number,y:number)=>boolean){
  const colour=new Uint32Array(rgba.buffer,rgba.byteOffset,rgba.length/4),next:number[]=[];
  for(let i=0;i<incoming.length;i+=4){
    const x=incoming[i]-left,y=incoming[i+1]-top,z=incoming[i+2];
    if(x<0||x>=width||y<0||z < -thickness)continue;
    const k=y*width+x;
    if(k>=colour.length||mesh.depth[k]>Math.max(0,z)||z<0&&onSlab(x+left+.5,y+top+.5))continue;
    colour[k]=incoming[i+3];
  }
  for(const k of mesh.railPixels){
    const z=mesh.depth[k]-pitch;
    if(z>=-26)next.push(left+k%width,top+Math.floor(k/width),z,colour[k]);
  }
  return next;
}
