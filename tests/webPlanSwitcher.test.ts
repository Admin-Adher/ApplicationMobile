import { describe, expect, it } from 'vitest';
import { findSwitchPlans, planSequence, type SwitchPlan } from '../vercel-app/app/web/plan-reserve-workspace/plan-switcher-model';

function fixture(name: string, fields: Partial<SwitchPlan> = {}): SwitchPlan {
  return {
    id: 'id-' + name, name, building: 'GuestBlock 1', level: 'RDC', revision: '', project: 'p',
    buildingId: 'b1', levelId: 'l1', count: 0, type: 'pdf', source: '', ...fields,
  };
}

describe('Web plan navigation', () => {
  const sheets = [
    fixture('PLANTA DE LOSA', { buildingId: '', levelId: '', count: 6 }),
    fixture('110', { count: 8 }),
    fixture('niveau 2', { level: 'R+1', levelId: 'l2' }),
    fixture('water plan', { building: 'Wáter', buildingId: 'wb' }),
    fixture('other site', { project: 'other' }),
    ...Array.from({ length: 9 }, (_, i) => fixture(String(109 - i))),
  ];
  it('uses the entire level in natural order without modifying the source', () => {
    const sequence = planSequence(sheets, 'id-110', 'fr')!;
    expect(sequence.level).toHaveLength(11);
    expect(sequence.index).toBe(9);
    expect(sequence.previous.name).toBe('109');
    expect(sequence.next.name).toBe('PLANTA DE LOSA');
    expect(sequence.selected.count).toBe(8);
    expect(sequence.project).toHaveLength(13);
    expect(sheets[0].name).toBe('PLANTA DE LOSA');
    expect(planSequence(sheets, 'id-PLANTA DE LOSA', 'fr')?.next).toBeUndefined();
    expect(planSequence(sheets, 'id-101', 'fr')?.previous).toBeUndefined();
    expect(planSequence(sheets, 'deleted', 'fr')).toBeNull();
  });
  it('scopes the search, keeps ID boundaries and supports legacy labels', () => {
    const sequence = planSequence([...sheets, fixture('identical', { buildingId: 'b9' }),
      fixture('other level', { levelId: 'l7' })], 'id-110', 'es')!;
    expect(sequence.level).toHaveLength(11);
    expect(findSwitchPlans(sequence.level, 'Water')).toHaveLength(0);
    expect(findSwitchPlans(sequence.project, 'WATER   rdc').map(p => p.name)).toEqual(['water plan']);
    expect(findSwitchPlans(sequence.project, 'other site')).toHaveLength(0);
    expect(findSwitchPlans(sequence.level, 'rdc 109 guestblock').map(p => p.name)).toEqual(['109']);
  });
  it('does not navigate to another level from a single-sheet level', () => {
    const single = planSequence(sheets, 'id-niveau 2', 'en')!;
    expect(single.level).toHaveLength(1);
    expect(single.next).toBeUndefined();
    expect(single.previous).toBeUndefined();
  });
});
