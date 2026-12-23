import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { tasks, type Draft } from '../lib/copilot/contracts';
import type { ReserveDraft, WebPhotoDraft } from '../vercel-app/lib/reserve-edit-draft';
import { addConfirmedMarker, applySuggestion, currentFields } from '../vercel-app/app/web/page-assistance';
import { suggestedSelection } from '../vercel-app/app/web/copilot/model';

const original: ReserveDraft = {
  title:'Peinture écaillée', description:'Saisie manuelle', chantierId:'S', status:'waiting', priority:'medium',
  building:'Bâtiment A', buildingId:'A', level:'R+1', levelId:'1', zone:'Salon', kind:'reserve',
  deadline:'2026-03-20', visiteId:'V1', lotId:'L0', companies:['Plâtre', 'Peinture'],
  planId:'P1', planX:28, planY:77, photos:[{ id:'ph', existing:true, uri:'btmedia://1', original:{ takenBy:'Jean' },
    annotations:[{ id:'before', tool:'dot', label:'1', x:30, y:12, color:'blue' }] }],
};
const proposal: Draft = {
  title:'Fuite', description:'Raccord à reprendre', zone:'Salle 2', priority:'high', lotId:'L1',
  building:'Batiment B', level:'R-1', company:'Plomberie', deadline:'2026-06-11',
};
const scope = {
  projectId:'S', assigned:['C1'], companies:[{ id:'C1', name:'Plomberie' }, { id:'C2', name:'Plomberie' }],
  lots:[{ id:'L1', chantier_id:'S' }, { id:'L2', chantier_id:'X' }],
  buildings:[{ id:'A', name:'Bâtiment A', levels:[{ id:'1', name:'R+1' }] },
    { id:'B', name:'Bâtiment B', levels:[{ id:'2', name:'R+1' }, { id:'-2', name:'R-1' }] }],
};
const all = Object.keys(proposal) as (keyof Draft)[];

describe('Intégration des propositions dans le constat en cours', () => {
  it('protège la saisie manuelle et les affectations multiples par défaut', () => {
    const current = currentFields(original);
    expect(current.company).toBe('Plâtre, Peinture');
    const selected = suggestedSelection(proposal,current);
    expect(selected).toEqual([]);
    expect(applySuggestion(original,proposal,selected,scope).next).toEqual(original);
  });
  it('applique uniquement les champs explicitement acceptés', () => {
    const { next, skipped } = applySuggestion(original,proposal,['title','zone'],scope);
    expect(next).toEqual({ ...original, title:'Fuite', zone:'Salle 2' });
    expect(skipped).toEqual([]);
    expect(original.title).toBe('Peinture écaillée');
  });
  it('conserve le plan épinglé, le statut, la visite et les photos', () => {
    const { next, skipped } = applySuggestion(original,proposal,all,scope);
    expect(skipped).toEqual(['building','level']);
    expect(next).toMatchObject({ buildingId:'A', levelId:'1', planId:'P1', planX:28, planY:77,
      status:'waiting', visiteId:'V1', photos:original.photos, lotId:'L1', companies:['Plomberie'] });
  });
  it('réconcilie les identifiants sans confondre R+1 et R-1', () => {
    const { next, skipped } = applySuggestion({ ...original, planId:'' },proposal,all,scope);
    expect(next).toMatchObject({ buildingId:'B', building:'Bâtiment B', levelId:'-2', level:'R-1' });
    expect(skipped).toEqual([]);
  });
  it('ne déplace pas un étage existant en changeant uniquement le bâtiment', () => {
    expect(applySuggestion({ ...original, planId:'' },proposal,['building'],scope).skipped).toEqual(['building']);
  });
  it('refuse les niveaux non autorisés par la visite', () => {
    const { next, skipped } = applySuggestion({ ...original, planId:'' },proposal,all,{ ...scope,
      restricted:true, buildings:[scope.buildings[0]] });
    expect(skipped).toEqual(['building','level']);
    expect(next.levelId).toBe('1');
  });
  it('ne fait rien après un changement de chantier', () => {
    expect(applySuggestion(original,proposal,all,{ ...scope, projectId:'X' }).next).toBe(original);
  });
  it('refuse les affectations ambiguës ou interchantier et les dates impossibles', () => {
    const { next, skipped } = applySuggestion(original,{ ...proposal, lotId:'L2', deadline:'2026-02-31' },
      ['company','lotId','deadline'],{ ...scope, assigned:['C1','C2'] });
    expect(skipped.sort()).toEqual(['company','deadline','lotId']);
    expect(next).toEqual(original);
  });
  it('réutilise une photo jointe, sans duplication ni suppression de fichiers', () => {
    const photo: WebPhotoDraft = { id:'ph2', uri:'blob:example', file:{} as File };
    const first = applySuggestion(original,proposal,[],scope,photo).next;
    const second = applySuggestion(first,proposal,[],scope,{...photo,uri:'blob:other'}).next;
    expect(second.photos).toEqual([...original.photos,photo]);
    const full = { ...original, photos:Array(6).fill(original.photos[0]) };
    expect(applySuggestion(full,proposal,[],scope,photo)).toEqual({ next:full, skipped:['photo'] });
  });
  it('ajoute le repère confirmé sur la seule photo analysée sans altérer ses métadonnées', () => {
    const withPoint = addConfirmedMarker(original,{x:8,y:81},'btmedia://1','marker');
    expect(withPoint.photos[0].original).toEqual({ takenBy:'Jean' });
    expect(withPoint.photos[0].annotations).toMatchObject([{ id:'before' },{ id:'marker', x:8, y:81, coordSpace:'image', tool:'dot' }]);
    expect(original.photos[0].annotations).toHaveLength(1);
    expect(addConfirmedMarker(original,{x:8,y:181},'btmedia://1','marker')).toBe(original);
    expect(addConfirmedMarker(original,{x:8,y:81},'btmedia://2','marker')).toBe(original);
  });
});

describe('Actions rattachées aux pages existantes', () => {
  const page = readFileSync('vercel-app/app/web/page.tsx','utf8');
  it('supprime le raccourci de navigation et le lanceur central', () => {
    expect(page).not.toMatch(/CopilotLauncher|launchCopilot|id: ['"]copilot['"]/);
    for (const task of tasks) expect(page).toContain('task="' + task + '"');
  });
  it('réutilise le plan et sa page ainsi que la visite, le document et la réserve ouverts', () => {
    for (const context of ['choice: planContext.id, page: pageNumber','choice: selectedVisit.id',
      'choice: document.id','reserveId: reserve.id','choice: detailReserve.id']) expect(page).toContain(context);
    expect(page).toContain('excludeId={editingId}');
    expect(page).toContain('if (reserveModalMode) setPreviewMatchId(source.id)');
  });
});
