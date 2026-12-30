import { describe, expect, it, vi } from 'vitest';
import type { Input, Result } from '../lib/copilot/contracts';
import { messageInput, type Thread } from '../lib/copilot/conversations';
import { planChatContext } from '../vercel-app/app/web/copilot/model';
import { converse } from '../vercel-app/lib/copilot-conversations';
import { parseInput } from '../vercel-app/lib/copilot-input';

const requestId = '12345678-2222-4333-a444-555555555555';
const sheets = ['A', 'B', 'C'].map(building => ({
  id: 'sheet-' + building, name: 'Étage type', building, level: 'R+1', uri: 'local-only',
}));

describe('Questions depuis le plan actif', () => {
  it('distingue les trois plans homonymes par leur ID et garde les libellés sur le client', () => {
    for (const sheet of sheets) {
      const context = planChatContext(sheet);
      expect(context).toEqual({ label: sheet.building + ' · R+1 · Étage type', focus: { kind: 'plan', id: sheet.id } });
      const input = messageInput('site', 'fr', 'Combien de pièces ?', requestId, undefined, undefined, context.focus);
      expect(parseInput(input)).toMatchObject({ task: 'chat', projectId: 'site', focus: { kind: 'plan', id: sheet.id } });
      expect(JSON.stringify(input)).not.toMatch(/local-only|Étage type|R\+1/);
    }
    expect(planChatContext({ id: 'sheet', building: ' ', name: ' Façade ' }).label).toBe('Façade');
  });

  it('reprend le plan du fil et réserve le plan affiché aux nouvelles discussions', async () => {
    const original = planChatContext(sheets[1]);
    const current = planChatContext(sheets[2]);
    const thread: Thread = {
      id: '11111111-2222-4333-a444-555555555555', version: 1, title: 'Pièces', origin: 'focus',
      updatedAt: '2026-01-01T10:00:00Z',
    };
    const question = 'Quelles réserves restent ouvertes ?';
    const input = messageInput('site', 'fr', question, requestId, thread, undefined, current.focus);
    expect(input.focus).toBeUndefined();
    const result: Result = { mode: 'model', text: 'Réponse', sources: [] };
    const replies = [
      {},
      { thread, older: false, turns: [{ question: 'Combien de pièces ?', result }], context: { focus: original.focus } },
      { thread: { ...thread, version: 2 }, turn: { question, result } },
    ];
    const generate = vi.fn(async (_input: Input) => result);
    await converse(parseInput(input), async () => ({ data: replies.shift(), error: null }), generate);
    expect(generate.mock.calls[0][0].focus).toEqual(original.focus);
    const fresh = messageInput('site', 'fr', question, requestId, undefined, undefined, current.focus);
    expect(parseInput(fresh).focus).toEqual(current.focus);
  });
});
