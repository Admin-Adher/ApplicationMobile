import { describe, expect, it } from 'vitest';
import type { SitePlan } from '../constants/types';
import { mayReadFromPicker, pickerReaderKey } from '../lib/copilot/planSelection';

const sheet = { id: 'a', chantierId: 'site', uri: 'btmedia://a', fileType: 'pdf', revisionNumber: 1 } as SitePlan;
describe('direct PDF reading from the project picker', () => {
  it('only offers active project PDFs with usable references', () => {
    expect(mayReadFromPicker(sheet, 'site')).toBe(true);
    expect(mayReadFromPicker(sheet, 'other')).toBe(false);
    for (const patch of [
      { fileType: 'image' }, { deletedAt: '2021' }, { fileDeletedAt: '2021' },
      { replacedByPlanId: 'b' }, { isLatestRevision: false }, { uri: '' }, { uri: 'file:///local' },
    ]) expect(mayReadFromPicker({ ...sheet, ...patch } as SitePlan, 'site')).toBe(false);
  });
  it('closes on a replacement and preserves selection after an identical sync', () => {
    expect(pickerReaderKey(sheet)).toBe(pickerReaderKey({ ...sheet }));
    for (const patch of [{ chantierId: 'other' }, { id: 'b' }, { uri: 'btmedia://b' }, { revisionNumber: 2 }]) {
      expect(pickerReaderKey(sheet)).not.toBe(pickerReaderKey({ ...sheet, ...patch }));
    }
  });
});
