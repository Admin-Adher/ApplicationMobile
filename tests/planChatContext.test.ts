import { describe, expect, it, vi } from 'vitest';
import type { Input, Result } from '../lib/copilot/contracts';
import { messageInput, type Thread } from '../lib/copilot/conversations';
import { planChatContext, planChatPrompt, planChatSuggestions } from '../lib/copilot/planChat';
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
      const input = messageInput('site', 'fr', planChatSuggestions.fr[0].question, requestId, undefined, undefined, context.focus);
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
    const question = planChatSuggestions.fr[1].question;
    const input = messageInput('site', 'fr', question, requestId, thread, undefined, current.focus);
    expect(input.focus).toBeUndefined();
    const result: Result = { mode: 'model', text: 'Réponse', sources: [] };
    const replies = [
      {},
      { thread, older: false, turns: [{ question: planChatSuggestions.fr[0].question, result }], context: { focus: original.focus } },
      { thread: { ...thread, version: 2 }, turn: { question, result } },
    ];
    const generate = vi.fn(async (_input: Input) => result);
    await converse(parseInput(input), async () => ({ data: replies.shift(), error: null }), generate);
    expect(generate.mock.calls[0][0].focus).toEqual(original.focus);
    const fresh = messageInput('site', 'fr', question, requestId, undefined, undefined, current.focus);
    expect(parseInput(fresh).focus).toEqual(current.focus);
  });

  it('propose des questions techniques complètes derrière des libellés courts', () => {
    for (const list of Object.values(planChatSuggestions)) {
      expect(new Set(list.map(item => item.label)).size).toBe(6);
      for (const item of list) {
        expect(item.label.length).toBeLessThan(21);
        expect(item.question).toMatch(/\?$/);
      }
    }
    expect(planChatSuggestions.fr[2].question).toContain('dimensions');
    expect(planChatSuggestions.fr[3].question).toContain('avant réception');
  });

  it.each(['fr', 'en', 'es'] as const)('conserve le plan de référence sans imposer sa page au bâtiment entier (%s)', lang => {
    const { focus } = planChatContext(sheets[1]);
    const { question } = planChatSuggestions[lang][4];
    const prompt = planChatPrompt(lang, 3, question);
    expect(prompt).toMatchObject({ question, pageLabel: '' });
    const input = messageInput('site', lang, prompt.question, requestId, undefined, undefined, focus);
    expect(parseInput(input)).toMatchObject({ question, focus });
  });

  it.each([
    ['fr', 'Chantier entier', 'tous bâtiments confondus'],
    ['en', 'Entire project', 'all buildings'],
    ['es', 'Toda la obra', 'todos los edificios'],
  ] as const)('transmet la question sur tout le chantier sans préfixer la page active (%s)', (lang, label, buildings) => {
    const { focus } = planChatContext(sheets[1]);
    const { question } = planChatSuggestions[lang].find(item => item.label === label)!;
    expect(question).toContain(buildings);
    const prompt = planChatPrompt(lang, 7, question);
    expect(prompt).toMatchObject({ question, pageLabel: '', maxLength: 4000 });
    const input = messageInput('site', lang, prompt.question, requestId, undefined, undefined, focus);
    expect(parseInput(input)).toMatchObject({ question, focus, projectId: 'site' });
  });

  it('affiche et transmet la page active, sauf si une autre page est demandée explicitement', () => {
    const { focus } = planChatContext(sheets[1]);
    const question = planChatSuggestions.fr[2].question;
    const prompt = planChatPrompt('fr', 4, question);
    expect(prompt.pageLabel).toBe('Page 4');
    const input = messageInput('site', 'fr', prompt.question, requestId, undefined, undefined, focus);
    expect(parseInput(input)).toMatchObject({ question: 'Page 4 · ' + question, focus });
    expect(planChatPrompt('fr', 4, 'Voir la feuille 3').question).toBe('Voir la feuille 3');
    expect(planChatPrompt('es', 4, '¿Y la página 2?').pageLabel).toBe('Página 2');
    expect(planChatPrompt('en', 4, 'See sheet 2').question).toBe('See sheet 2');
    expect(planChatPrompt('fr', undefined, question).question).toBe(question);
    expect(planChatPrompt('fr', 4, '  ').question).toBe('');
    expect(planChatPrompt('fr', 4, 'x'.repeat(prompt.maxLength)).question).toHaveLength(4000);
  });
});
