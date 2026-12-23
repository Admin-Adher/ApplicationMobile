import { describe, expect, it } from 'vitest';
import { tasks, type Catalog, type Draft, type Task } from '../lib/copilot/contracts';
import { parseInput } from '../vercel-app/lib/copilot-input';
import { canRun, draftAssignment, emptyForm, makeInput, mayUseModel, todayLocal, type Form } from '../vercel-app/app/web/copilot/model';
import { hints, local, toolNames } from '../vercel-app/app/web/copilot/copy';

const catalog: Catalog = {
  project: 'Site', enabled: true, canCreate: true, canExport: true, remaining: 600,
  reserves: [{ id: 'R', label: 'Trappe' }], companies: [{ id: 'C', label: 'Electricité' }],
  visits: [{ id: 'V', label: 'OPR' }], plans: [{ id: 'P', label: 'Rez-de-chaussée' }],
  documents: [{ id: 'D', label: 'CCTP' }],
};
const first = 'data:image/jpeg;base64,/9j/AAAA';
const second = 'data:image/jpeg;base64,/9j/BBBB';
const photo = (data: string) => ({ data, file: {} as File });
const images: Form['images'] = [photo(first), photo(second)];
const id: Partial<Record<Task, string>> = { duplicates:'R', verify:'R', visit:'V', reminder:'C', plan:'P', search:'D' };
const request = (task: Task, patch: Partial<Form> = {}, project = 'site') =>
  makeInput(task, { ...emptyForm(), question: ' Panne au 1er ', ...patch }, project, 'fr', catalog);

describe('Actions contextuelles web', () => {
  it('propose les onze fonctions et leurs explications dans les trois langues', () => {
    expect(Object.keys(toolNames).sort()).toEqual([...tasks].sort());
    for (const task of tasks) for (const lang of ['fr','en','es'] as const) {
      expect(local(lang, toolNames[task])).toBeTruthy();
      expect(local(lang, hints[task])).toBeTruthy();
    }
  });

  it.each(tasks)('produit une requête conforme pour %s', task => {
    const body = request(task, { choice: id[task] ?? '', images });
    expect(body).toBeTruthy();
    const file = task === 'plan' || task === 'search'
      ? { assetId: 'A', pageCount: 1, images: [first] } : {};
    expect(parseInput({ ...body, ...file })).toMatchObject({ task, projectId: 'site', lang: 'fr' });
  });

  it('ne transmet que les données utilisées par chaque fonction', () => {
    const state: Partial<Form> = {
      images, question: 'Saisie confidentielle', choice:'R',
      conversation: [{ question:'Avant ?', result:{ text:'Jamais', sources:[], mode:'rules' } }],
    };
    expect(request('summary', state)).toEqual({ task:'summary', projectId:'site', lang:'fr', today:todayLocal() });
    expect(request('duplicates', state)).toEqual({
      task:'duplicates', projectId:'site', lang:'fr', reserveId:'R', today:todayLocal(),
    });
    expect(request('dictate', state)).toEqual({
      task:'dictate', projectId:'site', lang:'fr', question:'Saisie confidentielle', today:todayLocal(),
    });
  });

  it('distingue la consultation locale de l’analyse IA', () => {
    for (const flag of [{ enabled:false }, { remaining:0 }]) {
      const limited = { ...catalog, ...flag };
      expect(tasks.filter(task => canRun(task, limited))).toEqual(['summary','visit','duplicates','delays','reminder','search']);
      expect(mayUseModel('summary', emptyForm(), limited)).toBe(false);
    }
    expect(mayUseModel('duplicates', emptyForm(), catalog)).toBe(false);
    expect(mayUseModel('search', emptyForm(), catalog)).toBe(false);
    expect(mayUseModel('search', { ...emptyForm(), choice:'D' }, catalog)).toBe(true);
    expect(tasks.filter(task => !canRun(task, { ...catalog, canCreate:false }))).toEqual(['dictate','photo','verify','reminder']);
  });

  it('refuse une sélection de chantier absente ou une pièce devenue inaccessible', () => {
    for (const project of ['', 'all']) expect(request('summary', {}, project)).toBeNull();
    for (const task of ['verify','visit','reminder','plan'] as const) {
      expect(request(task, { images })).toBeNull();
      expect(request(task, { images, choice:'OTHER' })).toBeNull();
    }
    expect(request('search', { choice:'OTHER' })).toBeNull();
    expect(request('duplicates', { choice:'OTHER' })).toBeNull();
    expect(request('search')).not.toHaveProperty('documentId');
  });

  it('préserve l’ordre avant / après et bloque deux photos identiques', () => {
    expect(request('verify', { choice:'R', images })?.images).toEqual([first,second]);
    expect(request('verify', { choice:'R', images:[photo(first)] })).toBeNull();
    expect(request('verify', { choice:'R', images:[photo(first),photo(first)] })).toBeNull();
    expect(request('photo')).toBeNull();
    expect(request('photo', { images })?.images).toEqual([first]);
  });

  it('limite la conversation transportée aux quatre derniers échanges sans altérer la saisie', () => {
    const conversation: Form['conversation'] = Array.from({length:10}, (_, i) => ({
      question:String(i).repeat(1900), result:{ text:'Q'.repeat(2200), sources:[], mode:'model' },
    }));
    const history = request('chat', { conversation })?.history;
    expect(history).toHaveLength(8);
    expect(history?.[0]).toEqual({ role:'user', text:'6'.repeat(1500) });
    expect(history?.[7]).toEqual({ role:'assistant', text:'Q'.repeat(1500) });
    expect(conversation[9].result.text.length).toBe(2200);
  });

  it('valide les textes et pages avant la préparation des pièces', () => {
    for (const task of ['dictate','search','chat'] as const) {
      expect(request(task, { question:'   ' })).toBeNull();
      expect(request(task, { question:'x'.repeat(4001) })).toBeNull();
    }
    for (const page of ['0','-1','1.5','10000','2e1','']) expect(request('plan', { page, choice:'P' })).toBeNull();
    expect(request('plan', { page:'9999', choice:'P' })?.page).toBe(9999);
    expect(request('search', { choice:'D' })?.page).toBe(1);
    expect(todayLocal(new Date(2026, 0, 2, 0, 1))).toBe('2026-01-02');
  });

  it('préremplit seulement les lots du chantier et les entreprises non ambiguës', () => {
    const draft: Draft = { title:'Fuite', description:'Pied de colonne', lotId:'L', company:'Plomberie', priority:'high' };
    const companies = [{ id:'C', name:'Plomberie' }, { id:'C2', name:'Plomberie' }];
    const lots = [{ id:'L', chantier_id:'site' }];
    expect(draftAssignment(draft, 'site', companies, lots, ['C'])).toEqual({ companies:['Plomberie'], lotId:'L' });
    expect(draftAssignment(draft, 'other', companies, lots)).toEqual({ companies:[], lotId:'' });
    expect(draftAssignment(draft, 'other', companies, lots, ['C3'])).toEqual({ companies:[], lotId:'' });
  });
});
