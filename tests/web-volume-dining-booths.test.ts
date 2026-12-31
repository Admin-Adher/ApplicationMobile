import {describe,expect,it} from 'vitest';
import {diningBooths,withoutBoothFronts} from '../vercel-app/app/web/plan-reserve-workspace/volume-dining-booths';
import {repairBoothSlab} from '../vercel-app/app/web/plan-reserve-workspace/volume-booth-slab';
import {sofaGroups} from '../vercel-app/app/web/plan-reserve-workspace/volume-sofa-groups';

type Options={
  hatch?:boolean; chair?:boolean; marker?:boolean; split?:boolean; mirror?:boolean;
  opposite?:boolean; single?:boolean; cropped?:boolean; gap?:boolean;
};

function scene({hatch=true,chair=true,marker=true,split=false,mirror=false,
    opposite=false,single=false,cropped=false,gap=false}:Options={}){
  const bounds={left:0,top:0,right:310,bottom:174};
  const ink=(x:number,y:number)=>{
    const booth=(x:number,y:number)=>{
      const band=(u:number,v:number)=>u>=-32&&u<=-16&&v>=-32&&v<=36&&
        (u>=-17||u<=-31||v>=35||hatch&&(u+(opposite?-v:v))%6===0);
      const seat=(u:number,v:number)=>u>=14&&u<=31&&Math.abs(v)<=8&&
        (u<=15||u>=29||Math.abs(v)>=7);
      const d=Math.hypot(x,y);
      return band(x,y)||band(y,x)||seat(x,y)||chair&&seat(y,x)||
        d>=17.5&&d<19||marker&&d>=2.7&&d<3.8&&x<2||split&&y===0&&Math.abs(x)<=16;
    };
    return booth(x-72,y-81)||!single&&booth(200-x,mirror?83-y:y-83);
  };
  return {bounds,ink,cropped,gap};
}

function sample(options:Options={}){
  const {bounds,ink,cropped,gap}=scene(options);
  return diningBooths(bounds,ink,(x,y)=>({x,y}),p=>(!cropped||p.x<160)&&(!gap||p.y<80||p.y>87));
}

describe('Corner dining booths',()=>{
  it('joins each pair of returns and faces both chairs toward their own disc',()=>{
    const result=sample();
    expect(result.tables).toHaveLength(2);
    expect(sofaGroups(result.sofas)).toHaveLength(2);
    expect(result.chairs).toHaveLength(4);
    expect(result.boothFronts).toHaveLength(4);
    for(const [i,table] of result.tables.entries()){
      const x=(table[0].x+table[2].x)/2,y=(table[0].y+table[2].y)/2;
      for(const q of result.chairs.slice(i*2,i*2+2)){
        expect(Math.hypot(q[0].x-x,q[0].y-y)).toBeGreaterThan(Math.hypot(q[1].x-x,q[1].y-y));
      }
    }
  });

  it('preserves both hatch directions and recognises a thin axis through the table',()=>{
    expect(sample({split:true}).tables).toHaveLength(2);
    expect(sample({mirror:true}).tables).toHaveLength(2);
    expect(sample({opposite:true}).tables).toHaveLength(2);
  });

  it('requires both loose seats, hatched returns, a centre mark and independent repetition',()=>{
    for(const options of [{hatch:false},{chair:false},{marker:false},{marker:false,split:true},{single:true}]){
      expect(sample(options)).toEqual({tables:[],chairs:[],sofas:[],boothFronts:[]});
    }
  });

  it('keeps every setting together on the supported slab',()=>{
    const clipped=sample({cropped:true});
    expect(clipped.tables).toHaveLength(1);
    expect(clipped.sofas).toHaveLength(2);
    expect(clipped.chairs).toHaveLength(2);
    expect(clipped.boothFronts).toHaveLength(2);
    expect(sample({gap:true}).tables).toHaveLength(0);
  });

  it('discards only fully covered duplicates, preserving structure and protected openings',()=>{
    const segment=(x:number,y:number,u:number,v:number)=>({a:{x,y},b:{x:u,y:v}});
    const front=segment(20,30,70,30),back=segment(20,18,70,18);
    const duplicate=segment(68,30,21,30),long=segment(2,30,76,30);
    const end=segment(68,30,90,30),cross=segment(42,9,42,36);
    expect(withoutBoothFronts([back,duplicate],[front],100,100)).toEqual([back]);
    for(const walls of [[long],[duplicate,end],[duplicate,cross]]){
      expect(withoutBoothFronts(walls,[front],100,100)).toEqual(walls);
    }
    const opening=segment(68,30,68,35);
    expect(withoutBoothFronts([duplicate],[front],100,100,[opening])).toEqual([duplicate]);
  });
});

describe('Slab behind a dining booth',()=>{
  function repair({gap=false,single=false,thin=false,hole=false,miss=false,shallow=false,transpose=false}={}){
    const {bounds,ink}=scene({single});
    const {right:w,bottom:h}=bounds;
    const pixels=new Uint32Array(w*h).fill(0xffffffff);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const wall=y>=18&&y<=(thin?18:22)&&(!gap||x<69||x>73);
      if(ink(x,y)||wall)pixels[transpose?x*h+y:y*w+x]=0xff000000;
    }
    const l=miss?130:61,r=l+21,d=shallow?90:116;
    const contour=(vertices:number[][])=>{
      const points=vertices.map(([x,y])=>transpose?{x:y*100/h,y:x*100/w}:{x:x*100/w,y:y*100/h});
      return transpose?points.reverse():points;
    };
    const rings=[contour([[8,15],[l,15],[l,d],[r,d],[r,15],[301,15],[301,165],[8,165]])];
    if(hole)rings.push(contour([[69,37],[69,43],[75,43],[75,37]]));
    const sheet={pixels,width:transpose?h:w,height:transpose?w:h};
    return repairBoothSlab(sheet,rings)[0];
  }

  it('bridges only a documented continuous façade crossing a table and chair',()=>{
    expect(repair()).toHaveLength(6);
    expect(repair({transpose:true})).toHaveLength(6);
  });

  it('preserves openings, holes, unrelated notches and incomplete settings',()=>{
    for(const options of [{gap:true},{thin:true},{single:true},{hole:true},{miss:true},{shallow:true}]){
      expect(repair(options)).toHaveLength(8);
    }
  });
});
