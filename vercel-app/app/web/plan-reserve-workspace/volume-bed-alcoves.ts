import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

// Repeated suite detail, scaled in the local window frame (13 samples
// across one light). Positive x runs towards the foot of the bed.
// A bed alone never warrants extending a wall or adding a service bay.
export function bedAlcoves(sheet:SheetPixels,level:VolumeLevel):VolumeLevel{
  const {pixels,width,height}=sheet;
  if(level.purpose||!level.footprints?.length||!level.structuralWalls?.length||!level.beds?.length||
    !level.nightstands?.length||!level.consoles?.length||!level.sliders?.length||
    !level.openings?.length||level.openings.length>100||level.structuralWalls.length>950||
    width<100||height<100||pixels.length!==width*height)return level;
  const beds=level.beds.slice(),nightstands=level.nightstands.slice(),consoles=level.consoles.slice();
  const sliders=level.sliders.slice(),bedsideShelves=[...level.bedsideShelves??[]];
  const headboardBackings=[...level.headboardBackings??[]],bedsideLights=[...level.bedsideLights??[]];
  const serviceVoids=[...level.serviceVoids??[]],posts=[...level.posts??[]];
  const wardrobes=[...level.wardrobes??[]],bedroomInsets=[...level.bedroomInsets??[]];
  let walls=level.structuralWalls.slice(),changed=false;
  for(const window of level.openings){
    if(!window.casement||!window.deepReveal)continue;
    const cx=(window.a.x+window.b.x)*width/200,cy=(window.a.y+window.b.y)*height/200;
    const dx=(window.b.x-window.a.x)*width/1300,dy=(window.b.y-window.a.y)*height/1300;
    const k=dx*dx+dy*dy;
    if(!(k>.35&&k<6))continue;
    for(const across of [1,-1])for(const along of [1,-1]){
      const local=(v:Point)=>{
        const x=v.x*width/100-cx,y=v.y*height/100-cy;
        return {x:across*(dx*y-dy*x)/k,y:along*(dx*x+dy*y)/k};
      };
      const p=(x:number,y:number)=>({x:(cx-across*dy*x+along*dx*y)*100/width,y:(cy+across*dx*x+along*dy*y)*100/height});
      const box=(x:number,y:number,r:number,b:number)=>[p(x,y),p(x,b),p(r,b),p(r,y)];
      const line=(x:number,y:number,r:number,b:number,w:number)=>({a:p(x,y),b:p(r,b),widthPct:w*Math.sqrt(k)*100/width});
      const limits=({a,b}:{a:Point;b:Point})=>{
        const u=local(a),v=local(b);
        return {l:Math.min(u.x,v.x),r:Math.max(u.x,v.x),t:Math.min(u.y,v.y),b:Math.max(u.y,v.y)};
      };
      const slider=sliders.findIndex(s=>{
        const q=limits(s);
        return s.panels===3&&Math.abs(q.t-200)<2&&q.b-q.t<1&&Math.abs(q.l-5)<1.5&&Math.abs(q.r-84)<1.5;
      });
      if(slider<0)continue;
      const match=(qs:Point[][],x:number,y:number,w:number,h:number)=>qs.findIndex(q=>{
        if(q.length!==4)return false;
        const {l,r,t,b}=limits({a:q[0],b:q[2]});
        return Math.abs(x-(l+r)/2)<3&&Math.abs(y-(t+b)/2)<3&&Math.abs(r-l-w)<3&&Math.abs(b-t-h)<4.5;
      });
      const bed=match(beds,27,94,42,39),short=match(nightstands,9,65,8,10),long=match(nightstands,9,125,8,10);
      const opposite=match(consoles,79,99,9,89);
      if(Math.min(bed,short,long,opposite)<0||wardrobes.some(q=>q.some(v=>{
        const {x,y}=local(v);return x>73&&x<87&&y>-26&&y<15;
      })))continue;
      const spans=walls.map(limits);
      const left=spans.findIndex(q=>Math.abs(q.l-88)<1&&q.r-q.l<.5&&q.t< -27&&Math.abs(q.b-195)<2);
      const postWall=spans.findIndex(q=>Math.abs(q.l-76)<1&&q.r-q.l<.5&&Math.abs(q.t-149)<2&&Math.abs(q.b-188)<2);
      const top=spans[left];
      const head=spans.find(q=>Math.abs(q.l+1.9)<.35&&q.r-q.l<.5&&q.t<16&&q.b>201);
      if(!head||left<0||postWall<0)continue;
      const gauge=walls[spans.indexOf(head)].widthPct;
      if(!gauge||head.r-head.l>.01)continue;
      const face=(head.l+head.r)/2+gauge*width/(200*Math.sqrt(k));
      if(Math.abs(face-1.8)>.35)continue;
      if([...level.doors??[],...level.passages??[],...level.openings,...level.slidingAccess??[],
          ...sliders.filter((_,i)=>i!==slider)].map(limits).some(q=>q.l<90&&q.r>1&&q.b>15&&q.t<198))continue;
      // Confirm all three sides of the recess, the narrow lower return,
      // and the independent L beside the passage. Ignore dimension lines.
      const tone=(x:number,y:number)=>{
        const a=p(x,y),i=Math.floor(a.x*width/100),j=Math.floor(a.y*height/100);
        if(i<0||j<0||i>=width||j>=height)return 255;
        const v=pixels[j*width+i];return ((v&255)+(v>>>8&255)+(v>>>16&255))/3;
      };
      const stroke=(x:number,y:number,r:number,b:number,limit=155)=>[-.75,0,.75].some(offset=>{
        let hits=0;
        for(let i=0;i<20;i++)if(tone(x+(r-x)*i/19+(x===r?offset:0),y+(b-y)*i/19+(y===b?offset:0))<limit)hits++;
        return hits>=14;
      });
      if(!stroke(74.5,16,74.5,52)||!stroke(80.6,24,80.6,45)||!stroke(76,15,85,15)||
         !stroke(76,47.5,85,47.5)||!stroke(75,150,75,187)||!stroke(76,149,86,149)||
         !stroke(76,187,85,187)||!stroke(85,188,85,195)||!stroke(3,53,52,53)||
         !stroke(53,35,53,52)||!stroke(3,50,48,50)||tone(81,176)<185)continue;
      const lamp=(y:number)=>[7,9,11].every(x=>[y-1,y,y+1].filter(t=>tone(x,t)<169).length>=2);
      if(!lamp(64)||!lamp(125)||!stroke(13,131,13,182,222))continue;
      // Replace only the rough long lining, the floating end and the
      // two measured slider stubs. Preserve the shared transverse wall.
      const stubs=spans.map((q,i)=>({q,i})).filter(({q})=>Math.abs(q.t-200.5)<1.5&&q.b-q.t<.5&&
        ((Math.abs(q.r-5)<1&&q.l<0)||(Math.abs(q.l-84)<1&&q.r>87)));
      if(stubs.length!==2)continue;
      walls=walls.filter((_,i)=>i!==left&&i!==postWall&&!stubs.some(s=>s.i===i));
      const v=(l:number,r:number,t:number,b:number)=>walls.push(line((l+r)/2,t,(l+r)/2,b,r-l));
      const h=(l:number,r:number,t:number,b:number)=>walls.push(line(l,(t+b)/2,r,(t+b)/2,b-t));
      const voidBox=(l:number,t:number,r:number,b:number)=>serviceVoids.push(box(l,t,r,b));
      v(top.l-1,top.l+1,top.t,-25.6);
      v(85.1,89.5,-25.6,15);
      wardrobes.push(box(75,-25.5,85.1,-5.1),box(75,-5.1,85.1,15));
      // Small inset facing the other side of the partition, surrounded
      // by two transverse pockets and a narrow longitudinal one.
      v(74.2,76.2,15,52.8);
      v(85.1,89.5,15,22.8);
      v(87.2,89.5,22.8,46);
      v(85.1,89.5,46,149);
      h(76.2,85.1,15,17);h(76.2,85.1,20.8,22.8);
      h(76.2,85.1,46,48);h(76.2,85.1,50,52.8);
      v(78.9,81,22.8,46);
      voidBox(76.2,17,85.1,20.8);voidBox(76.2,22.8,78.9,46);voidBox(76.2,48,85.1,50);
      consoles.push(box(81,22.8,87.2,46));
      consoles[opposite]=box(85.1,52.8,74.2,149);
      // The lower enclosure narrows at the sill. Keep its tail open
      // internally, joining the return to the sliding frame at the toe.
      v(87.1,89.5,149,195.4);
      h(74.2,87.1,149,151);
      v(74.2,76.2,151,185.8);
      h(74.2,86,185.8,187.8);
      v(84,86,187.8,195.4);
      voidBox(76.2,151,87.1,185.8);voidBox(86,185.8,87.1,195.4);
      if([79,81,83].every(x=>[157,159,161].every(y=>tone(x,y)<178))){
        posts.push({a:p(80.15,153.93),b:p(82.21,163.55),square:true});
      }
      h(84,89.5,195.4,201.4);h(face,5,195.4,201.4);
      sliders[slider]={...sliders[slider],...line(84,198.4,5,198.4,6)};
      // Return aligned with the cistern wall. The two leaves face the
      // passage, with a solid partition behind the cabinet.
      v(50.5,53.35,34.8,53);
      h(face,50.5,50,53);
      wardrobes.push([p(face,34.8),p(50.5,34.8),p(50.5,50),p(face,50)]);
      // Anchor the lining to the inner face and cover the entire long top.
      // Undo the edge allowances in the padded head and the stone caps
      // while keeping the foot of the bed and both fronts on the PDF.
      const support=face+1.75,end=185.55;
      const board=(support-.001*49.45)/.999,back=(support-.002*13)/.998;
      headboardBackings.push(box(face,55.2,support,end));
      beds[bed]=box(board,73.7,49.45,115.1);
      nightstands[short]=box(back,56.7,13,71.7);
      nightstands[long]=box(back,117.1,13,131.7);
      bedsideShelves.push(box(13,117.1,back,end));
      for(const y of [64.3,125.3])bedsideLights.push(box(4.9,y-4.05,13,y+4.05));
      bedroomInsets.push(box(2,15,86,195.6));
      changed=true;
    }
  }
  return changed?{...level,structuralWalls:walls,beds,nightstands,consoles,wardrobes,serviceVoids,posts,
    bedroomInsets,headboardBackings,bedsideLights,bedsideShelves,sliders}:level;
}
