export type ReportLang = 'fr' | 'en' | 'es';
export type Scope = 'plan' | 'global' | 'list';
export type ReportSource = {
  id: string;
  status?: string | null;
  planId?: string | null;
  plan_id?: string | null;
};
export type PickerProps<T extends ReportSource> = {
  // Already permission/tenant filtered. For list, only selected rows if in batch mode.
  rows: readonly T[];
  open?: boolean;
  includeArchived?: boolean;
  selectionRef?: {current: ReportSnapshot | null};
  scopeKey?: string;
  plans?: readonly { id: string; name?: string | null }[];
  planId?: string;
  planName?: string;
  projectName?: string;
  // No planId = list mode, no scope switch. Never override rows from parent.
  language: ReportLang;
  onLanguage: (language: ReportLang) => void;
  uiLanguage?: string;
  busy?: boolean;
  onClose: () => void;
  hasPhoto?: (row: T) => boolean;
  // Called on explicit final button press with current original objects, only when nonempty.
  onSubmit: (rows: T[], scope: Scope, action: 'download' | 'share' | 'print' | 'email', email: string, meta: {company: string | null; statuses: Set<string> | null}) => void | Promise<void>;
  // mobile only. Do not send email automatically
  allowEmail?: 'global' | 'list';
  // Native pilot exports a server-verified list, without plan images.
  shareListOnly?: boolean;
  progress?: string;
};

import { getReserveCompanyNames, normalizeCompanyName } from './planPinColor';

export type ReportSnapshot = { scopeKey: string; ids: ReadonlySet<string> };
export type FilterKey = 'status' | 'company' | 'priority' | 'due' | 'photo';
export type Filters = Record<FilterKey, string[] | null>;
export type Group = { key: FilterKey; label: string; options: {key: string; label: string}[] };
export type Item<T> = {
  id: string; row: T; number: number | null; title: string; subtitle: string;
  status: string; statusLabel: string; color: string; background: string; deadline: string; overdue: boolean;
  planName: string; planId: string; companies: string[]; priority: string; photo: boolean;
  dueKey: string; search: string;
};
type ExtraFields = {
  archivedAt?: unknown; archived_at?: unknown; deletedAt?: unknown; deleted_at?: unknown;
  plan_number?: unknown; planNumber?: unknown; deadline?: unknown; title?: unknown; priority?: unknown;
  zone?: unknown; level?: unknown; building?: unknown; photos?: unknown; photoUri?: unknown; photo_uri?: unknown;
  companies?: readonly string[] | null; company?: string | null; companyName?: string | null; company_name?: string | null;
};
const statusLabels: Record<string, [string,string,string]> = {
  open:['Ouverte','Open','Abierta'], in_progress:['En cours','In progress','En curso'],
  waiting:['En attente','Waiting','En espera'], verification:['En vérification','In review','En verificación'],
  closed:['Clôturée','Closed','Cerrada'],
};
export function reportLanguage(value?: string): ReportLang {
  return value?.toLowerCase().startsWith('es') ? 'es' : value?.toLowerCase().startsWith('en') ? 'en' : 'fr';
}
export function localize(lang: ReportLang, fr: string, en: string, es: string) {
  return lang === 'en' ? en : lang === 'es' ? es : fr;
}
export function reportStatusLabel(status: string, language: ReportLang): string {
  const values = Object.prototype.hasOwnProperty.call(statusLabels, status) && statusLabels[status];
  return values ? localize(language, ...values) : status;
}
const colors: Record<string, [string,string]> = {
  open:['#992d29','#ffefec'],in_progress:['#1b4e9d','#e9f1ff'],waiting:['#854b13','#fff3dd'],
  verification:['#693ca6','#f3ecff'],closed:['#056451','#dff7ef'],
};
const fold = (s: string) => s.trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const text = (s: unknown) => typeof s === 'string' ? s.trim() : '';
const unassigned = (lang: ReportLang) => localize(lang,'Sans entreprise','Unassigned','Sin empresa');
const present = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
const dayMs = 86400000;
function dueDay(value: unknown): number | undefined {
  const parts = /^(\d{4})-(\d{2})-(\d{2})(?:T|\s|$)/.exec(text(value));
  if (!parts) return undefined;
  const stamp = Date.UTC(+parts[1],+parts[2]-1,+parts[3]);
  if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0,10) !== parts[0].trim().slice(0,10)) return undefined;
  return stamp;
}
export function todayStamp(now = new Date()) {
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
}
export function reportItems<T extends ReportSource>(props: PickerProps<T>, scope: Scope, lang: ReportLang, today = todayStamp()): Item<T>[] {
  const plans = new Map((props.plans ?? []).map(plan=>[String(plan.id), text(plan.name)]));
  const formatted = new Intl.DateTimeFormat(lang, {day:'numeric', month:'short', timeZone:'UTC'});
  const ids = new Set<string>();
  const result: Item<T>[] = [];
  for (const row of props.rows) {
    const source = row as T & ExtraFields;
    if (!String(source?.id ?? '').trim() || ((source.archivedAt || source.archived_at) && !(scope==='list' && props.includeArchived)) || source.deletedAt || source.deleted_at) continue;
    const planId = String((source.plan_id !== undefined ? source.plan_id : source.planId) ?? '');
    const id = String(row.id);
    if ((scope === 'plan' && planId !== props.planId) || ids.has(id)) continue;
    ids.add(id);
    const pin = source.plan_number !== undefined ? source.plan_number : source.planNumber;
    const number = planId && typeof pin === 'number' && Number.isSafeInteger(pin) && pin>0 ? pin : null;
    const companies = getReserveCompanyNames(source);
    const zone = text(source.zone) || text(source.level) || text(source.building);
    const planName = plans.get(planId) || (planId === props.planId ? props.planName : '') || '';
    const status = text(source.status) || 'open';
    const title = text(source.title) || id;
    const [color,background] = Object.prototype.hasOwnProperty.call(colors,status) ? colors[status] : ['#43556a','#edf1f8'];
    const due = dueDay(source.deadline);
    const overdue = due !== undefined && due<today && status !== 'closed';
    const days = due === undefined ? 0 : (today-due)/dayMs;
    const deadline = status === 'closed' || due === undefined ? '' : overdue
      ? localize(lang,'Retard · '+days+' j','Late · '+days+' d','Atraso · '+days+' d')
      : formatted.format(due);
    const dueKey = overdue ? 'late' : status !== 'closed' && due !== undefined && due <= today+dayMs*7 ? 'soon' : '';
    const subtitle = [scope === 'plan' ? '' : (planName || (planId ? planId : '')), zone,
      companies.join(', ') || unassigned(lang)].filter(Boolean).join(' · ');
    const photo = props.hasPhoto ? props.hasPhoto(row) : present(source.photo_uri) || present(source.photoUri)
      || (Array.isArray(source.photos) && source.photos.some(p=>present(p) || present(p?.uri) || present(p?.url)));
    const search = fold([id, title, source.zone,source.level,source.building,planName,...companies].join(' '));
    result.push({id,row,number,title,subtitle,status,statusLabel:reportStatusLabel(status,lang),color,background,
      deadline,overdue,planName,planId,companies,priority:text(source.priority),photo,dueKey,search});
  }
  if (scope === 'plan') result.sort((a,b)=>(a.number??Infinity)-(b.number??Infinity));
  if (scope === 'global') result.sort((a,b)=>a.planName.localeCompare(b.planName) || a.planId.localeCompare(b.planId)
    || (a.number??Infinity)-(b.number??Infinity));
  return result;
}

export const emptyFilters = (): Filters => ({status:null,company:null,priority:null,due:null,photo:null});
export function toggleFilter(f: Filters, key: FilterKey, value: string): Filters {
  const current = f[key] ?? [];
  return {...f, [key]:current.includes(value) ? current.filter(v=>v!==value) : [...current,value]};
}
export function reportGroups<T>(rows: Item<T>[], lang: ReportLang, applied: Filters): Group[] {
  const names = new Map<string,string>();
  for (const row of rows) for (const name of row.companies) names.set(normalizeCompanyName(name),name);
  for (const key of applied.company ?? []) if (key && !names.has(key)) names.set(key,key);
  const t=(fr:string,en:string,es:string)=>localize(lang,fr,en,es);
  const entry=(key:string,label:string)=>({ key,label });
  return [
    {key:'status',label:t('Statut','Status','Estado'),options:Object.keys(statusLabels).map(k=>entry(k,reportStatusLabel(k,lang)))},
    {key:'company',label:t('Entreprise','Company','Empresa'),options:[
      ...[...names].map(([key,label])=>entry(key,label)).sort((a,b)=>a.label.localeCompare(b.label)),
      entry('',unassigned(lang))]},
    {key:'priority',label:t('Priorité','Priority','Prioridad'),options:[
      entry('critical',t('Critique','Critical','Crítica')),entry('high',t('Haute','High','Alta')),
      entry('medium',t('Moyenne','Medium','Media')),entry('low',t('Basse','Low','Baja'))]},
    {key:'due',label:t('Échéance','Deadline','Vencimiento'),options:[
      entry('late',t('En retard','Overdue','Atrasadas')),entry('soon',t('Sous 7 jours','Within 7 days','En 7 días'))]},
    {key:'photo',label:t('Photos','Photos','Fotos'),options:[
      entry('without',t('Sans photo','No photo','Sin foto')),entry('with',t('Avec photo','With photo','Con foto'))]},
  ];
}

// null means no constraint. An explicit [] must never widen an export to all rows.
export function reportMatches<T>(item: Item<T>, f: Filters) {
  return (f.status===null || f.status.includes(item.status)) &&
    (f.company===null || (item.companies.length
      ? item.companies.some(name=>f.company?.includes(normalizeCompanyName(name))) : f.company.includes(''))) &&
    (f.priority===null || f.priority.includes(item.priority)) &&
    (f.due===null || f.due.includes(item.dueKey)) &&
    (f.photo===null || f.photo.includes(item.photo?'with':'without'));
}
export function searchItems<T>(rows: Item<T>[], query: string) {
  const q = fold(query);
  if (!q) return rows;
  if (/^#?\d+$/.test(q)) {
    const n=Number(q.replace('#',''));
    return rows.filter(r=>r.number===n);
  }
  return rows.filter(r=>r.search.includes(q));
}
const activeStatuses = ['open','in_progress','waiting','verification'];
function same(a: string[] | null,b: string[] | null) {
  return a===b || !!(a && b && a.length===b.length && a.every(x=>b.includes(x)));
}
export function quickFilters(lang: ReportLang, draft: Filters) {
  const t=(fr:string,en:string,es:string)=>localize(lang,fr,en,es);
  const make=(key:string,label:string,status:string[]|null=null,due:string[]|null=null)=>({
    key,label,active:same(status,draft.status)&&same(due,draft.due),filters:{...draft,status,due},
  });
  return [
    make('all',t('Toutes','All','Todas')),
    make('active',t('Non clôturées','Not closed','Sin cerrar'),activeStatuses),
    make('open',t('Ouvertes','Open','Abiertas'),['open']),
    make('late',t('En retard','Overdue','Atrasadas'),null,['late']),
    make('review',t('À vérifier','In review','Por verificar'),['verification']),
    make('closed',t('Clôturées','Closed','Cerradas'),['closed']),
  ];
}
export function appliedChips(groups:Group[], f: Filters, lang:ReportLang) {
  return groups.flatMap(({key,label,options})=>{
    const values=f[key];
    if(values===null)return [];
    const detail = key==='status' && same(values,activeStatuses) ? localize(lang,'Non clôturées','Not closed','Sin cerrar')
      : values.map(value=>options.find(o=>o.key===value)?.label ?? value).join(', ') || localize(lang,'Aucun choix','None','Ninguno');
    return [{key,label:label+' · '+detail}];
  });
}


export function initialSnapshot(rows:readonly ReportSource[], scopeKey:string, last?:ReportSnapshot | null, includeArchived=false):ReportSnapshot {
  if(last?.scopeKey===scopeKey) return last;
  return {scopeKey, ids:new Set(rows.filter(r=>{
    const row=r as ReportSource & ExtraFields;
    return row?.id && (includeArchived || (!row.archivedAt && !row.archived_at)) && !row.deletedAt && !row.deleted_at;
  }).map(r=>String(r.id)))};
}

export function changeVisible(snapshot:ReportSnapshot, visible:readonly {id:string}[], checked:boolean):ReportSnapshot {
  const ids=new Set(snapshot.ids);
  for(const item of visible) {
    if(checked)ids.add(item.id);
    else ids.delete(item.id);
  }
  return {...snapshot,ids};
}

export function selectionMatches(ids:ReadonlySet<string>, selected:readonly {id:string}[]) {
  return ids.size === selected.length && selected.every(r=>ids.has(r.id));
}


export function initialPicker<T extends ReportSource>(props:PickerProps<T>) {
  const snapshot = initialSnapshot(props.rows,props.scopeKey ?? props.planId ?? 'list',props.selectionRef?.current, !props.planId && !!props.includeArchived);
  const scope:Scope = props.planId ? 'plan' : 'list';
  return {snapshot, scope:scope as Scope, query:'', filters:emptyFilters(), previewIds:null as ReadonlySet<string> | null, sending:false};
}
type PickerState=ReturnType<typeof initialPicker>;
export function pickerModel<T extends ReportSource>(
  props:PickerProps<T>, state:PickerState, update:(apply:(prev:PickerState)=>PickerState)=>void,
  lock:{current:boolean}, rows:Item<T>[],
) {
  const lang = reportLanguage(props.uiLanguage);
  const {scope,filters,query,snapshot,previewIds}=state;
  const groups = reportGroups(rows,lang,filters);
  const searched=searchItems(rows,query);
  const items=searched.filter(item=>reportMatches(item,filters));
  const isChecked=(id:string)=>snapshot.ids.has(id);
  const selected=items.filter(item=>isChecked(item.id));
  const all=items.length>0 && items.length===selected.length;
  const count=(f:Filters)=>searched.reduce((n,r)=>n+Number(reportMatches(r,f)),0);
  const presets=(draft:Filters)=>quickFilters(lang,draft).map(p=>({...p,count:count(p.filters)}));
  const preview=previewIds!==null;
  const stale=previewIds!==null && !selectionMatches(previewIds,selected);
  const busy=!!(props.busy||state.sending);
  const patch=(delta:Partial<PickerState>)=>update(prev=>({...prev,...delta}));
  const toggle=(id:string)=>update(prev=>({...prev,snapshot:changeVisible(prev.snapshot,[{id}],!prev.snapshot.ids.has(id))}));
  const selectVisible=(yes:boolean)=>update(prev=>({...prev,snapshot:changeVisible(prev.snapshot,items,yes)}));
  const beginPreview=()=>{
    if(!busy && selected.length) patch({previewIds:new Set(selected.map(r=>r.id))});
  };
  async function submit(action:Parameters<typeof props.onSubmit>[2], email='') {
    if(lock.current || busy || !preview || stale || !selected.length) return;
    if(action==='email' && (props.allowEmail!==scope || !email.trim())) return;
    lock.current=true;
    patch({sending:true});
    try {
      const company=filters.company?.length===1
        ? groups.find(group=>group.key==='company')?.options.find(o=>o.key===filters.company?.[0])?.label ?? null
        : filters.company?.length ? filters.company.length+' '+localize(props.language,'entreprises','companies','empresas') : null;
      await props.onSubmit(selected.map(item=>item.row),scope,action,email.trim(),{
        company,statuses:filters.status===null ? null : new Set(filters.status),
      });
    } finally {lock.current=false;patch({sending:false});}
  }
  return {lang,scope,filters,query,groups,items,isChecked,selected,all,count,presets,
    chips:appliedChips(groups,filters,lang),preview,stale,busy,
    setQuery:(q:string)=>patch({query:q}),setFilters:(f:Filters)=>patch({filters:f}),
    setScope:(next:Scope)=>{if(props.planId && next!=='list')patch({scope:next});},
    toggle,selectVisible,beginPreview,endPreview:()=>patch({previewIds:null}),submit};
}
