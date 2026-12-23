import { describe, expect, it } from 'vitest';
import type { Catalog, Draft, Result, Task } from '../lib/copilot/contracts';
import { parseInput } from '../vercel-app/lib/copilot-input';
import {
  beginForm, changeTone, localSuggestions, makeInput, reminderParts, suggestedSelection,
  visibleCandidates, type WebContext,
} from '../vercel-app/app/web/copilot/model';

const catalog: Catalog = {
  project:'Site A', enabled:true, canCreate:true, canExport:true, remaining:7300,
  reserves:[{ id:'r', label:'Joint manquant' }],
  visits:[{ id:'v', label:'Visite 1' }], companies:[{ id:'a',label:'Alu' },{ id:'b',label:'Bois' }],
  plans:[{ id:'p', label:'RDC' }], documents:[{ id:'d', label:'CCTP' }],
};
function request(task: Task, context: WebContext) {
  return makeInput(task,beginForm(task,context),'site','fr',catalog,context);
}

describe('Actions dans la page d’origine', () => {
  it('limite les relances aux entreprises et réserves accessibles de la fiche', () => {
    const current = { choice:'a', reserveId:'r', companyIds:['a'] };
    expect(parseInput(request('reminder',current))).toMatchObject({ companyId:'a', reserveId:'r', tone:'warm' });
    expect(request('reminder',{ ...current, choice:'b' })).toBeNull();
    expect(request('reminder',{ ...current, reserveId:'other' })).toBeNull();
    expect(request('reminder',{ ...current, companyIds:[] })).toBeNull();
    expect(request('visit',{ ...current, choice:'v' })).not.toHaveProperty('reserveId');
  });

  it('conserve la question et les corrections propres à chaque ton', () => {
    const result: Result = { mode:'model', text:'Bonjour', sources:[] };
    const first = { ...beginForm('reminder',{ choice:'a',question:'Demander un délai' }), result, edited:'Brouillon', subject:'Mon objet' };
    const firm = changeTone(first,'firm');
    expect(firm.edited).toBeUndefined();
    expect(firm.result).toBeUndefined();
    expect(makeInput('reminder',firm,'site','fr',catalog)?.tone).toBe('firm');
    const changed = { ...firm, question:'Demander une date', result, edited:'Date attendue' };
    const warm = changeTone(changed,'warm');
    expect(warm).toMatchObject({ edited:first.edited, question:first.question, subject:first.subject });
    expect(changeTone(warm,'firm')).toMatchObject({ edited:changed.edited, question:changed.question });
  });

  it.each(['Objet –','Subject:','Asunto -'])('sépare le sujet du message avec %s', prefix => {
    expect(reminderParts(prefix + ' Ma relance\n\nMon message', 'Site')).toEqual({ subject:'Ma relance', body:'Mon message' });
    expect(reminderParts('Mon message','Site')).toEqual({ subject:'Site', body:'Mon message' });
  });

  it('centre les questions et les risques de retard sans ajouter de contexte aux autres usages', () => {
    const focus = { kind:'task' as const,id:'t' };
    const context = { focus,question:'Quels risques ?' };
    for (const task of ['chat','delays'] as const) {
      expect(parseInput(request(task,context))).toMatchObject({ task,focus });
    }
    expect(request('delays',{ focus:{ kind:'visit',id:'v' } })).not.toHaveProperty('focus');
    expect(request('summary',context)).not.toHaveProperty('focus');
    expect(request('dictate',context)).not.toHaveProperty('focus');
  });

  it('réutilise le document, la visite ou la page visible uniquement pour son action', () => {
    expect(request('plan',{ choice:'p',page:4 })).toMatchObject({ planId:'p',page:4 });
    expect(request('search',{ choice:'d',page:7,question:'Menuiseries' })).toMatchObject({ documentId:'d',page:7 });
    expect(request('search',{ choice:'p',question:'Menuiseries' })).toBeNull();
    expect(request('visit',{ choice:'v',page:7 })).toMatchObject({ visitId:'v' });
    expect(request('visit',{ choice:'v',page:7 })).not.toHaveProperty('page');
  });

  it('protège les valeurs saisies sans sélectionner des champs vides', () => {
    const draft: Draft = { title:'Fuite',description:'Reprise du joint',zone:'Salle de bain',lotId:'L',level:'   ',priority:'medium' };
    expect(suggestedSelection(draft,{ title:'Mon titre',zone:'Séjour',priority:'high' })).toEqual(['description','lotId']);
    expect(suggestedSelection(draft)).toEqual(['title','description','zone','lotId','priority']);
  });
});

describe('Recherche de doublons durant la saisie', () => {
  const row = { id:'r',chantier_id:'A',title:'Joint de fenêtre manquant',level:'RDC',zone:'Appartement 203',plan_number:42 };
  const rows = [
    row,{ ...row,id:'other',chantier_id:'B' },{ ...row,id:'draft' },{ ...row,id:'done',status:'closed' },
    { ...row,id:'archived',archived_at:'2025' },{ ...row,id:'deleted',deleted_at:'2025' },
    { ...row,id:'obs',kind:'observation' },{ ...row,id:'wrongRoom',zone:'Appartement 204' },
    { ...row,id:'wrongLevel',level:'R+1' },
  ];
  const probe = { projectId:'A',title:'Joint de fenêtre absent',location:row.zone,level:row.level,excludeId:'draft' };
  const candidates = visibleCandidates(rows,probe.projectId,probe.excludeId);
  it('limite le rapprochement aux réserves ouvertes pertinentes du chantier courant', () => {
    expect(candidates.map(x => x.r.id)).toEqual(['r','wrongRoom','wrongLevel']);
    expect(visibleCandidates(rows,'all')).toEqual([]);
    expect(localSuggestions(candidates,{ ...probe,title:'Jo' })).toEqual([]);
    expect(localSuggestions(candidates,{ ...probe,projectId:'B' })).toEqual([]);
    const matches = localSuggestions(candidates,probe);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ kind:'reserve',id:'r',label:'#42 · Joint de fenêtre manquant' });
    expect(beginForm('duplicates',{ matches,matchText:probe.title })).toMatchObject({
      question:probe.title,result:{ mode:'rules',sources:matches },
    });
    expect(beginForm('summary',{ matches }).result).toBeUndefined();
  });

  it('borne la liste des suggestions et masque la fiche courante', () => {
    const many = Array.from({length:18},(_,i) => ({...row,id:String(i)}));
    const matches = localSuggestions(visibleCandidates(many,'A'),{...probe,excludeId:'0'});
    expect(matches).toHaveLength(6);
    expect(matches.some(m => m.id === '0')).toBe(false);
  });
});
