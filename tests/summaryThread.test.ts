import { describe, expect, it } from 'vitest';
import { followUpInput, summaryView } from '../lib/copilot/summaryThread';
import type { SummaryReport } from '../lib/copilot/summary';
import { parseInput } from '../vercel-app/lib/copilot-input';

const report: SummaryReport = {
  mode:'model', text:'Priorité au bâtiment B.\n\nPlanning\nRelancer l’entreprise.', sources:[],
  stats:{ active:794, closed:98, overdue:192, verification:33, lateTasks:3 },
  priorities:[{label:'Confirmer la reprise',source:{kind:'reserve',id:'r',label:'Libellé privé',detail:'Détail privé'}}],
};

describe('Visual briefing', () => {
  it('counts each issue once and never labels the percentage as construction progress', () => {
    const view=summaryView(report,'fr');
    expect(view.total).toBe(892);
    expect(view.heading).toBe('Suivi des réserves');
    expect(view.percent).toBe(11);
    expect(view.segments.map(item=>item.count)).toEqual([98,192,33,569]);
    expect(view.segments.reduce((sum,s)=>sum+s.count,0)).toBe(view.total);
    expect(view.highlight).toBe('Priorité au bâtiment B.');
    expect(view.suggestions).toEqual(['Qui relancer en premier ?', 'Quelles levées vérifier ?']);
  });
  it('prevents a rounded 100% while one issue is outstanding and handles no issues', () => {
    const stats={ active:0, closed:0, overdue:0, verification:0, lateTasks:0 };
    const rate=(closed:number,active:number) => summaryView({...report,stats:{...stats,active,closed}},'fr').percent;
    expect(rate(0,0)).toBeNull();
    expect(rate(0,8)).toBe(0);
    expect(rate(891,1)).toBeLessThan(100);
    expect(rate(892,0)).toBe(100);
  });
  it('does not cut claims in half or pass off a fallback as an AI observation', () => {
    const text='Le vitrage est en attente. '+ 'La seconde phrase est longue. '.repeat(15);
    expect(summaryView({...report,text},'fr').highlight).toBe('Le vitrage est en attente.');
    expect(summaryView({...report,mode:'rules'},'fr').highlight).toBe('');
    expect(summaryView(report,'es').segments[0].label).toBe('Cerradas');
    expect(summaryView(report,'en').suggestions[0]).toContain('contact');
  });
});

describe('Following up on the active site', () => {
  it('keeps the original report with the last three exchanges and no client source labels or files', () => {
    const previous=Array.from({length:6},(_,i)=>({question:'Q'+i,result:{...report,text:'A'+i+'x'.repeat(4000)}}));
    const input=followUpInput('project','fr',{...report,text:'R'.repeat(7000)},previous,'  Et après ?  ');
    expect(parseInput(input)).toMatchObject({
      task:'chat', question:'Et après ?', projectId:'project',
      brief:{excerpt:'R'.repeat(3000),items:[{kind:'reserve',id:'r'}]},
    });
    expect(input.history?.map(h=>h.text.slice(0,2))).toEqual(['Q3','A3','Q4','A4','Q5','A5']);
    expect(input.history?.every(h=>h.text.length<=800)).toBe(true);
    expect(JSON.stringify(input)).not.toMatch(/privé|images|sources|pages/);
  });
  it('refuses missing sites, empty and oversized questions', () => {
    expect(()=>followUpInput('all','fr',report,[],'Où ?')).toThrow('INPUT');
    for (const q of ['    ','?'.repeat(4001)]) expect(()=>followUpInput('site','fr',report,[],q)).toThrow('INPUT');
  });
  it('rejects mixed scopes, oversized transcripts and foreign reference kinds', () => {
    const input=followUpInput('project','fr',report,[],'La première ?');
    const item={kind:'task',id:'x'};
    for (const patch of [
      {task:'summary'}, {focus:item}, {brief:{excerpt:'x',items:[item,item,item]}},
      {brief:{excerpt:'x',items:[{kind:'document',id:'f'}]}}, {brief:{excerpt:'x'.repeat(3001),items:[]}},
    ]) expect(()=>parseInput({...input,...patch})).toThrow('INVALID');
  });
});
