import { describe,expect,it } from 'vitest';
import type { Input,Lang,Source } from '../lib/copilot/contracts';
import { isTechnical,technicalReading } from '../vercel-app/lib/copilot-technical';

const source:Source={kind:'plan',id:'sheet',label:'Drawing'};
const memory={version:0,revisions:[]};
function ask(question:string,text:string,lang:Lang='fr',patch:Partial<Input>={}){
  return technicalReading({task:'plan',projectId:'example',planId:source.id,lang,page:2,question,
    pages:[{page:1,text:'Room A-42 9 × 9 m'},{page:2,text}],...patch},memory,source);
}
const analysis=(line:string)=>({width:800,height:600,features:[],lines:[[10,10,line] as [number,number,string]]});

describe('Printed room dimensions',()=>{
  it.each([
    ['fr','Page 2 · Combien mesure la chambre n° A-42 ?','Chambre A-42 — 3,50 x 4,25 m','3,50 x 4,25 m'],
    ['fr','Quelle taille fait la pièce AB-123C ?','Pièce AB‑123C : dim. 350 cm × 4,25 m','350 cm × 4,25 m'],
    ['fr','Quelles sont les cotes de la chambre 42-A ?','CHAMBRE 42-A 3500 × 4250 mm','3500 × 4250 mm'],
    ['fr','Combien de m² dans la pièce M2 ?','Room M2 | S = 13,50 m²','13,50 m²'],
    ['en','What size is guest room no. B2-301?','Guest Room B2-301 : 10 ft by 14 ft','10 ft by 14 ft'],
    ['en','How big is room A-42B?','Room #A-42B 3.5 metres × 4.25 metres','3.5 metres × 4.25 metres'],
    ['en','How many square feet in bedroom A-42?','Bedroom A-42 area 152 sq ft','152 sq ft'],
    ['es','¿Cuánto mide el dormitorio B-42.1?','Dormitorio B-42.1 — 3,50 por 4,25 metros','3,50 por 4,25 metros'],
    ['es','¿Qué tamaño tiene el cuarto 42B?','Cuarto 42B · medidas 320 × 420 cm','320 × 420 cm'],
    ['es','¿Dimensiones de la recámara principal A-71?','Master Bedroom A-71 3.2 x 4.2 m','3.2 x 4.2 m'],
    ['es','¿Cuál es la superficie de la habitación núm. A42?','HABITACIÓN A42 Área 13,86 m2','13,86 m2'],
  ] as const)('reads only attached evidence for %s / %s',(lang,question,note,value)=>{
    const reading=ask(question,note,lang);
    expect(isTechnical(question)).toBe(true);
    expect(reading.direct?.text).toContain(value);
    expect(reading.direct?.sources).toEqual([{...source,page:2}]);
    expect(reading.direct?.text).not.toContain('9 × 9');
  });

  it.each([
    ['fr','Quelle est la largeur de la pièce A-42 ?','largeur 3,65 m'],
    ['en','How long is room A-42?','length 410 cm'],
    ['es','¿Cuál es la altura del dormitorio A-42?','altura 2750 mm'],
    ['es','¿Cuál es el ancho de la estancia A-42?','ancho 325 cm'],
    ['en','How tall is bedroom A-42?','height 3 m'],
  ] as const)('uses the named axis for %s / %s',(lang,question,value)=>{
    const reading=ask(question,'Room A-42 — '+value+' ; area 13.2 m²',lang);
    expect(reading.direct?.text).toContain(value);
    expect(reading.direct?.text).not.toContain('13.2');
  });

  it('distinguishes codes by punctuation, suffix and leading zero without merging plan labels',()=>{
    const notes=['Room A42 3 × 5 m','Room A-42 4 × 5 m','Room 42 5 × 5 m','Room 042 6 × 5 m',
      'Room 42-A 7 × 5 m','Room A-42.1 8 × 5 m'].join('\n');
    for(const [code,value] of [['A42',3],['A-42',4],['42',5],['042',6],['42-A',7],['A-42.1',8]] as const){
      const read=ask('Dimensions de la pièce '+code+' ?',notes);
      expect(read.direct?.text).toContain(value+' × 5 m');
      expect(read.facts?.sameLineDimensions).toEqual([{room:code,value:value+' × 5 m'}]);
    }
    expect(ask('Dimensions de la pièce A-42.2 ?',notes).direct).toBeUndefined();
  });

  it('collapses identical unit conversions across the page and the prepared text',()=>{
    const read=ask('Dimensions de la chambre A-42 ?','Room A-42 — 3.5 × 4 m','fr',{
      analysis:analysis('Chambre A-42 4000 mm × 350 cm'),
    });
    expect(read.facts?.sameLineDimensions).toHaveLength(1);
    expect(read.direct?.text).toContain('4000 mm × 350 cm');
    expect(read.direct?.reliability).not.toBe('ambiguous');
  });

  it('can report the explicitly named width even when it appears second',()=>{
    const read=ask('Largeur de la chambre parentale A-42 ?','Chambre A-42 longueur 4 m × largeur 2,75 m');
    expect(read.direct?.text).toContain('largeur 2,75 m');
    expect(read.direct?.text).not.toContain('4 m');
  });

  it('preserves conflicts and never selects a side or resolves them from the scale',()=>{
    const read=ask('Dimensions de la chambre A-42 ?','Room A-42 — 3 × 4 m\nScale 1:50','fr',{
      analysis:analysis('Chambre A-42 3 × 4.5 m'),
    });
    expect(read.facts?.sameLineDimensions).toHaveLength(2);
    expect(read.direct?.reliability).toBe('ambiguous');
    expect(read.warning).toContain('incompatibles');
    const width=ask('How wide is bedroom 51?','Room 51 3 × 4 m','en');
    expect(width.direct?.reliability).toBe('ambiguous');
    expect(width.direct?.text).toContain('3 × 4 m');
    expect(width.warning).toContain('width or the length');
    const conflict=ask('Área de la habitación 51','Room 51 11 m²\nRoom 51 12 m²','es');
    expect(conflict.warning).toContain('incompatibles');
  });

  it('never pairs a room number, a detached line, an axis, or an untrusted note with a length',()=>{
    for(const value of [
      'Room 42 × 4 m','Room 4 x 5 m','Room 42 m²','Room 42 3 x 4','Room 42 3 × 4 %',
      'Room 42\n3 × 4 m','Axe 42 3 × 4 m','Room 42 axis A-3 3 × 4 m','Room 42 3 × 4 m axis X',
      'Room 42 -3 × 4 m','Room 42 0 x 5 m','Room 42 4 m','Room 42 1:50',
      'Room 42 4 m × 5 m PRIVATE','Room 42 4 m × 5 m ; PRIVATE','Room 42 3 × 4 m²',
    ]){
      const read=ask('Dimensions de la chambre 42 ?',value);
      expect(read.facts?.sameLineDimensions,value).toEqual([]);
      expect(read.direct,value).toBeUndefined();
    }
  });

  it('does not compute a floor area from two spans or a dimension from floor area',()=>{
    expect(ask('Superficie de la chambre 42 ?','Room 42 3 × 4 m').direct).toBeUndefined();
    expect(ask('Dimensions de la chambre 42 ?','Room 42 12 m²').direct).toBeUndefined();
    expect(ask('Périmètre de la chambre 42 ?','Room 42 3 × 4 m').direct).toBeUndefined();
  });

  it('keeps multi-room, incomplete and trade questions in the full evidence path',()=>{
    const note='Room A-42 3 × 4 m';
    for(const q of ['Dimensions des pièces A-42 et A-43 ?', 'Dimensions des pièces A-42, A-43 ?',
      'Compare dimensions of room A-42 to room C-3','Dimensions de la porte de la chambre A-42 ?',
      'Dimensions utiles de la chambre A-42 selon le CCTP ?', '¿Medidas de las ventanas del cuarto A-42?',
      'What size are the bathroom tiles in room A-42?', 'Dimensions de la chambre ?']){
      expect(ask(q,note).direct,q).toBeUndefined();
    }
    expect(ask('Dimensions de la pièce A-42',note,'fr',{analysis:{...analysis(note),partial:true}}).direct).toBeUndefined();
    expect(ask('Dimensions de la pièce A-42',note,'fr',{planId:'other'})).toEqual({});
  });
});
