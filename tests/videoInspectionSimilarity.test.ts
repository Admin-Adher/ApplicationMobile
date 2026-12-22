import { describe, expect, it } from 'vitest';
import { matchInspection } from '../vercel-app/lib/inspection-matching';
import type { InspectionContext, InspectionLanguage } from '../vercel-app/lib/inspection-types';

type Candidate = InspectionContext['existing'][number] & { zone?: string };
const context: InspectionContext = {
  plan: { id: 'p', name: 'Plan', building: 'A', level: '1', revision: '1', fileType: 'pdf' },
  companies: [], rules: [], lots: [], existing: [], mep: [],
};
const draft = { id: 'draft', x: 10, y: 20, lotId: 'elec', zone: 'Chambre 12',
  title: 'Câbles non fixés', description: 'À côté d’une prise cassée.' };
function reserve(id: string, changes: Partial<Candidate> = {}): Candidate {
  return { id, title: draft.title, lotId: draft.lotId, x: draft.x, y: draft.y, ...changes };
}
function compare(existing: Candidate[], changes: Partial<typeof draft> = {}, lang: InspectionLanguage = 'fr') {
  return matchInspection({ ...draft, ...changes }, { ...context, existing }, lang).duplicateIds;
}

describe('possible duplicates in plan reserves and draft findings', () => {
  it.each([
    ['Boîtes de jonction ouvertes', 'Cajas de derivación abiertas', 'Open junction boxes'],
    ['Boîtes électriques à fermer', 'Cajas sin cerrar', 'Junction boxes not closed'],
    ['Gaine non raccordée', 'Conducto sin conexión', 'Disconnected duct'],
    ['CÂBLES non fixés !', 'Cable suelto', 'Loose wiring'],
    ['Prise manquante', 'Falta enchufe', 'Missing socket'],
    ['Fissure au plafond', 'Grieta en techo', 'Ceiling crack'],
    ['Gaine CTA-034 à raccorder', 'Conducto CTA34 sin conectar', 'Duct CTA 34 not connected'],
  ])('recognizes %s in each language and in either order', (fr, es, en) => {
    for (const [title, lang] of [[fr, 'fr'], [es, 'es'], [en, 'en']] as const) {
      const peers = [fr, es, en].filter(t => t !== title).map((t, i) => reserve(String(i), { title: t }));
      expect(compare(peers, { title }, lang).sort()).toEqual(['0', '1']);
    }
  });

  it.each([
    ['Boîte de dérivation ouverte', 'Boîte de dérivation cassée'],
    ['Absence de câblage machine', 'Absence de câblage BMS'],
    ['Câble non fixé', 'Câble dénudé'],
    ['Prise cassée au mur', 'Interrupteur cassé au mur'],
    ['Câble à vérifier', 'Câble à reprendre'],
    ['Contrôle à vérifier', 'Contrôle à vérifier'],
    ['Câbles non fixés', 'Prise cassée'],
    ['Câbles non fixés', 'Loose cable room 13'],
    ['Porte gauche cassée', 'Broken right door'],
    ['Fissure mur nord', 'Fissure mur sud'],
    ['Prise manquante en cuisine', 'Missing socket in corridor'],
    ['Porte 1 à régler', 'Porte 2 à régler'],
    ['Gaine CTA-34 non raccordée', 'Gaine CTA-345 non raccordée'],
    ['Prise A12 manquante', 'Prise B-12 manquante'],
    ['Prise zone A manquante', 'Prise zone B manquante'],
    ['Câble non fixé au plafond', 'Cable suelto en pared'],
    ['', 'Prise cassée'],
  ])('keeps distinct observations separate: %s vs %s', (title, other) => {
    expect(compare([reserve('other', { title: other })], { title })).toEqual([]);
  });

  it('excludes self, conflicting trades and conflicting draft zones without interpreting plan numbers as tags', () => {
    const peers = [
      reserve(draft.id), reserve('other-trade', { lotId: 'water' }), reserve('other-zone', { zone: 'Room 13' }),
      reserve('same-zone', { zone: ' habitación 012 ' }), reserve('plan', { number: 847 }),
    ];
    const original = structuredClone(peers);
    expect(compare(peers)).toEqual(['same-zone', 'plan']);
    expect(peers).toEqual(original);
  });

  it('uses the 2.5 point radius on the plan and rejects invalid positions on either side', () => {
    const edge = reserve('edge', { x: 11.5, y: 22 });
    expect(compare([edge, reserve('outside', { x: 11.501, y: 22 })])).toEqual(['edge']);
    for (const x of [NaN, Infinity, -0.01, 100.01]) {
      const valid = x > 0 ? 100 : 0;
      expect(compare([reserve('bad', { x })], { x: valid })).toEqual([]);
      expect(compare([reserve('ok', { x: valid })], { x })).toEqual([]);
    }
  });

  it('prioritizes stronger titles, known trades and nearer points before limiting to five unique IDs', () => {
    const peers = [
      reserve('weak', { title: 'Loose cable in corridor' }), reserve('unknown', { lotId: undefined }),
      ...[5, 4, 3, 2, 1, 1].map(n => reserve(String(n), { x: draft.x + n / 2 })),
    ];
    expect(compare(peers)).toEqual(['1', '2', '3', '4', '5']);
    expect(compare(peers.slice(0, 3))).toEqual(['5', 'unknown', 'weak']);
  });
});
