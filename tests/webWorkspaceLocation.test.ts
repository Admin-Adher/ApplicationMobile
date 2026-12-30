import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentSheet, forgetLocation, locationKey, readLocation, readView, resolveLocation, saveLocation, saveView }
  from '../vercel-app/app/web/workspace-location';

const profile = { id: 'alice', organization_id: 'org', role: 'conducteur' };
const key = locationKey(profile.id, profile)!;
const here = { tab: 'plans', projectId: 'site-2', planId: 'upstairs' };
const sheets = [
  { id: 'building', chantier_id: 'site-1' },
  { id: 'ground', chantier_id: 'site-2' },
  { id: 'upstairs', chantier_id: 'site-2', revision_number: 4, uri: 'private-file' },
];
const projects = [{id:'site-1'}, {id:'site-2'}];
const view = { mode: 'split' as const, detail: true, library: true, panel: false };
function browser() {
  const values = new Map<string,string>();
  vi.stubGlobal('window', {localStorage:{
    getItem: (id: string) => values.get(id) ?? null,
    setItem: (id: string, value: string) => values.set(id,value),
    removeItem: (id: string) => values.delete(id),
  }});
  return values;
}
afterEach(() => vi.unstubAllGlobals());

describe('Web workspace return', () => {
  it('resumes the selected project, level, layout and view independently of list order', () => {
    const values = browser();
    saveLocation(key, here);
    saveView(key, sheets[2], view);
    expect(readLocation(key)).toEqual(here);
    expect(resolveLocation(readLocation(key)!, projects, sheets)).toEqual({projectId: 'site-2',planId: 'upstairs'});
    expect(readView(key, sheets[2])).toEqual(view);
    expect(readView(key, sheets[1])).toBeNull();
    expect(readView(key, {...sheets[2],revision_number:5})).toBeNull();
    expect(Array.from(values.values()).join('')).not.toContain('private-file');
    values.set(key + ':pdf','temporary');
    forgetLocation(key);
    expect(values.size).toBe(0);
  });

  it('keeps all projects only when selected and checks project membership even in that view', () => {
    const all = {...here,projectId:'all'};
    expect(resolveLocation(all, projects, sheets)).toEqual({projectId:'all',planId: 'upstairs'});
    expect(resolveLocation(all, [projects[0]], sheets)).toEqual({projectId:'all',planId:'building'});
    expect(resolveLocation(here, projects, [{...sheets[2],chantier_id:'site-1'}]).planId).toBeNull();
    expect(resolveLocation(here, [], sheets)).toEqual({projectId:'all',planId:null});
  });

  it.each([{deleted_at:'removed'},{file_deleted_at:'removed'},{is_latest_revision:false},{replaced_by_plan_id:'revised'}])(
    'does not reopen an obsolete or removed sheet %o', flags => {
      const removed = {...sheets[2],...flags};
      expect(currentSheet(removed)).toBe(false);
      expect(resolveLocation(here,projects,[removed,sheets[1]]).planId).toBe('ground');
    });
  it('isolates workspaces, companies, roles and accounts and ignores revoked memberships', () => {
    browser();
    saveLocation(key,here);
    for (const change of [{role:'observateur'},{company_id:'branch'},{organization_id:'other'},{id:'bob'}]) {
      const other = {...profile,...change};
      expect(readLocation(locationKey(other.id, other))).toBeNull();
    }
    expect(locationKey('bob',profile)).toBeNull();
    expect(locationKey('alice',{...profile,membership_status:'revoked'})).toBeNull();
    expect(locationKey('alice',{...profile,role:'super_admin'})).toBeNull();
  });
  it('ignores malformed hints or missing storage without failing the reader', () => {
    const values = browser();
    for (const bad of ['{', 'null', JSON.stringify({...here,planId:'https://example.test/plan'})]) {
      values.set(key, bad);
      expect(readLocation(key)).toBeNull();
    }
    vi.stubGlobal('window', {get localStorage() {throw Error('disabled');}});
    expect(readLocation(key)).toBeNull();
    expect(() => { saveLocation(key, here); saveView(key, sheets[0],view); forgetLocation(key); }).not.toThrow();
  });
});
