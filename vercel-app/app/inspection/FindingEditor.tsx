import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { InspectionDetail, InspectionItem, InspectionLanguage } from '../../lib/inspection-types';
import FindingPlace from './FindingPlace';
import FindingAssignment from './FindingAssignment';
import PlanLocator from './PlanLocator';
import { findingCopy } from './finding-copy';
import { reviewCopy } from './review-copy';
import { clock } from './review-model';
import s from './FindingEditor.module.css';

const tabs = ['place', 'finding', 'follow', 'check'] as const;
type Step = typeof tabs[number];
export type FieldIssue = { step: Step; field: string; message: string };

export function findingIssue(item: InspectionItem, detail: InspectionDetail, language: InspectionLanguage): FieldIssue | null {
  const { companies, ambiguousCompanyIds, lots } = detail.context;
  const c = findingCopy(language);
  if (!item.title.trim()) return { step:'finding', field:'title', message:c.emptyTitle };
  if (!item.description.trim()) return { step:'finding', field:'description', message:c.emptyDescription };
  if (item.lotId && !lots.some(l=>l.id===item.lotId)) return { step:'follow', field:'clear-lot', message:c.expiredLot };
  if (!companies.some(x=>x.id===item.companyId)) return { step:'follow', field:'company', message:c.emptyCompany };
  if (ambiguousCompanyIds?.includes(item.companyId)) return { step:'follow', field:'company', message:c.homonym };
  for (const field of ['title','description','action','trade','zone','responsible'] as const) {
    if (/(?:https?|btmedia):\/\//i.test(item[field])) return {
      step:field === 'zone' ? 'place' : field === 'responsible' ? 'follow' : 'finding',
      field, message:reviewCopy(language).noLinks,
    };
  }
  return null;
}

type Common = { item: InspectionItem; detail: InspectionDetail; language: InspectionLanguage };
function prettyDate(value: string, language: InspectionLanguage) {
  if (!value) return '—';
  const date = new Date(value + 'T12:00:00');
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(language, {day:'numeric', month:'long',year:'numeric'});
}

export function FindingSummary({ item, detail, language, image, shared = false, expanded = false }: Common & {
  image?: ReactNode; shared?: boolean; expanded?: boolean;
}) {
  const c = findingCopy(language), t = reviewCopy(language);
  const { plan, lots, companies } = detail.context;
  const [map, setMap] = useState(false);
  const due = new Date(item.deadline + 'T00:00:00');
  const past = due.getTime() < new Date().setHours(0,0,0,0);
  const rows = [
    [t.zone,item.zone || c.newZone],[t.description,item.description || c.missing],[t.action,item.action],
    [t.trade,item.trade],[t.lot,lots.find(l=>l.id===item.lotId)?.name || (lots.length ? t.unassigned : c.noLot)],
    [t.company,companies.find(x=>x.id===item.companyId)?.name || c.missing],[t.responsible,item.responsible],
    [t.priority,t[item.priority]],[t.deadline,prettyDate(item.deadline,language) + (past ? ' · ' + c.expired : '')],
  ];
  return <section className={s.summary}>
    <div className={s.identity}>
      {image && <div className={s.mini}>{image}</div>}
      <div><strong>{item.title.trim() || c.emptyTitle}</strong>
        <small>{[clock(item.at),plan.building,plan.level].filter(Boolean).join(' · ')}</small>
      </div>
    </div>
    <dl>{rows.map(([name,value])=><div key={name}><dt>{name}</dt><dd>{value || '—'}</dd></div>)}</dl>
    {shared && <p className={s.alert}>{c.share}</p>}
    <div className={s.mapHead}>
      <strong>{item.pointVerified ? c.checked : c.unchecked}</strong>
      {!expanded && <button type="button" aria-expanded={map} onClick={()=>setMap(m=>!m)}>{map ? t.close : c.plan}</button>}
    </div>
    {(map || expanded) && <PlanLocator planUrl={detail.planUrl} language={language} fileType={plan.fileType}
      value={item} readOnly onChange={()=>{}} label={t.location}/>}
  </section>;
}

type TextKey = 'title'|'description'|'action'|'trade';
function TextInput({ name, label, value, max, required, onChange, error }: {
  name:TextKey; label:string; value:string; max:number; required?:boolean;
  onChange:(value:string)=>void; error?:string;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(()=>{
    const node=area.current;
    if (!node) return;
    function fit(){
      if (!node) return;
      const scroll = node.closest<HTMLElement>('[data-testid="finding-body"]');
      const top = scroll?.scrollTop ?? 0;
      node.style.height='auto';
      node.style.height=(node.scrollHeight+3)+'px';
      if (scroll) scroll.scrollTop=top;
    }
    fit();
    window.addEventListener('resize',fit);
    return ()=>window.removeEventListener('resize',fit);
  },[value]);
  const attrs={'data-testid':'finding-'+name, maxLength:max, value, required, 'aria-invalid':!!error,
    'aria-describedby':error ? 'finding-error-'+name : undefined, id:'finding-'+name };
  return <div className={s.entry}>
    <div><label htmlFor={attrs.id}>{label}{required?' *':''}</label><small>{value.length} / {max}</small></div>
    {name==='trade' ? <input {...attrs} onChange={event=>onChange(event.target.value)} />
      : <textarea {...attrs} ref={area} rows={name==='title'?1:name==='description'?3:2}
        onChange={event=>onChange(event.target.value)} />}
    {error && <p role="alert" id={'finding-error-'+name}>{error}</p>}
  </div>;
}

type Props = Common & {
  items:InspectionItem[]; disabled:boolean; dirty:boolean; saved:string; problem:string; initialIssue:FieldIssue|null;
  image?:ReactNode; warnings?:ReactNode; actions:ReactNode; modified:boolean;
  onChange:(changes:Partial<InspectionItem>)=>void; onReturn:()=>void; onUndo:()=>void;
  onSave:(exit:boolean)=>void; onConfirm:(checked:boolean)=>void;
};
export default function FindingEditor({item, detail, items, language, disabled, dirty, saved, problem, image, warnings, actions,
  modified, initialIssue, onChange, onReturn, onUndo, onSave, onConfirm}:Props) {
  const c=findingCopy(language),t=reviewCopy(language);
  const [step,setStep]=useState<Step>(initialIssue?.step ?? 'place');
  const [focus,setFocus]=useState(initialIssue?.field ?? '');
  const [large,setLarge]=useState(false);
  const body=useRef<HTMLDivElement>(null);
  const index=tabs.indexOf(step);
  const issue=findingIssue(item,detail,language);
  const plan=detail.context.plan;
  const trades=[...new Set([...items.map(row=>row.trade.trim()), ...detail.context.lots.map(lot=>lot.name.trim())])]
    .filter(name=>name && name!==item.trade.trim() && name.length<=120).slice(0,6);
  const inputs=[['title',150],['description',1500],['action',600],['trade',120]] as const;
  const go=(target:Step,field='')=>{setFocus(field);setStep(target);setLarge(false)};
  useEffect(()=>{
    const viewport=body.current;
    if(!viewport)return;
    viewport.scrollTop=0;
    const target=focus ? viewport.querySelector<HTMLElement>('[data-testid="finding-'+focus+'"]') : null;
    (target ?? viewport).focus({preventScroll:true});
    target?.scrollIntoView({block:'center'});
  },[step,focus]);
  useEffect(()=>{
    if(!initialIssue)return;
    setStep(initialIssue.step);setFocus(initialIssue.field);
  },[initialIssue]);
  useEffect(()=>{
    let timer=0;
    const cancel=()=>window.clearTimeout(timer);
    const reveal=()=>{
      cancel();
      const el=document.activeElement, viewport=body.current;
      if(!viewport||!(el instanceof HTMLElement)||!viewport.contains(el)||!el.matches('input:not([type=checkbox]),textarea,select'))return;
      const bounds=viewport.getBoundingClientRect(),r=el.getBoundingClientRect();
      const visual=window.visualViewport;
      const top=Math.max(bounds.top,visual?.offsetTop ?? 0);
      const bottom=Math.min(bounds.bottom,visual ? visual.offsetTop+visual.height : window.innerHeight);
      if(r.height<bottom-top && (r.top<top+6 || r.bottom>bottom-6)) {
        viewport.scrollTop+=r.top+r.height/2-(top+bottom)/2;
      }
    };
    const resize=()=>{cancel();timer=window.setTimeout(reveal,90)};
    const node=body.current;
    node?.addEventListener('focusin',reveal);
    node?.addEventListener('pointerdown',cancel);
    node?.addEventListener('wheel',cancel);
    window.addEventListener('resize',resize);
    window.visualViewport?.addEventListener('resize',resize);
    return ()=>{
      node?.removeEventListener('focusin',reveal);
      node?.removeEventListener('pointerdown',cancel);
      node?.removeEventListener('wheel',cancel);
      window.removeEventListener('resize',resize);
      window.visualViewport?.removeEventListener('resize',resize);cancel();
    };
  },[]);
  const at=items.findIndex(row=>row.id===item.id)+1;
  const status=dirty?c.editing:saved||t.draft;
  const heading=[c.locate,c.editText,c.assign,c.verify][index];
  return <section className={s.editor} aria-label={c.sheet} data-testid="finding-editor">
    <div ref={body} className={s.body} tabIndex={-1} data-testid="finding-body" aria-label={heading}>
      <div className={s.header}>
        <div className={s.row}>
          <button type="button" data-testid="review-return" title={c.returnTip} disabled={disabled} onClick={onReturn}>‹ {c.back}</button>
          <div><strong>{t.item} {at}/{items.length}</strong><small role="status">{status}</small></div>
          <button type="button" data-testid="review-save" disabled={disabled||!dirty} onClick={()=>onSave(false)}>{t.save}</button>
        </div>
        <p>{[detail.context.siteName, plan.name, clock(item.at)].filter(Boolean).join(' · ')}</p>
      </div>
      <nav className={s.tabs} aria-label={c.stage}>
        {tabs.map(name=><button type="button" disabled={disabled} key={name} data-testid={'finding-tab-'+name}
          aria-current={name===step?'step':undefined} onClick={()=>go(name)}>{c[name]}</button>)}
      </nav>
      <div className={s.card}>
        <div className={s.top}>
          <h2>{heading}</h2>
          {image&&step!=='check'&&<button type="button" className={s.thumb} aria-label={large?t.close:c.zoom}
            aria-expanded={large} onClick={()=>setLarge(v=>!v)}>{image}</button>}
        </div>
        {large&&<button type="button" className={s.large} aria-label={t.close} onClick={()=>setLarge(false)}>{image}</button>}
        {step==='place' && <FindingPlace {...{detail,item,items,language,onChange,disabled}} verified={!!item.pointVerified}
          onVerified={checked=>{if(checked!==!!item.pointVerified)onChange({pointVerified:checked})}} />}
        {step==='finding' && <fieldset className={s.text} disabled={disabled}>
          {inputs.map(([name,max])=><TextInput key={name} name={name} value={item[name]} label={t[name]} max={max}
            required={name==='title'||name==='description'} onChange={value=>onChange({[name]:value})}
            error={issue?.field===name?issue.message:undefined}/>)}
          {!!trades.length && <div className={s.chips}>{trades.map(trade=><button key={trade} type="button"
            onClick={()=>onChange({trade})}>{trade}</button>)}</div>}
          <small>{c.optional}</small>
        </fieldset>}
        {step==='follow' && <FindingAssignment {...{detail,item,language,onChange,disabled}}
          companyError={issue?.field==='company' ? issue.message:''} />}
        {step!=='check'&&issue?.step===step&&!['title','description','action','trade','company','clear-lot'].includes(issue.field)
          && <p role="alert">{issue.message}</p>}
        {step==='check' && <>
          {issue&&<button className={s.fix} type="button" onClick={()=>go(issue.step,issue.field)}>{issue.message} ›</button>}
          <FindingSummary {...{detail,item,language,image}} shared={items.some(row=>row.id!==item.id&&item.x===row.x&&item.y===row.y)} expanded/>
          <button type="button" className={s.fix} onClick={()=>go('place')}>{t.location} · {c.place} ›</button>
          {warnings && <div className={s.warnings}>
            <strong>{item.confirmed?t.checked:t.warnings}</strong>{warnings}
            <label><input type="checkbox" disabled={disabled} checked={item.confirmed} data-testid="finding-ack"
              onChange={event=>onConfirm(event.target.checked)} />{t.verify}</label>
          </div>}
          <small>{c.optional}</small>
        </>}
      </div>
      <div className={s.tools}>
        <button type="button" data-testid="finding-cancel" disabled={!modified||disabled} onClick={onUndo}>{c.revert}</button>
        <details><summary>{c.more}</summary>{actions}</details>
      </div>
    </div>
    {problem&&<p role="alert" className={s.problem}>{problem}</p>}
    <footer className={s.footer}>
      <button type="button" disabled={disabled} onClick={()=>index?go(tabs[index-1]):onReturn()}>
        {index?t.previous:c.back}</button>
      {step==='check'
        ? <button type="button" disabled={disabled} onClick={()=>dirty?onSave(true):onReturn()}>{dirty?c.finish:c.back}</button>
        : <button type="button" data-testid="finding-next" disabled={disabled} onClick={()=>go(tabs[index+1])}>{c.next} →</button>}
    </footer>
  </section>;
}
