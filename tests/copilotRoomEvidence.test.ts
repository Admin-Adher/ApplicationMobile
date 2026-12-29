import {describe,expect,it} from 'vitest';
import type {PlanFeature} from '../lib/copilot/plan-intelligence';
import type {Sheet} from '../vercel-app/lib/copilot-compare';
import {bedroomEvidence} from '../vercel-app/lib/copilot-bedrooms';
import {roomRegister} from '../vercel-app/lib/copilot-rooms';

function drawing(text:string,labels:string[]=[]):Sheet {
  const features:PlanFeature[]=labels.map((label,i)=>({kind:'room',label,id:'mark'+i,x:10+i*20,y:10}));
  return {source:{kind:'plan',id:'sheet',label:'Layout'},memory:{version:0,revisions:[]},
    input:{projectId:'demo',planId:'sheet',task:'plan',lang:'en',question:'How many bedrooms?',
      pages:[{page:1,text}],analysis:{width:950,height:700,features,lines:features.map(f=>[f.x,f.y,f.label])}}};
}

describe('Bedroom tags in context',()=>{
  it.each([
    ['CHAMBRE 36 (DE TIRAGE) · Chambre 37 — de visite · CHAMBRE 38 (FROIDE)', ['CHAMBRE 36','Chambre 37','Chambre 38']],
    ['CHAMBRE 39 (FROIDE) 258 · HABITACIÓN 40 (TÉCNICA) 259', ['CHAMBRE 39','HABITACIÓN 40']],
    ['HABITACIÓN 42 (TÉCNICA) · HABITACIÓN 43 FRÍA · HABITACIÓN 44 DE MÁQUINAS', ['Habitación 42','Habitación 43','Habitación 44']],
    ['AHU ROOM 71 · GENERATOR ROOM 72 · ELEC. ROOM 73 · TELECOM ROOM 74', ['Room 71','Room 72','Room 73','Room 74']],
    ['Bedroom 17′-6″ × 14′ · Bedroom 18’ x 11’ · Bedroom 19 X12 · Chambre 20 × 10', ['Bedroom 17','Bedroom 18','Bedroom 19','Chambre 20']],
    ['Bedroom 23x 15 ft · Chambre 24 mètres carrés · Chambre 25 centimètres · Dormitorio 26 m²', ['Bedroom 23X','Chambre 24','Chambre 25','Dormitorio 26']],
  ] as const)('does not reintroduce a truncated non-room tag from a line or feature in %s',(text,labels)=>{
    const sheet=drawing(text,[...labels]);
    expect(roomRegister(sheet.input,sheet.memory,true)).toBeUndefined();
    expect(bedroomEvidence(sheet)).toEqual({ids:[],suggested:0});
  });

  it('preserves independent room codes near dimensions and service labels',()=>{
    const sheet=drawing('BEDROOM #33 16.4 m² · CHAMBRE 35 GENERATOR ROOM 36 · BEDROOM 33′ × 12′ · HABITACIÓN C-45B 13 m² · ROOM 47',
      ['BEDROOM 33','CHAMBRE 35','HABITACIÓN C-45B','ROOM 47']);
    expect(roomRegister(sheet.input,sheet.memory,true)).toMatchObject({identifiers:['33','35','47','C-45B']});
    expect(bedroomEvidence(sheet)).toEqual({ids:['33','35','C-45B'],suggested:0});
  });

  it('distinguishes explicit letter suffixes from compact metric and multiplication notation',()=>{
    const sheet=drawing('Chambre n° 14M 20 m² · Bedroom #15X 210 sq ft · Chambre 14m² · Bedroom 15x 10 ft');
    expect(bedroomEvidence(sheet)).toEqual({ids:['14M','15X'],suggested:0});
  });

  it('uses the full bedding code even if the page extract omitted the tag',()=>{
    const sheet=drawing('',['Dormitorio 9']);
    sheet.input.analysis!.lines.push([10,10,'DORMITORIO 9 (TWIN) 96']);
    expect(bedroomEvidence(sheet)).toEqual({ids:['96'],suggested:0});
  });

  it('keeps printed evidence if an unverified overlay repeats its label',()=>{
    const sheet=drawing('BEDROOM 61',['Bedroom 61','Bedroom 61']);
    sheet.input.analysis!.features[1].reference='overlay';
    expect(bedroomEvidence(sheet)).toEqual({ids:['61'],suggested:0});
  });

  it('does not restore an equipment correction as a suggested bedroom through a bed contour',()=>{
    const sheet=drawing('BEDROOM 68',['Bedroom 68']);
    const analysis=sheet.input.analysis!;
    analysis.interiors=[{clue:'bed',x:10,y:10,polygon:[{x:6,y:6},{x:14,y:6},{x:14,y:14},{x:6,y:14}]}];
    sheet.memory.revisions=[{action:'correct',feature:{...analysis.features[0],kind:'equipment',label:'AHU 68'}}];
    expect(bedroomEvidence(sheet)).toEqual({ids:[],suggested:0});
    expect(roomRegister(sheet.input,sheet.memory)).toBeUndefined();
  });

  it('lets a human correction supersede stale technical text on the sheet',()=>{
    const sheet=drawing('CHAMBRE 64 (FROIDE)',['Chambre 64']);
    sheet.memory.revisions=[{action:'correct',feature:sheet.input.analysis!.features[0]}];
    expect(bedroomEvidence(sheet)).toEqual({ids:['64'],suggested:0});
  });
});

describe('Hotel room tags on isolated features',()=>{
  it.each([
    ['Chambre familiale communicante n° 020','020'],
    ['CH. PMR A-201','A-201'],
    ['B992 — Chambre double','B992'],
    ['Chambre à lits jumeaux 820','820'],
    ['Habitación adaptada n.º 104B','104B'],
    ['Hab. estándar 052','052'],
    ['714 Hab. matrimonial','714'],
    ['Twin room #918','918'],
    ['Guest rm 813 – 2 Queens','813'],
    ['Standard room D451','D451'],
    ['Chambre d’amis C-82','C-82'],
    ['Ch. enfant 062','062'],
    ['BED RM. 78A','78A'],
    ['DORM. PPAL. B-84','B-84'],
    ['Alcoba de visitas 82','82'],
    ['Recámara de huéspedes 021','021'],
  ])('retains the complete code on %s',(label,id)=>{
    const sheet=drawing(label,[label,label]);
    expect(bedroomEvidence(sheet)).toEqual({ids:[id],suggested:0});
    expect(roomRegister(sheet.input,sheet.memory)).toMatchObject({numberedBedrooms:1,identifiers:[id]});
  });
  it.each([
    'Chambre double 16,3 m²','Chambre PMR 2 places','Chambre 2 lits','Habitación 4 camas',
    'CH. FROIDE 680','Hab. técnica 805','Chambre de tirage 99','Guest room door 890',
    'Bedroom 082 Closet','Vestidor de recámara 203','Chambre 16 – Placard','Wardrobe for the bedroom 291',
    'Balcon de la chambre 863','Lift motor room 930','Dortoir collectif 964','Dormitorio colectivo 805',
    'BR 32','DORM. 56','Chambre à coucher 25 m²','320 mm chambre double','Bedroom 2 beds','Room 420 – ADA','Room service 380',
  ])('does not turn a non-bedroom or ambiguous tag into sleeping-room evidence for %s',label=>{
    expect(bedroomEvidence(drawing(label,[label]))).toEqual({ids:[],suggested:0});
  });
  it('distinguishes an adjacent, separately numbered storage space',()=>{
    const adjacent=drawing('Bedroom 561 Closet 562 Dormitorio principal K-47 Closet principal K-48');
    expect(bedroomEvidence(adjacent)).toEqual({ids:['561','K-47'],suggested:0});
  });
  it('does not pick up a code from a preceding line of raw page text',()=>{
    expect(bedroomEvidence(drawing('781\nChambre double'))).toEqual({ids:[],suggested:0});
  });
  it('honors rejection of abbreviations and reversed tags',()=>{
    const sheet=drawing('',['312 – Chambre PMR','Hab. doble 822']);
    sheet.memory.revisions=sheet.input.analysis!.features.map(feature=>({action:'reject',feature}));
    expect(bedroomEvidence(sheet)).toEqual({ids:[],suggested:0});
  });
});
