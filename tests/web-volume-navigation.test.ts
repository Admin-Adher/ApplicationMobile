import {describe,expect,it} from 'vitest';
import {
  initialCamera, insideRoom, prepareVolumes, projectVolumes, type Camera, type VolumeLevel,
} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {
  cameraLimits, hasModelInk, recoverPan, pinch, wheelGesture, zoomAt, zoomMax, zoomMin,
} from '../vercel-app/app/web/plan-reserve-workspace/volume-navigation';

type Wheel=Parameters<typeof wheelGesture>[0];
function wheel(deltaY:number,options:Partial<Wheel>={}):Wheel {
  return {deltaX:0,deltaY,deltaMode:0,timeStamp:100,ctrlKey:false,metaKey:false,shiftKey:false,...options};
}

describe('3D wheel and trackpad gestures',()=>{
  it('recognises wheel notches in pixels, lines or pages and caps extreme bursts',()=>{
    for (const [deltaMode,delta] of [[0,100],[1,3],[2,1]]) {
      const up=wheelGesture(wheel(-delta,{deltaMode}),'auto');
      const down=wheelGesture(wheel(delta,{deltaMode}),'auto');
      expect(up).toMatchObject({dx:0,dy:0});
      expect(up.factor).toBeGreaterThan(1);
      expect(up.factor*down.factor).toBeCloseTo(1,12);
    }
    expect(wheelGesture(wheel(-1e9),'mouse').factor).toBeLessThan(2);
    expect(wheelGesture(wheel(1e9),'mouse').factor).toBeGreaterThan(.5);
  });

  it('keeps fractional and diagonal scrolls precise through acceleration and inertia',()=>{
    let step=wheelGesture(wheel(1.25,{deltaX:-.75}),'auto');
    expect(step).toMatchObject({dx:.75,dy:-1.25,factor:1});
    for(const [timeStamp,delta] of [[140,80],[265,110],[350,35],[484,.125]]) {
      step=wheelGesture(wheel(delta,{timeStamp}),'auto',step.burst);
      expect(step.dy).toBe(-delta);
      expect(step.factor).toBe(1);
    }
    expect(wheelGesture(wheel(100,{timeStamp:800}),'auto',step.burst).factor).toBeLessThan(1);
  });

  it('keeps a wheel zoom through fine trailing deltas and releases it after a pause',()=>{
    const start=wheelGesture(wheel(-100),'auto');
    const tail=wheelGesture(wheel(-.55,{timeStamp:220}),'auto',start.burst);
    expect(tail.factor).toBeGreaterThan(1);
    expect(tail.dy).toBe(0);
    const swipe=wheelGesture(wheel(-.55,{deltaX:3,timeStamp:450}),'auto',tail.burst);
    expect(swipe).toMatchObject({dx:-3,dy:.55,factor:1});
  });

  it('zooms identically when a browser splits a notch into fractional vertical events',()=>{
    let burst:ReturnType<typeof wheelGesture>['burst'];
    let factor=1;
    for(let i=0;i<32;i++){
      const step=wheelGesture(wheel(-3.75,{timeStamp:i*8}),'auto',burst);
      expect(step.dy).toBe(0);
      factor*=step.factor;
      burst=step.burst;
    }
    expect(factor).toBeCloseTo(wheelGesture(wheel(-120),'auto').factor,12);
    expect(wheelGesture(wheel(-3.75),'trackpad')).toMatchObject({dy:3.75,factor:1});
  });

  it('respects manual device choice, horizontal Shift scrolling and native pinch modifiers',()=>{
    expect(wheelGesture(wheel(-.5),'mouse').factor).toBeGreaterThan(1);
    expect(wheelGesture(wheel(100),'trackpad')).toMatchObject({factor:1,dy:-100});
    const shifted=wheelGesture(wheel(-3,{deltaMode:1,shiftKey:true}),'mouse');
    expect(shifted).toMatchObject({dx:96,dy:0,factor:1});
    expect(shifted.burst).toBeUndefined();
    const pan=wheelGesture(wheel(1),'trackpad');
    for(const key of ['ctrlKey','metaKey']) {
      const zoom=wheelGesture(wheel(-2,{[key]:true,timeStamp:110}),'trackpad',pan.burst);
      expect(zoom.factor).toBeGreaterThan(1);
      expect(zoom.burst).toBeUndefined();
      expect(wheelGesture(wheel(1,{timeStamp:120}),'trackpad',zoom.burst).dy).toBe(-1);
    }
  });
});

const sheet:VolumeLevel={
  id:'a',label:'A',width:200,height:100,rooms:[],
  footprints:[[{x:4,y:12},{x:95,y:12},{x:95,y:78},{x:4,y:78}]],
  pins:[{id:'p',number:1,title:'Point',x:56,y:48,status:'open'}],
};
const floors=prepareVolumes([sheet],'a');
const view=(camera:Camera)=>projectVolumes(floors,camera,720,420,'a',false);
function marker(camera:Camera) {
  const {x,y}=view(camera)[0].markers[0].at;
  return {x:x-360,y:y-210};
}
const moved={...initialCamera,yaw:42,elevation:71,dx:-36.25,dy:23.75,zoom:1.75};

describe('3D zoom and two-finger motion',()=>{
  it('keeps a projected pin under the pointer through repeated fractional zooms and both limits',()=>{
    const at=marker(moved);
    let c=moved;
    for(const delta of [-.5,-1.25,2,3.75,-1.5,-2.5]) {
      const step=wheelGesture(wheel(delta,{ctrlKey:true}),'auto');
      c=zoomAt(c,step.factor,at);
      expect(marker(c).x).toBeCloseTo(at.x,9);
      expect(marker(c).y).toBeCloseTo(at.y,9);
    }
    for(const [factor,limit] of [[1e7,zoomMax],[1e-7,zoomMin]]) {
      c=zoomAt(c,factor,at);
      expect(c.zoom).toBe(limit);
      expect(marker(c).x).toBeCloseTo(at.x,9);
      expect(marker(c).y).toBeCloseTo(at.y,9);
      expect(zoomAt(c,factor,at)).toEqual(c);
    }
  });

  it('accumulates alternating finger updates without drift while the midpoint moves',()=>{
    const p=marker(moved);
    const a={x:p.x-30,y:p.y-40}, b={x:p.x+30,y:p.y+40};
    let previous=pinch(a,b), c=moved;
    expect(previous.distance).toBeCloseTo(100,10);
    for(let i=0;i<60;i++) {
      const finger=i%2?a:b;
      finger.x+=i%2?-.25:1.25;
      finger.y+=i%2?-1.5:.25;
      const next=pinch(a,b);
      c=zoomAt(c,next.distance/previous.distance,previous,next);
      expect(marker(c).x).toBeCloseTo(next.x,9);
      expect(marker(c).y).toBeCloseTo(next.y,9);
      previous=next;
    }
    expect(c.zoom).toBeCloseTo(moved.zoom*Math.hypot(a.x-b.x,a.y-b.y)/100,10);
  });

  it('allows translation at maximum zoom, even with coincident contacts',()=>{
    const c={...moved,zoom:zoomMax};
    const start=pinch({x:1,y:2},{x:1,y:2});
    const end=pinch({x:4,y:4},{x:14,y:4});
    expect(start.distance).toBeGreaterThan(0);
    expect(zoomAt(c,end.distance/start.distance,start,end)).toEqual({...c,dx:c.dx+8,dy:c.dy+2});
    for(const factor of [0,-1,Infinity,NaN])expect(zoomAt(c,factor)).toEqual(c);
  });
});

describe('3D drag limits',()=>{
  it.each([zoomMin,1,zoomMax])('keeps a visible strip after a diagonal flick at zoom %s',zoom=>{
    const limit=cameraLimits(view(moved),moved,720,420);
    expect(limit(moved)).toEqual(moved);
    for(const dx of [-1e8,1e8])for(const dy of [-1e8,1e8]) {
      const next=limit({...moved,zoom,dx,dy});
      const [floor]=view(next);
      const {left,right,top,bottom}=floor.edge;
      const overlapX=Math.min(720,right)-Math.max(0,left);
      const overlapY=Math.min(420,bottom)-Math.max(0,top-floor.rise);
      expect(overlapX).toBeCloseTo(Math.min(72,(right-left)/2),7);
      expect(overlapY).toBeCloseTo(Math.min(72,(bottom-top+floor.rise)/2),7);
      expect(next).toMatchObject({zoom,yaw:moved.yaw,elevation:moved.elevation});
    }
  });

  it('scales the safety margin to a thin floor and a small split viewport',()=>{
    const narrow=prepareVolumes([{...sheet,height:8,pins:[]}],'a');
    const c={...initialCamera,yaw:0,elevation:80};
    const draw=(camera:Camera)=>projectVolumes(narrow,camera,160,90,'a',false);
    const limit=cameraLimits(draw(c),c,160,90);
    const [floor]=draw(limit({...c,dx:-1e8,dy:-1e8}));
    expect(floor.edge.right).toBeCloseTo(160*.24,7);
    expect(floor.edge.bottom).toBeGreaterThan(0);
    expect(floor.edge.bottom).toBeCloseTo((floor.edge.bottom-floor.edge.top+floor.rise)/2,7);
    expect(cameraLimits([],c,160,90)(moved)).toEqual(moved);
    expect(cameraLimits(draw(c),c,0,90)(moved)).toEqual(moved);
  });
});

describe('Recovery after a settled frame leaves the drawing outside the viewport',()=>{
  it('distinguishes an empty bitmap from a small off-centre object and a lost context',()=>{
    let ink=-1, lost=false, reads=0;
    const canvas={width:64,height:259,getContext:()=>({
      isContextLost:()=>lost,
      getImageData:(x:number,y:number,w:number,h:number)=>{
        expect(y+h).toBeLessThanOrEqual(259);
        const data=new Uint8ClampedArray(w*h*4);
        data[0]=255; // unpainted RGB must not count
        if(ink>=y && ink<y+h)data[4*((ink-y)*w+5)+3]=255;
        reads++;
        return {data};
      },
    })} as unknown as HTMLCanvasElement;
    expect(hasModelInk(canvas)).toBe(false);
    ink=258;
    expect(hasModelInk(canvas)).toBe(true);
    reads=0;
    ink=129;
    expect(hasModelInk(canvas)).toBe(true);
    expect(reads).toBe(1);
    lost=true;
    expect(hasModelInk(canvas)).toBe(false);
    expect(reads).toBe(1);
  });

  it('restores a real edge of an oblique slab after a diagonal flick at high zoom',()=>{
    const c={...initialCamera,yaw:-13,elevation:68};
    const draw=(camera:Camera)=>projectVolumes(floors,camera,600,520,'a',false);
    const visible=(camera:Camera)=>{
      const ring=draw(camera)[0].footprints[0];
      for(let y=5;y<520;y+=10)for(let x=5;x<600;x+=10){
        if(insideRoom({x,y},ring))return true;
      }
      return false;
    };
    for(const dx of [-1e8,1e8])for(const dy of [-1e8,1e8]){
      const outside=cameraLimits(draw(c),c,600,520)({...c,zoom:8,dx,dy});
      expect(visible(outside)).toBe(false);
      const next=recoverPan(draw(outside),outside,600,520)!;
      expect(next).toMatchObject({yaw:c.yaw,elevation:c.elevation,zoom:8});
      expect(visible(next)).toBe(true);
    }
  });

  it('brings back an edge after the comparison divider shrinks the view',()=>{
    const c={...initialCamera,yaw:-13,elevation:68};
    const draw=(camera:Camera,w:number)=>projectVolumes(floors,camera,w,w,'a',false);
    const outside=cameraLimits(draw(c,720),c,720,720)({...c,dx:1e6});
    const next=recoverPan(draw(outside,240),outside,240,240)!;
    expect(next.dx).toBeLessThan(outside.dx);
    expect(next.dy).toBe(outside.dy);
    expect(next.zoom).toBe(outside.zoom);
    expect(recoverPan(draw(next,240),next,240,240)).toBeUndefined();
    expect(recoverPan([],c,240,240)).toBeUndefined();
  });

  it('targets a nearby perimeter between detached wings and keeps the selected scale',()=>{
    const wing=(x:number)=>[{x,y:5},{x:x+10,y:5},{x:x+10,y:90},{x,y:90}];
    const pair=prepareVolumes([{...sheet,footprints:[wing(1),wing(87)]}],'a');
    const c={...initialCamera,yaw:0,elevation:70,zoom:6};
    const draw=(camera:Camera)=>projectVolumes(pair,camera,600,360,'a',false);
    const next=recoverPan(draw(c),c,600,360)!;
    expect(next.zoom).toBe(6);
    expect(Math.abs(next.dx)).toBeGreaterThan(0);
    expect(recoverPan(draw(next),next,600,360)).toBeUndefined();
  });
});
