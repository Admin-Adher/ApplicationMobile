import type { Lang, Task } from '../../../../lib/copilot/contracts';
import { local, toolNames, translate } from './copy';
import styles from './Launcher.module.css';

export function CopilotIcon() {
  return <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 21V10L12 4l3 2M8 21V13h5v8M2 21H21M19 18v3" />
    <path d="m18 6 1.5 4.5L23 12l-3.5 1.5L18 17l-1.5-3.5L13 12l3.5-1.5Z" fill="#ff861f" stroke="#ff861f"/>
  </svg>;
}

export function Launcher({ lang, onOpen, create }: {
  lang: Lang; onOpen: (task?: Task) => void; create: boolean;
}) {
  const t = translate(lang);
  return (
    <div className={styles.row} data-bt-i18n-skip="true">
      <button type="button" className={styles.primary} onClick={() => onOpen()}><CopilotIcon />{t('brand')}</button>
      {(['summary', ...(create ? ['dictate','photo'] : ['visit','search'])] as Task[]).map(task => (
        <button type="button" className={styles.shortcut} key={task} onClick={() => onOpen(task)}>
          {local(lang, toolNames[task])}
        </button>
      ))}
    </div>
  );
}
