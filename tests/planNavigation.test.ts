import { describe, expect, it } from 'vitest';
import { comparePlans, countOpenByPlan, matchesPlan, planPosition, plansInScope, scopeForPlan } from '../components/plans/planControls';
import { PLAN_INLINE_TITLE_WIDTH, planToolbarLayout } from '../components/plans/toolbarLayout';

const structure = [
  { id: 'B', name: 'Bloc 2', levels: [{ id: 'B0', name: 'RDC' }] },
  { id: 'A', name: 'Bloc 1', levels: [{ id: 'A0', name: 'RDC' }, { id: 'A1', name: 'R+1' }] },
];
const plans = [
  { id: 'b', name: 'Plan 1', building: 'Bloc 2', level: 'RDC' },
  { id: 'up', name: 'Coupe', buildingId: 'A', levelId: 'A1' },
  { id: 'slab', name: 'Plan de dalle', building: 'Bloc 1', level: 'RDC' },
  ...Array.from({ length: 10 }, (_, index) => ({
    id: String(110 - index), name: String(110 - index), buildingId: 'A', levelId: 'A0',
  })),
].sort(comparePlans);

describe('Scoped plan navigation', () => {
  it('uses the same sorted list for the chooser, counter and arrows including legacy files', () => {
    const scoped = plansInScope(plans, structure, 'A', 'A0');
    expect(scoped).toHaveLength(11);
    const nav = planPosition(scoped, '110');
    expect(nav.position).toBe(10);
    expect(nav.count).toBe(11);
    expect(nav.previous.id).toBe('109');
    expect(nav.next.id).toBe('slab');
    expect(nav.current.id).toBe('110');
    expect(planPosition(scoped, '101').previous).toBeUndefined();
    expect(planPosition(scoped, 'slab').next).toBeUndefined();
    expect(planPosition(scoped, 'b').current.id).toBe('101');
    expect(plansInScope(plans, structure, 'A', 'all')).toHaveLength(12);
    expect(scoped.some(p => matchesPlan(p, 'Bloc 2'))).toBe(false);
    expect(plans.filter(p => matchesPlan(p, 'Bloc 2'))).toHaveLength(1);
    expect(scopeForPlan(nav.next, structure)).toEqual({ building: 'A', level: 'A0' });
    expect(['10','2','1'].map(id => ({ id, name: id })).sort(comparePlans).map(p => p.id)).toEqual(['1','2','10']);
  });
  it('supports empty scopes, orphans and projects without a hierarchy', () => {
    expect(planPosition([], null)).toMatchObject({ count: 0, position: 0, current: undefined });
    expect(plansInScope(plans, structure, 'B', 'unknown')).toEqual([]);
    const plain = { id: 'q', name: 'Feuille', building: 'Quai', level: 'RDC' };
    const orphan = { id: 'r', name: 'Quai' };
    expect(plansInScope([orphan, plain], [], 'Quai', 'RDC')).toEqual([plain]);
    expect(plansInScope([orphan, plain], structure, '__none__', 'all')).toEqual([orphan]);
  });
  it('counts only open and non-archived issues from the authorized set', () => {
    const row = { planId: '101', status: 'open' };
    const map = countOpenByPlan([row, { ...row, status: 'verification' }, { ...row, status: 'closed' }, { ...row, kind: 'observation' },
      { ...row, deletedAt: '2026-01-01' }, { ...row, archivedAt: '2026-01-01' }, { ...row, planId: null }]);
    expect([...map]).toEqual([['101', 2]]);
  });
  it('keeps the counter, arrows, filter, chat and actions inside phone and tablet columns', () => {
    for (const width of [300, 320, 360, 390, 412, 480, 520, 556, 568, 640, 696, 700, 768, 1024, 1250]) {
      for (const height of [260, 568, 726]) for (const scale of [1, 1.15, 1.3, 1.4, 1.5, 2, 2.5]) {
        const { tablet, rail, inline, landscape, pinControlsInline, showLabels, showProgressLabel, progressInMenu } =
          planToolbarLayout(width, height, scale, 340, 260);
        const column = width - (tablet ? 340 : 0) - (rail ? 260 : 0);
        const head = inline ? PLAN_INLINE_TITLE_WIDTH : column - (landscape ? 12 : 24);
        const center = head - 96 - (inline ? 0 : 52) - (landscape ? 52 : 0) - (pinControlsInline ? 160 : 0);
        expect(center).toBeGreaterThanOrEqual(88);
        const labelled = (showLabels ? 2 : 0) + Number(showProgressLabel);
        const icons = Number(inline) + 1 + (showLabels ? 0 : 2) + Number(!progressInMenu && !showProgressLabel);
        const remaining = column - (inline ? PLAN_INLINE_TITLE_WIDTH + 18 : 24) - icons * 48 - (labelled + icons - 1) * 4;
        expect(remaining).toBeGreaterThanOrEqual(labelled * Math.max(120, 32 + Math.ceil(82 * scale)));
      }
    }
  });
});
