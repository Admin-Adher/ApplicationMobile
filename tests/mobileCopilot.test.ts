import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Catalog, Draft, Task } from '../lib/copilot/contracts';
import { tasks } from '../lib/copilot/contracts';
import {
  available, choices, escapePdf, evidence, forgetProposal, matchDraft, missing, newForm, offerProposal, readProposal, requestFor,
} from '../lib/copilot/mobileModel';
import { mobileCopy } from '../components/copilot/mobileCopy';
import type { Chantier, Company, Lot, ReservePhoto } from '../constants/types';

const item = { id: 'one', label: 'One' };
const catalog: Catalog = {
  project: 'Site', enabled: true, canCreate: true, canExport: true, companies: [item],
  reserves: [item], plans: [item], documents: [item], visits: [item],
};
const draft: Draft = {
  title: 'Finition de porte', description: 'Joint', priority: 'medium', lotId: 'lot',
  deadline: '2026-12-30', company: 'Est', building: 'A', level: '1',
};

afterEach(() => {
  vi.useRealTimers();
  forgetProposal('once');
});

describe('Mobile copilot proposal handoff', () => {
  it('only serves the right route, user, organisation and project for one minute', () => {
    vi.useFakeTimers();
    const proposal = { draft, photoUri: 'file:///local.jpg' };
    const scope = 'user/org/site';
    offerProposal('once', scope, proposal);
    expect(readProposal('other', scope)).toBeUndefined();
    for (const other of ['other/org/site', 'user/other/site', 'user/org/other']) {
      expect(readProposal('once', other)).toBeUndefined();
    }
    expect(readProposal('once', scope)).toEqual(proposal);
    forgetProposal('once');
    expect(readProposal('once', scope)).toBeUndefined();
    offerProposal('once', scope, proposal);
    vi.advanceTimersByTime(60_000);
    expect(readProposal('once', scope)).toBeUndefined();
  });

  it('checks suggested lots, date, location and company against the site', () => {
    const site = { id: 'site', buildings: [{ name: 'A', levels: [{ name: '1' }] }], companyIds: ['co', 'other'] } as Chantier;
    const companies = [{ id: 'co', name: 'Est' }] as Company[];
    const lots = [{ id: 'lot', chantierId: 'site' }] as Lot[];
    expect(matchDraft(draft, site, companies, lots)).toMatchObject({
      building: 'A', level: '1', lotId: 'lot', company: 'Est', deadline: '30/12/2026',
    });
    expect(matchDraft({ ...draft, building: undefined }, site, companies, lots).level).toBe('1');
    const checked = matchDraft({ ...draft, level: '2', deadline: '2026-02-31' }, site,
      [...companies, { id: 'other', name: 'Est' } as Company], [{ ...lots[0], chantierId: 'other' }]);
    expect(checked.level).toBeUndefined();
    expect(checked.company).toBeUndefined();
    expect(checked.deadline).toBeUndefined();
    expect(checked.lotId).toBeUndefined();
  });

  it('selects separate photos and never submits the same view as before and after', () => {
    const photos = [{ kind: 'resolution', uri: 'old' }, { kind: 'defect', uri: 'a' }, { kind: 'resolution', uri: 'b' }] as ReservePhoto[];
    expect(evidence(photos)).toEqual({ before: 'a', after: 'b' });
    expect(evidence([], 'legacy').before).toBe('legacy');
    const form = { ...newForm(), before: 'a', after: 'a', choice: 'one' };
    expect(missing('verify', form, catalog)).toBe('after');
    expect(missing('verify', { ...form, ...evidence(photos) }, catalog)).toBeUndefined();
  });

  it('escapes generated text when exporting to a local PDF', () => {
    const html = escapePdf('A & B <img src="url">');
    expect(html).toBe('A &amp; B &lt;img src=&quot;url&quot;&gt;');
  });
});

describe('Mobile copilot tools', () => {
  it('shows only supported tasks after a quota limit or without creation permission', () => {
    expect(tasks.filter(task => available(task, true, false)))
      .toEqual(['summary', 'visit', 'duplicates', 'delays', 'reminder', 'search']);
    expect(tasks.filter(task => !available(task, false, true)))
      .toEqual(['dictate', 'photo', 'verify', 'reminder']);
    for (const task of ['dictate', 'photo', 'verify', 'reminder'] as const) {
      expect(missing(task, newForm(), { ...catalog, canCreate: false })).toBe('permission');
    }
  });

  it.each([...tasks])('provides localised controls and builds a scoped request for %s', (task: Task) => {
    for (const lang of ['fr','en','es'] as const) {
      expect(mobileCopy(lang).titles[task]).toBeTruthy();
      expect(mobileCopy(lang).hints[task]).toBeTruthy();
      const f = { ...newForm(), choice: 'one', note: ' note ', before: 'file://local', after: 'file://after' };
      expect(missing(task, f, catalog)).toBeUndefined();
      const body = requestFor(task, f, 'site', lang, new Date(2026, 11, 23, 0, 5));
      expect(body).toMatchObject({ task, projectId: 'site', lang, today: '2026-12-23' });
      expect(body.question).toBe(task === 'duplicates' ? undefined : 'note');
      expect(JSON.stringify(body)).not.toContain('file://');
      const ids = [body.planId, body.documentId, body.companyId, body.reserveId, body.visitId].filter(Boolean);
      expect(ids).toEqual(choices(task, catalog) ? ['one'] : []);
    }
  });

  it('rejects inaccessible choices, blank questions and invalid page numbers', () => {
    for (const task of ['dictate', 'chat', 'search'] as const) {
      expect(missing(task, newForm(), catalog)).toBe('note');
    }
    for (const task of ['verify', 'visit', 'reminder', 'plan'] as const) {
      expect(missing(task, { ...newForm(), choice: 'unlisted' }, catalog)).toBe('choice');
    }
    expect(missing('photo', newForm(), { ...catalog, canCreate: false })).toBe('permission');
    expect(missing('plan', { ...newForm(), choice: 'one', page: '0' }, catalog)).toBe('page');
    expect(missing('search', { ...newForm(), note: 'motif' }, catalog)).toBeUndefined();
    expect(missing('duplicates', newForm(), catalog)).toBeUndefined();
  });

  it('bounds conversation history and never passes it to other tools', () => {
    const form = {
      ...newForm(), note: 'question',
      chat: Array.from({ length: 10 }, (_, i) => ({ question: String(i), answer: 'x'.repeat(2000) })),
    };
    const turns = requestFor('chat', form, 'site', 'fr').history;
    expect(turns).toHaveLength(8);
    expect(turns?.[0]).toEqual({ role: 'user', text: '6' });
    expect(turns?.[1].text.length).toBe(1500);
    expect(requestFor('reminder', form, 'site', 'fr').history).toBeUndefined();
  });
});
