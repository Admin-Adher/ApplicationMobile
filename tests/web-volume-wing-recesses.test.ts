import {describe,it,expect} from 'vitest';
import {wingRecesses} from '../vercel-app/app/web/plan-reserve-workspace/volume-wing-recesses';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const P=(x:number,y:number)=>({x:60-y/10,y:12+x/10});
const local=(p:{x:number;y:number})=>({x:(p.y-12)*10,y:(60-p.x)*10});
const frame={P,local,inside:({x,y}:{x:number;y:number})=>x>=-1&&x<301&&y>=-1&&y<340,
  scale:.1,ink:(_x:number,_y:number)=>false};
const line=(x:number,y:number,r:number,b:number)=>({a:P(x,y),b:P(r,b)});
const rect=(x:number,y:number,r:number,b:number)=>[P(x,y),P(r,y),P(r,b),P(x,b)];
const patch=(finish:'living'|'bedroom'|'closet',...p:Parameters<typeof rect>)=>({
  points:rect(...p),finish,gridId:9,printed:true as const,localGrid:true as const});
const level=(...patches:ReturnType<typeof patch>[])=>({rooms:[],guestWallView:[],
  wingFloors:[{outline:rect(0,0,300,400),patches}]} as unknown as VolumeLevel);
const floor=(n:VolumeLevel)=>n.wingFloors![0].patches;
const bay=()=>({...level(patch('living',100,180,170,230)),stairs:[rect(110,25,156,140)],
  guestWallView:[line(168,155,168,315),line(100,115,100,230),line(75,230,155,230)],
  doors:[line(114,180,143,180)]});
const print={...frame,ink:(x:number,y:number)=>Math.abs(x-162)<1||Math.abs(y-224)<1};

describe('recesses in a rotated wing',()=>{
  it('uses two printed faces, retaining grid, access and structural measurements',()=>{
    const a=bay(),out=wingRecesses(a,print);
    expect(out.guestWallView).toHaveLength(5);
    expect(out.doors).toBe(a.doors);
    expect(out.stairs).toBe(a.stairs);
    expect(floor(out)[0].gridId).toBe(9);
    expect(local(floor(out)[0].points[2]).x).toBeLessThan(165);
    expect(a.guestWallView).toHaveLength(3);
    expect(wingRecesses(out,print)).toBe(out);
  });
  it('rejects empty or solid sheets, single strokes and confirmed edits',()=>{
    const a=bay();
    for(const ink of [frame.ink,()=>true,(x:number)=>Math.abs(x-162)<1]){
      expect(wingRecesses(a,{...frame,ink})).toBe(a);
    }
    const locked={...a,rooms:[{confirmed:true}]} as unknown as VolumeLevel;
    expect(wingRecesses(locked,print)).toBe(locked);
  });
  it('rejects the entire return when either leg would cross an opening',()=>{
    const a={...bay(),passages:[line(162,190,162,210)]};
    expect(wingRecesses(a,print)).toBe(a);
  });
  it('leaves a closed pocket bare only if all four sides are present',()=>{
    const main=patch('bedroom',30,100,180,300);
    const a={...level(patch('living',30,80,70,100),main),wardrobes:[rect(71,81,106,100)],
      guestWallView:[line(30,80,30,100),line(70,80,70,100),line(30,80,110,80),line(30,100,70,100)]};
    expect(floor(wingRecesses(a,frame))).toEqual([main]);
    const open={...a,guestWallView:a.guestWallView.slice(0,3)};
    expect(wingRecesses(open,frame)).toBe(open);
    const access={...a,doors:[line(40,100,60,100)]};
    expect(wingRecesses(access,frame)).toBe(access);
  });
  it('stops paving behind the cross wall without removing the slab',()=>{
    const a={...level(patch('living',50,75,120,160)),panelTracks:[line(50,75,120,75)],
      posts:[line(82,150,95,150)],guestWallView:[line(50,75,50,160),line(120,75,120,160),
        line(50,142,120,142),line(70,160,150,160)]};
    const out=wingRecesses(a,frame);
    expect(local(floor(out)[0].points[2]).y).toBeCloseTo(142);
    expect(out.wingFloors![0].outline).toBe(a.wingFloors![0].outline);
    const noPier={...a,posts:[]};
    expect(wingRecesses(noPier,frame)).toBe(noPier);
  });
  it('distinguishes a through vestibule from opposed wardrobe runs',()=>{
    const a={...level(patch('closet',100,100,180,150)),doors:[line(180,105,180,140)],
      panelTracks:[line(125,150,160,150)],suiteAccess:[line(200,100,200,150)],wardrobes:[rect(103,104,121,148)]};
    expect(floor(wingRecesses(a,frame))[0].finish).toBe('living');
    const paired={...a,wardrobes:[...a.wardrobes,rect(154,104,172,148)]};
    expect(wingRecesses(paired,frame)).toBe(paired);
  });
  it('holds a cupboard front fixed and avoids duplicate backings',()=>{
    const a={...level(patch('bedroom',40,70,130,94)),wardrobes:[rect(41,72,79,94)],
      guestWallView:[line(40,70,40,94),line(80,70,80,94),line(20,70,90,70)]};
    const sheet={...frame,ink:(_:number,y:number)=>Math.abs(y-76)<1};
    const out=wingRecesses(a,sheet);
    expect(out.guestWallView).toHaveLength(4);
    expect(local(out.wardrobes![0][0]).y).toBeGreaterThan(74);
    expect(local(out.wardrobes![0][2]).y).toBeCloseTo(94);
    expect(wingRecesses(out,sheet)).toBe(out);
  });
  it('steps around a pier and keeps the side door open',()=>{
    const a={...level(patch('living',12,0,180,52)),posts:[line(112,8,124,8)],doors:[line(110,19,110,48)],
      guestWallView:[line(0,0,180,0),line(178,0,178,300),line(110,52,180,52)]};
    const sheet={...frame,ink:(x:number,y:number)=>[172,128].some(v=>Math.abs(x-v)<1)||
      [7,17].some(v=>Math.abs(y-v)<1)};
    const out=wingRecesses(a,sheet);
    expect(out.guestWallView).toHaveLength(7);
    expect(floor(out)).toHaveLength(3);
    expect(out.doors).toBe(a.doors);
    expect(local(floor(out)[2].points[0]).y).toBeLessThan(19);
    expect(wingRecesses(out,sheet)).toBe(out);
  });
  it('crops a boxed pier but needs a separate print for the cabinet end',()=>{
    const a={...level(patch('bedroom',0,220,150,275)),bayCabinets:[rect(2,238,21,271)],
      guestWallView:[line(2,218,2,300),line(2,236,21,236),line(20,220,20,236)],posts:[line(5,229,16,229)]};
    const clipped=wingRecesses(a,frame);
    expect(floor(clipped)).toHaveLength(2);
    expect(clipped.guestWallView).toHaveLength(3);
    const out=wingRecesses(a,{...frame,ink:(_,y)=>Math.abs(y-275)<1});
    expect(out.guestWallView).toHaveLength(4);
    expect(out.bayCabinets).toBe(a.bayCabinets);
  });
});
