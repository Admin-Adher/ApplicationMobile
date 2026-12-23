import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { matchInspection } from '../../lib/inspection-matching';
import type { InspectionDetail, InspectionItem, InspectionLanguage } from '../../lib/inspection-types';
import { reviewCopy } from './review-copy';
import s from './FindingAssignment.module.css';

type Props = {
  detail: InspectionDetail;
  item: InspectionItem;
  language: InspectionLanguage;
  onChange: (change: Partial<InspectionItem>) => void;
  disabled: boolean;
  companyError: string;
};

const copy = {
  fr: {
    noLots: 'Aucun lot configuré sur ce chantier. Choisissez directement une entreprise.',
    staleLot: 'Ce lot n’est plus disponible sur ce chantier.', clearLot: 'Retirer le lot',
    ambiguous: 'Nom en double. Faites vérifier les entreprises du chantier.',
    company: 'Entreprise * · choix unique', choose: 'Choisir une entreprise', search: 'Rechercher une entreprise',
    project: 'Entreprise du chantier', manual: 'Choix manuel', selected: 'Sélectionnée',
    empty: 'Aucune entreprise disponible. Demandez au responsable du chantier de vérifier les accès et les entreprises configurées.',
    unavailable: 'Entreprise indisponible. Choisissez une autre entreprise.',
    results: 'Résultats', noResults: 'Aucune correspondance. Essayez un autre nom.',
    rule: 'Affectation proposée pour ce lieu et ce lot', fromLot: 'Entreprise associée au lot',
    use: 'Choisir cette entreprise', contact: 'Contact proposé', useContact: 'Utiliser ce nom',
    who: 'Responsable du suivi', placeholder: 'Nom du contact, si connu',
    check: 'Entreprise modifiée. Vérifiez que le contact saisi convient.',
    optional: 'facultatif', days: (n: number) => 'Dans ' + n + ' jours',
    clear: 'Effacer la date', past: 'Cette date est déjà passée. Vérifiez-la avant de continuer.',
  },
  es: {
    noLots: 'No hay partidas configuradas en esta obra. Elija directamente una empresa.',
    staleLot: 'Esta partida ya no está disponible en esta obra.', clearLot: 'Quitar la partida',
    ambiguous: 'Nombre duplicado. Pida que revisen las empresas de la obra.',
    company: 'Empresa * · elija una', choose: 'Elegir una empresa', search: 'Buscar una empresa',
    project: 'Empresa de la obra', manual: 'Selección manual', selected: 'Seleccionada',
    empty: 'No hay empresas disponibles. Pida al responsable de la obra que revise los permisos y las empresas configuradas.',
    unavailable: 'Empresa no disponible. Elija otra empresa.',
    results: 'Resultados', noResults: 'Sin coincidencias. Pruebe con otro nombre.',
    rule: 'Asignación propuesta para este lugar y esta partida', fromLot: 'Empresa asociada a la partida',
    use: 'Elegir esta empresa', contact: 'Contacto sugerido', useContact: 'Usar este nombre',
    who: 'Responsable del seguimiento', placeholder: 'Nombre del contacto, si se conoce',
    check: 'Ha cambiado la empresa. Compruebe que el contacto sea correcto.',
    optional: 'opcional', days: (n: number) => 'En ' + n + ' días',
    clear: 'Borrar la fecha', past: 'Esta fecha ya ha pasado. Revísela antes de continuar.',
  },
  en: {
    noLots: 'No packages are configured for this project. Choose a company directly.',
    staleLot: 'This package is no longer available for this project.', clearLot: 'Remove package',
    ambiguous: 'Duplicate name. Ask the project manager to check the company list.',
    company: 'Company * · choose one', choose: 'Choose a company', search: 'Search for a company',
    project: 'Project company', manual: 'Manual selection', selected: 'Selected',
    empty: 'No companies available. Ask the project manager to check company settings and access permissions.',
    unavailable: 'Company unavailable. Choose another company.',
    results: 'Results', noResults: 'No matches. Try a different name.',
    rule: 'Suggested assignment for this location and package', fromLot: 'Company linked to this package',
    use: 'Choose this company', contact: 'Suggested contact', useContact: 'Use this name',
    who: 'Person in charge', placeholder: 'Contact name, if known',
    check: 'Company changed. Check that the contact is still correct.',
    optional: 'optional', days: (n: number) => 'In ' + n + ' days',
    clear: 'Clear date', past: 'This date has passed. Check it before continuing.',
  },
};

const priorities = { low: 0, medium: 30, high: 7, critical: 2 };
const locale = { fr: 'fr-FR', es: 'es-ES', en: 'en-GB' };

// Keep calendar days in local time, including across daylight saving changes.
function dateIn(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

function searchKey(name: string) {
  return name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/œ/g, 'oe').trim();
}

function CompanyPicker({ context, selected, language, manual, onPick, onClose }: {
  context: InspectionDetail['context'];
  selected: string;
  language: InspectionLanguage;
  manual: Set<string>;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const t = copy[language];
  const title = useId();
  const picker = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const names = useMemo(() => context.companies.map(company => ({
    ...company, key: searchKey(company.name), extra: manual.has(company.id),
    ambiguous: context.ambiguousCompanyIds?.includes(company.id),
  })).sort((a, b) => Number(a.extra) - Number(b.extra) || a.name.localeCompare(b.name, language)), [context, language, manual]);
  const needle = searchKey(query);
  const matches = names.filter(company => company.key.includes(needle));

  useEffect(() => {
    const node = picker.current!;
    const viewport = window.visualViewport;
    // On mobile the keyboard can cover the layout viewport without changing 100dvh.
    const resize = () => {
      if (viewport) node.style.height = viewport.height + 'px';
    };
    node.showModal();
    resize();
    viewport?.addEventListener('resize', resize);
    node.querySelector('input')?.focus({ preventScroll: true });
    // The editor delegates native back to this dialog while it is open.
    function back(event: Event) {
      if (event instanceof KeyboardEvent && (event.key !== 'Escape' || event.isComposing)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
    }
    window.addEventListener('inspection.back', back, true);
    window.addEventListener('keydown', back, true);
    return () => {
      viewport?.removeEventListener('resize', resize);
      window.removeEventListener('inspection.back', back, true);
      window.removeEventListener('keydown', back, true);
      node.close();
    };
  }, [onClose]);

  return (
    <dialog ref={picker} className={s.picker} data-testid="finding-company-picker" aria-labelledby={title}
      onCancel={event => { event.preventDefault(); onClose(); }}>
      <div className={s.panel}>
        <div className={s.top}>
          <h3 id={title}>{t.choose}</h3>
          <button type="button" data-testid="finding-company-close" onClick={onClose}>{reviewCopy(language).close}</button>
        </div>
        <input type="search" data-testid="finding-company-search" aria-label={t.search}
          autoComplete="off" placeholder={t.search} value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault(); }} />
        <p role="status" className={s.count}>{t.results} · {matches.length} / {names.length}</p>
        <div className={s.results} key={needle}>
          {!matches.length && <p>{names.length ? t.noResults : t.empty}</p>}
          {matches.map(company => (
            <button type="button" key={company.id} data-testid="finding-company-option" data-id={company.id}
              disabled={company.ambiguous} aria-pressed={selected === company.id} onClick={() => onPick(company.id)}>
              <span>{company.name}</span>
              <small>{company.extra ? t.manual : t.project}{selected === company.id && ' · ' + t.selected}</small>
              {company.ambiguous && <small>{t.ambiguous}</small>}
            </button>
          ))}
        </div>
      </div>
    </dialog>
  );
}

export default function FindingAssignment({ detail, item, language, onChange, disabled, companyError }: Props) {
  const { context } = detail;
  const { companies, lots } = context;
  const t = copy[language];
  const labels = reviewCopy(language);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [picker, setPicker] = useState(false);
  const [checkContact, setCheckContact] = useState(false);
  const manual = useMemo(() => new Set(context.manualCompanyIds), [context.manualCompanyIds]);
  const chosen = companies.find(row => row.id === item.companyId);
  const error = companyError || (item.companyId && !chosen ? t.unavailable :
    context.ambiguousCompanyIds?.includes(item.companyId) ? t.ambiguous : '');
  const { title, description, x, y, lotId, zone } = item;
  const staleLot = !!lotId && !lots.some(lot => lot.id === lotId);
  const match = useMemo(() => matchInspection({ title, description, x, y, lotId, zone }, context, language),
    [title, description, x, y, lotId, zone, context, language]);
  const suggested = companies.find(row => row.id === match.companyId && !manual.has(row.id)
    && !context.ambiguousCompanyIds?.includes(row.id));
  const contact = suggested && chosen?.id === suggested.id ? match.responsible : '';
  const days = priorities[item.priority];
  const past = !!item.deadline && item.deadline < dateIn(0);
  const displayDate = (date: string) => new Date(date + 'T12:00:00').toLocaleDateString(locale[language], {
    day: 'numeric', month: 'long', year: 'numeric',
  });
  const closePicker = useCallback(() => {
    setPicker(false);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }, []);

  function chooseCompany(companyId: string) {
    if (companyId !== item.companyId) {
      setCheckContact(!!item.responsible.trim());
      onChange({ companyId });
    }
    if (picker) closePicker();
  }

  function changeContact(responsible: string) {
    setCheckContact(false);
    onChange({ responsible });
  }

  return (
    <div className={s.assignment} lang={language}>
      {lots.length ? (
        <label>{labels.lot}
          <select disabled={disabled} data-testid="finding-lot" value={lotId}
            onChange={event => onChange({ lotId: event.target.value })}>
            {staleLot && <option value={lotId} disabled>{t.staleLot}</option>}
            <option value="">{labels.unassigned}</option>
            {lots.map(lot => <option key={lot.id} value={lot.id}>{lot.name}</option>)}
          </select>
        </label>
      ) : !staleLot && companies.length > 0 && <p className={s.info}>{t.noLots}</p>}
      {staleLot && (
        <div className={s.suggestion}>
          <span role="alert">{t.staleLot}</span>
          <button type="button" disabled={disabled} data-testid="finding-clear-lot"
            onClick={() => onChange({ lotId: '' })}>{t.clearLot}</button>
        </div>
      )}
      <div className={s.block}>
        <span id={id + '-company'}>{t.company}</span>
        <button type="button" ref={trigger} disabled={disabled} className={s.company} data-testid="finding-company"
          aria-haspopup="dialog" aria-expanded={picker} aria-invalid={!!error}
          aria-labelledby={id + '-company ' + id + '-value'} aria-describedby={error ? id + '-error' : undefined}
          onClick={() => setPicker(true)}>
          <span id={id + '-value'}>{chosen?.name || t.choose}
            {chosen && <small>{manual.has(chosen.id) ? t.manual : t.project}</small>}
          </span>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeLinecap="round" strokeWidth="2" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/></svg>
        </button>
        {error && <p id={id + '-error'} role="alert">{error}</p>}
        {!companies.length && <p className={s.info}>{t.empty}</p>}
        {suggested && suggested.id !== item.companyId && (
          <div className={s.suggestion}>
            <span>{context.rules.some(rule => rule.lotId === lotId) ? t.rule : t.fromLot}<strong>{suggested.name}</strong></span>
            <button type="button" disabled={disabled} data-testid="finding-suggest-company"
              onClick={() => chooseCompany(suggested.id)}>{t.use}</button>
          </div>
        )}
      </div>
      <div className={s.block}>
        <label>{t.who}
          <input disabled={disabled} data-testid="finding-responsible" value={item.responsible} maxLength={120}
            autoComplete="off" placeholder={t.placeholder} onChange={event => changeContact(event.target.value)} />
        </label>
        {checkContact && <p className={s.warning} role="status">{t.check}</p>}
        {contact && item.responsible !== contact && (
          <div className={s.suggestion}>
            <span>{t.contact}<strong>{contact}</strong></span>
            <button type="button" disabled={disabled} data-testid="finding-suggest-contact"
              onClick={() => changeContact(contact)}>{t.useContact}</button>
          </div>
        )}
      </div>
      <label>{labels.priority}
        <select disabled={disabled} data-testid="finding-priority" value={item.priority}
          onChange={event => onChange({ priority: event.target.value as InspectionItem['priority'] })}>
          {Object.keys(priorities).map(value => <option key={value} value={value}>{labels[value as InspectionItem['priority']]}</option>)}
        </select>
      </label>
      <div className={s.block}>
        <label>{labels.deadline} · {t.optional}
          <input type="date" disabled={disabled} lang={locale[language]} data-testid="finding-deadline"
            value={item.deadline} onChange={event => onChange({ deadline: event.target.value })} />
        </label>
        {past && <p className={s.warning} role="status" data-testid="finding-past-date">{t.past}</p>}
        {item.deadline ? (
          <div className={s.date}>
            <time dateTime={item.deadline}>{displayDate(item.deadline)}</time>
            <button type="button" data-testid="finding-clear-date" disabled={disabled}
              onClick={() => onChange({ deadline: '' })}>{t.clear}</button>
          </div>
        ) : days > 0 && (
          <button type="button" disabled={disabled} className={s.suggestDate} data-testid="finding-suggest-date"
            onClick={() => onChange({ deadline: dateIn(days) })}>{t.days(days)} · {displayDate(dateIn(days))}</button>
        )}
      </div>
      {picker && !disabled && <CompanyPicker context={context} language={language} manual={manual}
        selected={item.companyId} onPick={chooseCompany} onClose={closePicker} />}
    </div>
  );
}
