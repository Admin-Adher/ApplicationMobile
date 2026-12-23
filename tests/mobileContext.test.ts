import { describe, expect, it } from 'vitest';
import type { Reserve } from '../constants/types';
import type { Input } from '../lib/copilot/contracts';
import { excerpts, firstLine, linkContext, nearby, restoreChoice, siteStats, tones } from '../lib/copilot/mobileContext';
import { newForm, requestFor } from '../lib/copilot/mobileModel';

const probe = {
  title: 'Joint de fenêtre cassé', description: 'Détail du joint', building: 'B', level: '2', zone: 'Séjour',
  lotId: 'windows', planId: 'map', planX: 29, planY: 50,
};
const reserve = (id: string, extra: Partial<Reserve> = {}): Reserve => ({
  ...probe, id, chantierId: 'site', status: 'open', priority: 'medium', createdAt: '2026-01-02',
  comments: [], history: [], deadline: '2026-12-01', ...extra,
});
const focus = { kind: 'reserve' as const, id: 'r1' };
const query = (task: Input['task']): Input => ({ task, projectId: 'site', lang: 'fr' });

describe('Contextual mobile actions', () => {
  it('only warns about visible open issues in the same part of this site', () => {
    const rows = [
      reserve('other', { chantierId: 'elsewhere' }), reserve('observation', { kind: 'observation' }),
      reserve('wrong-level', { level: '4' }), reserve('wrong-trade', { lotId: 'painting' }),
      reserve('closed', { status: 'closed' }), reserve('archived', { archivedAt: '2026-10-12' }),
      reserve('deleted', { deletedAt: '2026-10-24' }), reserve('far', { planY: 8 }), reserve('wrong-drawing', { planId: 'map-two' }),
      reserve('near', { planX: 31 }),
    ];
    const matches = nearby('site', rows, probe);
    expect(matches.map(m => m.row.id)).toEqual(['near']);
    expect(matches[0].score).toBeGreaterThan(50);
    expect(nearby('site', rows, { ...probe, title: '', description: '' })).toEqual([]);
  });
  it('keeps overdue and verification separate in the overview', () => {
    const rows = [
      reserve('late'), reserve('check', { status: 'verification' }), reserve('fixed', { status: 'closed' }),
      reserve('other', { chantierId: 'elsewhere' }), reserve('note', { kind: 'observation' }), reserve('old', { archivedAt: 'now' }),
    ];
    expect(siteStats(rows, 'site', () => true)).toEqual({ active: 2, closed: 1, overdue: 1, verification: 1 });
  });
  it.each(tones)('keeps the original contractor and issue for a %s reminder', tone => {
    const action = requestFor('reminder', { ...newForm(), choice: 'co' }, 'site', 'fr');
    expect(linkContext(action, focus, tone)).toEqual({ ...action, companyId: 'co', reserveId: 'r1', tone });
  });
  it('does not send unrelated context or tone with other questions', () => {
    expect(linkContext(query('chat'), focus, 'brief')).toEqual({ ...query('chat'), focus });
    const task = { kind: 'task' as const, id: 't1' };
    expect(linkContext(query('delays'), task)).toEqual({ ...query('delays'), focus: task });
    for (const action of ['delays', 'summary', 'search', 'dictate', 'photo', 'visit', 'verify', 'plan', 'duplicates'] as const) {
      expect(linkContext(query(action), focus, 'firm')).toEqual(query(action));
    }
  });
  it('fixes the selected record, without using it as an unrelated field', () => {
    for (const action of ['verify', 'visit', 'search', 'plan', 'reminder'] as const) expect(restoreChoice(action, 'one')).toBe('one');
    for (const action of ['summary', 'duplicates', 'chat', 'delays', 'photo', 'dictate'] as const) expect(restoreChoice(action, 'one')).toBe('');
    expect(restoreChoice('search')).toBe('');
  });
  it('retains the document text and marks only words from the query', () => {
    const source = { kind: 'document' as const, id: 'cctp', label: 'CCTP', page: 12, detail: 'Fenêtre – 203. Séjour.' };
    const spans = excerpts(source, 'fenetre 203');
    expect(spans.map(s => s.part).join('')).toEqual(source.detail);
    expect(spans.filter(s => s.mark).map(s => s.part)).toEqual(['Fenêtre', '203']);
  });
  it.each(['Objet', 'Subject', 'Asunto'])('separates the %s line while preserving the original message', prefix => {
    expect(firstLine(prefix + ' : Joint\r\n\r\nBonjour\nÉchéance')).toEqual({ subject: 'Joint', body: 'Bonjour\nÉchéance' });
    expect(firstLine('Bonjour\nÉchéance')).toEqual({ subject: '', body: 'Bonjour\nÉchéance' });
  });
});
