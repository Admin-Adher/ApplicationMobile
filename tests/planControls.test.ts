import { describe, expect, it } from 'vitest';
import {
  clearedFilters, confirmedPoint, countFilters, matchesPlan, planTabName, switchScope,
} from '../components/plans/planControls';

describe('Plans filter drafts', () => {
  it('counts several selected DXF layers as a single criterion and resets all fields', () => {
    const current = { ...clearedFilters(), status: 'open', company: 'Nord', layers: ['A', 'B'] };
    expect(countFilters(current, true, true)).toBe(3);
    const draft = clearedFilters();
    expect(countFilters(draft, true, true)).toBe(0);
    expect(draft.layers).toEqual([]);
    expect(current.layers).toEqual(['A', 'B']);
    expect(current.status).toBe('open');
  });

  it('retains the current file while editing and drops file-specific filters when changing buildings', () => {
    const active = { ...clearedFilters(), building: 'B1', planLevel: 'RDC', reserveLevel: 'N1', layers: ['A'], status: 'open' };
    expect(switchScope(active, 'B1', 'RDC')).toBe(active);
    const draft = switchScope(active, 'B2', 'all');
    expect(draft).toEqual({ ...clearedFilters(), building: 'B2', status: 'open' });
    expect(countFilters(draft, true, true)).toBe(2);
    expect(countFilters(draft, false, true)).toBe(1);
    expect(active.layers).toEqual(['A']);
  });
});

describe('Choosing the plan and pin', () => {
  it('keeps reference numbers visible and searches across names, buildings and levels', () => {
    const plan = { name: '17.A02.03 villa.PDF', building: 'Bâtiment Nord', level: 'Rez-de-chaussée' };
    expect(planTabName(plan.name)).toBe('17.A02.03 villa');
    expect(matchesPlan(plan, '  BATIMENT chaussEE   17.a02 ')).toBe(true);
    expect(matchesPlan(plan, 'villa sud')).toBe(false);
    expect(matchesPlan(plan, '')).toBe(true);
  });

  it('validates only the point on the visible plan and accepts the map edges', () => {
    const user = { canCreate: true, canEdit: false };
    const point = { planId: 'A', x: 0, y: 99.8 };
    expect(confirmedPoint(point, 'A', true, user, false)).toEqual({ planId: 'A', x: 0, y: 100 });
    expect(confirmedPoint(point, 'B', true, user, false)).toBeNull();
    expect(confirmedPoint(null, 'A', true, user, false)).toBeNull();
    for (const x of [NaN, Infinity, -1, 101]) {
      expect(confirmedPoint({ ...point, x }, 'A', true, user, true)).toBeNull();
    }
  });

  it('checks create and move permissions independently at confirmation time', () => {
    const point = { planId: 'A', x: 1, y: 2 };
    const editor = { canCreate: false, canEdit: true };
    expect(confirmedPoint(point, 'A', true, editor, true)).toBeNull();
    expect(confirmedPoint(point, 'A', false, editor, true)).toEqual(point);
    expect(confirmedPoint(point, 'A', false, editor, false)).toBeNull();
    expect(confirmedPoint(point, 'A', false, { canCreate: true, canEdit: false }, true)).toBeNull();
  });
});
