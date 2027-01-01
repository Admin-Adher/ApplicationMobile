import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {mirroredPartitions} from '../vercel-app/app/web/plan-reserve-workspace/volume-mirrored-partitions';

function fixture(turn=1,missing=''){
  const width=1000,height=1000,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(.29),s=Math.sin(.29),D=21,L=-55,R=44,M=-8,T=-230,B=196,C=-21,H=74,A=-116,E=-34;
  const point=(x:number,y:number)=>({x:(485.5+c*x-turn*s*y)/10,y:(536.5+s*x+turn*c*y)/10});
  const line=(x:number,y:number,X:number,Y:number)=>({a:point(x,y),b:point(X,Y)});
  const bed=(y:number)=>[point(-46,y),point(-46,y+24),point(-2,y+24),point(-2,y)];
  const level:VolumeLevel={id:'floor',width,height,pins:[],rooms:[],label:'',beds:[bed(T+30),bed(H+22)],
    footprints:[[point(L-6,T),point(130,T),point(130,B),point(L-6,B),point(L-6,C)]],
    doors:[line(0,0,D,0)],structuralWalls:[line(L+3,T,100,T),line(L+2,B,R,B),line(M,0,0,0),line(D,0,R,0),
      line(L,C-52,L,C+68),line(M,C-30,M,H),line(R,-3,R,B),line(L,C,0,C),line(L,H,0,H),line(L,C-27,M,C-27)]};
  const dim=point(12,-70),lines:[number,number,string][]=[[dim.x,dim.y,'3.52']];
  for(let i=285;i<667;i++)for(let j=245;j<790;j++){
    const x=(i-485)*c+(j-536)*s,y=turn*((j-536)*c-(i-485)*s);
    const arc=(a:number,b:number,r:number,side:number,swing:number)=>{
      const u=(x-a)*side,v=(y-b)*swing;
      return v>=0&&u>=-1&&(Math.abs(Math.hypot(u,v)-r)<1||Math.abs(u)<1&&v<=r);
    };
    let ink=Math.abs(x-L)<3&&(missing!=='side'||Math.abs(y+150)>6)||Math.abs(x-R)<3&&(y<=E+3||y>=-3)||
      x>=L&&x<=M&&[A,C,H].some(k=>Math.abs(k-y)<=4)||x>=M&&x<=R&&(Math.abs(y-E)<=2||Math.abs(y)<=2)||
      arc(0,0,D,1,1)||arc(0,E,D,1,-1);
    let gray=255;
    for(const dir of [-1,1]){
      const wc=C+dir*27,shower=C+dir*64;
      if(x>=M-1&&x<M+7&&y>=A&&y<=H&&dir*(y-C)>=0)gray=Math.abs(y-(wc+shower)/2)<10?110:15;
      if(x>L&&x<M&&(Math.abs(y-wc)<2||Math.abs(y-shower)<2))ink=true;
      if(arc(M-5,wc,16,-1,-dir)||((dir>0||missing!=='arc')&&arc(M-5,shower,16,-1,dir)))ink=true;
    }
    if(ink)gray=15;
    pixels[j*width+i]=0xff000000|gray*0x010101;
  }
  return {sheet:{width,height,pixels},level,lines,line};
}

describe('Mirrored bathroom partitions',()=>{
  it('uses the printed swings and keeps two independent vanity passages on rotated or reflected sheets',()=>{
    for(const turn of [-1,1]){
      const {sheet,level,lines}=fixture(turn),q=mirroredPartitions(sheet,level,lines);
      expect(q.doors).toHaveLength(6);
      expect(q.doors![0]).toBe(level.doors![0]);
      expect(q.slidingAccess).toHaveLength(2);
      expect(q.beds).toBe(level.beds);
      expect(q.footprints).toBe(level.footprints);
      expect(mirroredPartitions(sheet,q,lines)).toBe(q);
    }
  });
  it('does not mirror an absent swing or bridge interrupted ink',()=>{
    for(const missing of ['arc','side']){
      const {sheet,level,lines}=fixture(1,missing);
      expect(mirroredPartitions(sheet,level,lines)).toBe(level);
    }
  });
  it('protects prior openings, independent wall segments, and incomplete evidence',()=>{
    const {sheet,level,lines,line}=fixture();
    expect(mirroredPartitions(sheet,level,[])).toBe(level);
    for(const patch of [{footprints:[]},{beds:[]},{openings:[line(-55,120,-55,142)]},
      {structuralWalls:[...level.structuralWalls!,line(-42,-84,-21,-84)]}]){
      const updated={...level,...patch};
      expect(mirroredPartitions(sheet,updated,lines)).toBe(updated);
    }
  });
});
