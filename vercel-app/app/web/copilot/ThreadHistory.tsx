import type { Lang } from '../../../../lib/copilot/contracts';
import type { useSummaryThread } from '../../../../lib/copilot/useSummaryThread';
import { translate } from './copy';
import panels from './Copilot.module.css';
import styles from './SummaryThread.module.css';

type History = ReturnType<typeof useSummaryThread>['history'];
type Props = { lang: Lang; history: History };

export function Icon({ path }: { path: string }) {
  return <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={path} />
  </svg>;
}

function Stamp({ lang, item }: { lang: Lang; item: History['items'][number] }) {
  const t = translate(lang);
  const date = new Date(item.updatedAt);
  return <small>
    {t(item.origin === 'focus' ? 'chatFocus' : item.origin === 'summary' ? 'chatBrief' : 'chatSite')} ·{' '}
    <time dateTime={item.updatedAt}>
      {date.toLocaleString(lang, { day:'numeric', month:'short', hour:'2-digit', minute:'2-digit',
        year:date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })}
    </time>
  </small>;
}

export function HistoryBar({ lang, history, locked, onNew }: Props & { locked: boolean; onNew: () => void }) {
  const t = translate(lang);
  const { panel, selected } = history;
  const label = t(panel ? 'back' : 'chatHistory');
  return <div className={styles.historyBar} data-active={!!selected && !panel}>
    <button type="button" onClick={panel ? history.close : history.open}
      disabled={locked} aria-label={label} title={label}>
      <Icon path={panel ? 'M20 12H4m7 7-7-7 7-7' : 'M3 5v5h5m-5 0a9 9 0 1 1 1.5 7M12 7v5l3 2'}/>
      <span>{label}</span>
    </button>
    {selected && !panel && <div role="status" title={selected.title}>
      <strong>{selected.title}</strong>
      <Stamp lang={lang} item={selected}/>
    </div>}
    <button type="button" onClick={onNew} disabled={locked} aria-label={t('newChat')} title={t('newChat')}>
      <Icon path="M12 5v14M5 12h14"/><span>{t('newChat')}</span>
    </button>
  </div>;
}

export function HistoryNotice({ lang, history }: Props) {
  const { issue, panel, loading } = history;
  if (!issue) return null;
  const t = translate(lang);
  return <div className={styles.historyNotice} role="alert">
    <span>{t(issue === 'conflict' ? 'chatConflict' : issue === 'missing' ? 'chatMissing' : 'chatOffline')}</span>
    <button type="button" disabled={loading} onClick={history.open}>{t(panel ? 'retry' : 'chatHistory')}</button>
  </div>;
}

export function ThreadHistory({ lang, history }: Props) {
  const t = translate(lang);
  const { selected, items, loading, issue } = history;
  return <section className={panels.scroll + ' ' + styles.scroll} aria-label={t('myChats')} aria-busy={loading}>
    <div><h3>{t('myChats')}</h3><small>{t('chatPrivate')}</small></div>
    <HistoryNotice lang={lang} history={history}/>
    {items.length > 0 && <ul className={styles.historyList}>
      {items.map(item => <li key={item.id}>
        <button type="button" aria-current={item.id === selected?.id} disabled={loading}
          aria-label={t('chatResume') + ' · ' + item.title} onClick={() => history.resume(item.id)}>
          <span>
            <strong>{item.title}</strong>
            <Stamp item={item} lang={lang}/>
          </span>
          <Icon path="m9 6 6 6-6 6"/>
        </button>
        <button type="button" disabled={loading} aria-label={t('chatDelete') + ' · ' + item.title}
          title={t('chatDelete')} onClick={() => {
            if (window.confirm(t('chatDeleteConfirm') + '\n\n' + item.title)) history.remove(item.id);
          }}>
          <Icon path="M4 6h16M9 6V3h6v3m-9 0 1 15h10l1-15m-8 4v7m4-7v7"/>
        </button>
      </li>)}
    </ul>}
    {loading && <p role="status" className={panels.hint}>{t('chatLoading')}</p>}
    {!items.length && !loading && !issue && <p className={panels.summaryWait}>{t('chatEmpty')}</p>}
    {history.more && <button type="button" disabled={loading} onClick={history.next}>{t('chatMore')}</button>}
  </section>;
}
