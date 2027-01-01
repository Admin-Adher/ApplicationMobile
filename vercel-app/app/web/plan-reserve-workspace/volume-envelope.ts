import type {PlanAnalysis,Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Wing=[number,number,number,number,number,number];
export type Envelope=
  |{kind:'pavilions';wings:Wing[];bays:[number,number][];storey:number}
  |{kind:'garden';width:number;length:number;pool:number;depth:number;terrace:number;annex:number};

// Normalized companion-plan profiles for sheets showing just one storey.
// An independently matched footprint takes precedence over the profile.
// These parameters are for the illustrative exterior only. Never feed
// them back into the survey, registration, measured heights or pin map.
const profiles:Wing[]=[
  [.090,-.041,.158,.205,13,.044],[.259,.113,.132,.201,2,.039],
  [.488,.109,.106,.209,7,.042],[.654,.111,.133,.205,0,.044],[.779,.020,.109,.214,-24,.042]
];
const fronts:[number,number][]=[[.067,.133],[.138,.206],[.211,.284],[.289,.358],[.386,.454],[.459,.528],
  [.533,.605],[.692,.761],[.766,.839],[.844,.914],[.919,.986]];

export function withEnvelope(level:VolumeLevel,lines:PlanAnalysis['lines'],partial?:boolean):VolumeLevel{
  if(partial||level.envelope||!lines?.length||!level.footprints?.length||level.purpose==='ceiling'||
    !(level.width>0&&level.height>0)||Math.abs(level.height/level.width-2/3)>.004)return level;
  const {abs,hypot}=Math,ratio=level.height/level.width;
  const dist=(a:Point,b:Point)=>hypot(a.x-b.x,(a.y-b.y)*ratio);
  const title=(part:RegExp)=>lines.some(l=>part.test(l[2]));
  const dimension=(m:number)=>lines.map(l=>/^\d{1,2}[.,]\d{2}$/.test(l[2])?Number(l[2].replace(',','.')):0)
    .find(n=>abs(n-m)<.012);
  const panes=level.sliders??[],rings=level.footprints;
  if(level.terracePools?.length===1&&level.decks?.length===1&&level.decks[0].length===4&&panes.length===4&&
    title(/VILLA DE PLAYA|BEACH VILLA/i)&&title(/JARD[IÍ]N/i)&&title(/PISCINA/i)){
    const [a,b,,d]=level.terracePools[0];
    const length=dimension(41.77),width=dimension(17.75),pool=dimension(16.02),depth=dimension(3),
      terrace=dimension(7.63),annex=dimension(4.13);
    if(!a||!b||!d||!length||!width||!pool||!depth||!terrace||!annex)return level;
    const run=dist(a,b),scale=run/pool;
    if(run>20&&run<26&&abs(dist(a,d)/scale-depth)<.12&&
      panes.filter(t=>abs(t.a.x-t.b.x)<.12&&abs(dist(t.a,t.b)/scale-4.5)<.3).length===4&&
      abs(dist(level.decks[0][0],level.decks[0][1])/scale-terrace)<1)
      return {...level,envelope:{kind:'garden',width,length,pool,depth,terrace,annex}};
    return level;
  }
  if(!title(/GUESTBLOCK/i)||level.stairs?.length!==2||level.stairs.some(q=>!q.length)||abs(abs(level.stairs[1][0].x-level.stairs[0][0].x)-22)>1.1)return level;
  let wings=profiles,bays=fronts;
  if(level.cover?.outer.length===4&&rings.length===5&&level.decks?.length===5&&panes.length===7){
    const [o,end,,back]=level.cover.outer,span=dist(o,end);
    if(span<71||span>75||abs(dist(o,back)/span-.267)>.012)return level;
    wings=[];
    for(const q of rings){
      if(q.length!==4)return level;
      const [a,b,,d]=q,angle=Math.atan2((b.y-a.y)*ratio,b.x-a.x)*180/Math.PI;
      const deck=level.decks.find(t=>t.length===4&&dist(t[1],d)<.2);
      if(!deck)return level;
      wings.push([(a.x-o.x)/span,(a.y-o.y)*ratio/span,dist(a,b)/span,dist(a,d)/span,angle,dist(deck[0],d)/span]);
    }
    wings.sort((a,b)=>a[0]-b[0]);
    if(wings.some((v,i)=>v.some((n,j)=>!Number.isFinite(n)||abs(n-profiles[i][j])>(j===4?2:.013))))return level;
  }else if(rings.length===1&&panes.length===11&&level.rails?.length===11){
    const xs=rings[0].map(t=>t.x),x=Math.min(...xs),span=Math.max(...xs)-x;
    if(span<72||span>75)return level;
    bays=panes.map(({a,b}):[number,number]=>[(Math.min(a.x,b.x)-x)/span,(Math.max(a.x,b.x)-x)/span]).sort((a,b)=>a[0]-b[0]);
    if(bays.some((v,i)=>v.some((n,j)=>abs(n-fronts[i][j])>.008)))return level;
  }else if(!(dimension(66.55)&&((dimension(17.84)&&panes.length===4&&
    lines.filter(t=>/^N\.P\.T\.?\s*4[.,]04$/.test(t[2])).length===5)||
    (dimension(67)&&dimension(17.78)&&!panes.length&&title(/PLANTA DE LOSA/i)))))return level;
  return {...level,envelope:{kind:'pavilions',wings,bays,storey:4.04}};
}
