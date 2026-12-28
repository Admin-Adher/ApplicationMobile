import {describe,expect,it} from 'vitest';
import type {Interior,PlanFeature} from '../lib/copilot/plan-intelligence';
import type {Sheet} from '../vercel-app/lib/copilot-compare';
import {bedroomEvidence} from '../vercel-app/lib/copilot-bedrooms';

function sheet(text='',features:PlanFeature[]=[],interiors:Interior[]=[]):Sheet{
  return {
    source:{kind:'plan',id:'p',label:'Floor plan'},memory:{version:0,revisions:[]},
    input:{projectId:'s',planId:'p',task:'plan',lang:'en',page:1,pages:[{page:1,text}],
      analysis:{width:800,height:600,lines:[],features,interiors}},
  };
}
const room=(id:string,label:string,x=10):PlanFeature=>({id,label,x,y:10,kind:'room'});
const enclosure=(left:number,right:number,clue:'bed'|'beds'='bed'):Interior=>({
  x:(left+right)/2,y:10,clue,polygon:[{x:left,y:5},{x:right,y:5},{x:right,y:15},{x:left,y:15}],
});

describe('Bedroom evidence on a single drawing',()=>{
  it('uses the selected page, deduplicates translated labels and reads the whole register',()=>{
    const s=sheet('Habitación #805 · chambre n°805 · dormitorio principal B808 · GUEST ROOM 806A');
    s.input.analysis!.lines.push([20,20,'Chambre 805']);
    s.input.pages!.push({page:2,text:'BEDROOM 811'});
    expect(bedroomEvidence(s)).toEqual({ids:['805','806A','B808'],suggested:0});
    const many=Array.from({length:150},(_,i)=>'Bedroom '+(i+7000)).join(' ');
    expect(bedroomEvidence(sheet(many)).ids).toHaveLength(150);
  });

  it('uses the room code after the bedding type, even in a text-only fallback',()=>{
    const s=sheet('DORMITORIO PRINCIPAL 81 DORMITORIO 1 (TWIN) 82 DORMITORIO 2 (KING) 83');
    s.input.analysis=undefined;
    expect(bedroomEvidence(s)).toEqual({ids:['81','82','83'],suggested:0});
  });

  it('normalizes a single detailed unit but keeps distinct subspaces sharing a prefix',()=>{
    const s=sheet('BEDROOM 855-06 TERRACE 855-07');
    expect(bedroomEvidence(s).ids).toEqual(['855-06']);
    s.source.label='855';
    expect(bedroomEvidence(s).ids).toEqual(['855']);
    s.input.pages![0].text+=' DORMITORIO 855-08';
    expect(bedroomEvidence(s).ids).toEqual(['855-06','855-08']);
  });

  it('does not promote generic rooms, dimensions, titles or unverified features to bedrooms',()=>{
    const s=sheet('IT ROOM 530 · BAÑO 531 · CHAMBRE FROIDE 532 · BEDROOM 18.5 m² · CHAMBRE 350 CM · CHAMBRE 18m²',
      [{...room('a','Chambre 533'),inferred:true},{...room('b','Bedroom 534'),reference:'detail'},
        {...room('c','Bedroom 535'),learned:true},{...room('d','Bedroom 536'),candidate:true}]);
    s.source.label='Chambre 537';
    expect(bedroomEvidence(s)).toEqual({ids:[],suggested:0});
  });

  it('honors rejections and corrections even if the PDF still contains the original text',()=>{
    const first=room('a','Bedroom 605'),second=room('b','Bedroom 606',40);
    const s=sheet('BEDROOM 605 BEDROOM 606',[first,second],[enclosure(5,15)]);
    s.memory.revisions=[{action:'reject',feature:first},{action:'correct',feature:{...second,label:'Bedroom 607'}}];
    expect(bedroomEvidence(s)).toEqual({ids:['607'],suggested:0});
  });

  it('counts an enclosing twin room once and ignores isolated symbols and denied fragments',()=>{
    const s=sheet('',[],[enclosure(5,12),enclosure(14,20),enclosure(4,21,'beds'),enclosure(35,45),
      {...enclosure(60,70),fragment:true},{x:85,y:70,clue:'bed'}]);
    expect(bedroomEvidence(s)).toEqual({ids:[],suggested:2});
    expect(s.input.analysis!.interiors![0].clue).toBe('bed');
  });

  it('never counts a printed room twice and keeps unnumbered labels provisional',()=>{
    const s=sheet('Bedroom 709',[room('a','Bedroom 709'),room('b','DORMITORIO PRINCIPAL',40)],
      [enclosure(5,15),enclosure(35,45),enclosure(60,70)]);
    expect(bedroomEvidence(s)).toEqual({ids:['709'],suggested:2});
    expect(bedroomEvidence(sheet('Chambre 709',[],[enclosure(5,15)]))).toEqual({ids:['709'],suggested:0});
    expect(bedroomEvidence(sheet('Bedroom 709',[room('a','Bedroom')]))).toEqual({ids:['709'],suggested:0});
  });
});
