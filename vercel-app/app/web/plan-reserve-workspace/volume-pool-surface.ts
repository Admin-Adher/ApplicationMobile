import type {ProjectedFloor} from './volume-geometry';

// A projected water plane. Neither this shading nor the dashed outline of
// the buried room specifies a construction depth or cuts the supporting slab.
export function poolSurface(ctx:CanvasRenderingContext2D,f:ProjectedFloor,blue:boolean,moving:boolean){
  type Q={x:number;y:number}[];
  const draw=(q:Q,w:number,h:number,paint:()=>void)=>{
    if(q.length!==4)return;
    const [a,b,,d]=q,xx=b.x-a.x,xy=b.y-a.y,yx=d.x-a.x,yy=d.y-a.y;
    if(!(Math.abs(xx*yy-xy*yx)>1))return;
    ctx.save();ctx.transform(xx/w,xy/w,yx/h,yy/h,a.x,a.y);
    paint();ctx.restore();
  };
  for(const q of f.plantRoomsBelow??[])draw(q,50,50,()=>{
    ctx.setLineDash([6.7,7.8]);ctx.strokeStyle=blue?'#506999ad':'#65574698';ctx.lineWidth=.48;
    ctx.strokeRect(.24,.24,49.52,49.52);ctx.setLineDash([4.7,6]);ctx.strokeRect(3.4,3.4,43.2,43.2);
  });
  for(const q of f.poolFittings??[])draw(q,13,14.4,()=>{
    ctx.fillStyle='#748688';ctx.fillRect(3.6,2,5.8,5.8);
    ctx.fillStyle='#e2e8e7';ctx.fillRect(4,2.4,5,5);
    ctx.beginPath();ctx.moveTo(4.5,7.8);ctx.lineTo(8.5,7.8);ctx.lineTo(10.5,14.4);ctx.lineTo(2.5,14.4);ctx.closePath();
    ctx.fillStyle='#a7b6b4';ctx.fill();ctx.strokeStyle='#657876';ctx.lineWidth=.3;ctx.stroke();
  });
  for(const [i,q] of (f.terracePools??[]).entries())draw(q,128,64,()=>{
    const [a,b]=q,t=f.poolShelves?.[i]?.[0],x=b.x-a.x,y=b.y-a.y;
    const step=t?128*((t.x-a.x)*x+(t.y-a.y)*y)/(x*x+y*y):128;
    ctx.fillStyle='#a99e8e';ctx.fillRect(0,0,128,64);
    ctx.fillStyle=blue?'#dee6f1':'#f8f2e7';ctx.fillRect(.18,.18,127.64,63.64);
    ctx.strokeStyle='#938e7c68';ctx.lineWidth=.16;
    for(let i=8;i<128;i+=8){ctx.beginPath();ctx.moveTo(i,0);ctx.lineTo(i,64);ctx.stroke()}
    for(let i=8;i<64;i+=8){ctx.beginPath();ctx.moveTo(0,i);ctx.lineTo(128,i);ctx.stroke()}
    ctx.beginPath();ctx.rect(1.7,1.7,124.6,60.6);ctx.clip();
    const water=ctx.createLinearGradient(10,0,79,67);
    water.addColorStop(0,blue?'#5092bb':'#328f9e');water.addColorStop(.55,blue?'#74b9d1':'#5cc4c5');water.addColorStop(1,'#93dcd8');
    ctx.fillStyle=water;ctx.fillRect(0,0,128,64);
    if(step>0&&step<128){
      ctx.fillStyle='#def7e89e';ctx.fillRect(step,0,128-step,64);
      ctx.fillStyle='#1b747c66';ctx.fillRect(step-.78,0,.78,64);
      ctx.fillStyle='#edfffab8';ctx.fillRect(step,0,.42,64);
    }
    if(!moving&&Math.hypot(x,y)>75){
      ctx.lineWidth=.12;ctx.strokeStyle='#17677439';ctx.beginPath();
      for(let u=4;u<128;u+=4){ctx.moveTo(u,0);ctx.lineTo(u,64)}
      for(let v=4;v<64;v+=4){ctx.moveTo(0,v);ctx.lineTo(128,v)}
      ctx.stroke();
      // The highlights stay in the local water plane as the camera rotates.
      ctx.strokeStyle='#efffff4a';ctx.lineWidth=.19;ctx.beginPath();
      for(let j=0;j<310;j++){
        const u=(j*31.12+9*Math.sin(j*11))%128,v=(j*12.3+4*Math.sin(j*1.14))%64;
        ctx.moveTo(u,v);ctx.quadraticCurveTo(u+1.6,v+Math.sin(j)*1.5,u+3+Math.sin(j*3),v+.45*Math.cos(j));
      }
      ctx.stroke();
    }
    for(const [dx,dy] of [[7,0],[0,6]]){
      const shade=ctx.createLinearGradient(1.7,1.7,1.7+dx,1.7+dy);
      shade.addColorStop(0,'#103a49aa');shade.addColorStop(.4,'#1b4c5b40');shade.addColorStop(1,'#1b4c5b00');
      ctx.fillStyle=shade;ctx.fillRect(0,0,128,64);
    }
    ctx.lineWidth=.3;ctx.strokeStyle='#e7ffffc9';ctx.strokeRect(2.3,2.3,123.4,59.4);
  });
}
