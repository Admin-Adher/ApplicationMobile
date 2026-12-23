import { describe, expect, it } from 'vitest';
import { revise, reviewMatch } from '../vercel-app/app/inspection/review-model';
import { recordEdit } from '../vercel-app/app/inspection/review-evidence';
import type { InspectionContext, InspectionItem } from '../vercel-app/lib/inspection-types';

const context:InspectionContext={
  plan:{name:'A',building:'B',level:'RDC',revision:'A',id:'p',fileType:'png'},
  companies:[{id:'m',name:'Bois'},{id:'v',name:'Vitres'}],
  lots:[{id:'1',name:'Menuiserie'}],
  rules:[{zone:'Séjour',companyId:'m',responsible:'Camille',lotId:'1'},
    {zone:'Cuisine',companyId:'v',responsible:'Alex',lotId:'1'}],
  existing:[],mep:[],
};
const item:InspectionItem={id:'i',at:2,x:12,y:14,zone:'Séjour',trade:'Menuiserie',lotId:'1',
  companyId:'m',responsible:'Choix manuel',priority:'medium',deadline:'',title:'Joint',description:'À reprendre',
  warnings:[],duplicateIds:[],confirmed:true,selected:false,action:'',source:'ai',pointVerified:true};

describe('inspection editor preserves deliberate choices',()=>{
  it('distinguishes a net edit from retyping and preserves earlier edits and rejections',()=>{
    const changed=recordEdit(item,{...item,title:'Join'});
    expect(changed.decision).toBe('edited');
    expect(recordEdit(changed,{...changed,title:'Joint '},item)).toMatchObject({wasEdited:false,decision:'pending'});
    expect(recordEdit(changed,item,changed)).toMatchObject({wasEdited:true,decision:'edited'});
    const rejected={...item,decision:'rejected' as const};
    expect(recordEdit(rejected,changed,rejected)).toMatchObject({decision:'rejected',selected:false,wasEdited:true});
  });
  it('does not reassign the observation when a zone is edited letter by letter',()=>{
    let row=item;
    for(const zone of ['Séjou','Séjour','Sejour','','Cuisine']){
      row=revise(row,{zone},context,'fr');
      expect(row).toMatchObject({zone,companyId:'m',responsible:'Choix manuel',pointVerified:false,confirmed:false,x:12,y:14});
    }
    expect(reviewMatch(row,context,'fr')).toMatchObject({companyId:'v',responsible:'Alex'});
  });
  it('keeps confirmations on a deadline change and restores a pin check only explicitly',()=>{
    const row=revise(item,{deadline:'2026-12-30'},context,'fr');
    expect(row).toMatchObject({confirmed:true,pointVerified:true,selected:false});
    expect(revise(row,{x:52},context,'fr')).toMatchObject({confirmed:false,pointVerified:false,zone:item.zone});
    expect(revise(row,{at:5},context,'fr')).toMatchObject({confirmed:false,pointVerified:false});
    expect(revise(row,{pointVerified:false},context,'fr').confirmed).toBe(true);
    expect(revise(row,{companyId:'v'},context,'fr')).toMatchObject({confirmed:false,pointVerified:true,responsible:item.responsible});
  });
  it.each(['fr','es','en'] as const)('removes only the unavailable lot reminder in %s',lang=>{
    const row={...item,lotId:'',warnings:['Lot à préciser.','Visite terrain'],title:'Coffret C15'};
    const empty={...context,lots:[],rules:[],mep:[{id:'m',label:'C15',status:'open'}]};
    const alerts=revise(row,{priority:'high'},empty,lang).warnings;
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toBe('Visite terrain');
    expect(alerts[1]).toContain('C15');
    expect(reviewMatch(row,context,lang).warnings).toHaveLength(1);
  });
});
