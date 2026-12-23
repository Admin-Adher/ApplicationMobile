import { describe, expect, it } from 'vitest';
import { normalizePlanPercent, planPercent, planPoint, reservePlacementForEdit } from '../lib/planCoordinates';
import { confirmedPoint } from '../components/plans/planControls';
import { parseNativePdfPlanBridgeMessage } from '../components/pdfPlanViewerNativeBridge';
import { toReserve } from '../lib/mappers';
import { mergeWithCache } from '../lib/offlineCacheMerge';
import { pendingIdsForTable } from '../lib/offlineQueuePendingIds';
import { syncPendingPlanNumbers } from '../lib/reservePlanSync';
import { reserveEditPatch, type ReserveDraft } from '../vercel-app/lib/reserve-edit-draft';

describe('Plan coordinates in percentages', () => {
  it('keeps the top-left corner in percent on every round trip', () => {
    for (const n of [0, 0.001, 0.125, 0.999, 1, 21, 64.182, 99.999, 100]) {
      expect(normalizePlanPercent(n)).toEqual(n);
      expect(normalizePlanPercent(String(n))).toEqual(n);
    }
    for (const n of ['', ' ', null, undefined, false, NaN, Infinity, 'NaN']) {
      expect(normalizePlanPercent(n)).toBeNull();
    }
  });

  it('rounds gestures once and validates explicit placements before clamping', () => {
    expect(planPoint(24.1259, 47.2404)).toEqual({ x: 24.126, y: 47.24 });
    expect(planPercent(-1)).toBe(0);
    expect(planPercent(100.1)).toBe(100);
    expect(planPoint(-0.0001, 15)).toBeNull();
    expect(planPoint(1, NaN)).toBeNull();
  });

  it('preserves taps and moves through WebView, confirmation and route parameters', () => {
    for (const type of ['tap', 'pinMove']) {
      const msg = parseNativePdfPlanBridgeMessage(JSON.stringify({
        type, reserveId: 'reserve-1', planX: 24.12371, planY: 47.00415,
      }));
      if (!msg || (msg.type !== 'tap' && msg.type !== 'pinMove')) throw new Error('Rejected bridge message');
      const point = confirmedPoint({ planId: 'p', x: msg.planX, y: msg.planY },
        'p', msg.type === 'tap', { canCreate: true, canEdit: true }, true);
      expect(point).toEqual({ planId: 'p', x: 24.124, y: 47.004 });
      expect(normalizePlanPercent(String(point?.x))).toBe(24.124);
      expect(normalizePlanPercent(String(point?.y))).toBe(47.004);
    }
  });

  it('retains a pending decimal placement while accepting its server number', () => {
    const saved = toReserve({ id: 'r', plan_id: 'p', plan_x: 24, plan_y: 47, plan_number: 8 });
    const moved = { ...saved, planX: 24.999, planY: 47.001 };
    const placement = reservePlacementForEdit(moved, saved, 'placement');
    const queue = JSON.parse(JSON.stringify([
      { table: 'reserves', op: 'update', filter: { column: 'id', value: 'r' }, data: placement.patch },
    ]));
    expect(queue[0].data).toEqual({ plan_id: 'p', plan_x: 24.999, plan_y: 47.001 });
    const pending = pendingIdsForTable(queue, 'reserves');
    const cached = toReserve({ id: 'r', ...queue[0].data });
    const merged = syncPendingPlanNumbers(mergeWithCache([saved], [cached], pending), [saved], pending);
    expect(merged[0]).toMatchObject({ planX: 24.999, planY: 47.001, planNumber: 8 });
  });

  it('keeps the latest placement on unrelated edits and clears only on explicit removal', () => {
    const latest = { planId: 'p', planX: 0.253, planY: 0.751 };
    const stale = { planId: 'stale', planX: 0, planY: 1 };
    expect(reservePlacementForEdit(stale, latest)).toEqual({ local: latest, patch: {} });
    expect(reservePlacementForEdit(latest, null).patch).toEqual({});
    expect(reservePlacementForEdit({}, latest, 'placement').patch)
      .toEqual({ plan_id: null, plan_x: null, plan_y: null });
    const base: ReserveDraft = {
      ...latest, kind: 'reserve', title: 'Before', description: '', chantierId: 'c', building: '',
      buildingId: '', level: '', levelId: '', zone: '', priority: 'medium', status: 'open',
      deadline: '', lotId: '', visiteId: '', companies: [], photos: [],
    };
    expect(reserveEditPatch(base, { ...base, title: 'After' }, { title: 'After', plan_x: 0, plan_y: 1 }))
      .toEqual({ title: 'After' });
  });
});
