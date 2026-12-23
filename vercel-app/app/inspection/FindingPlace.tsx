'use client';

import { useId, useMemo, useState } from 'react';
import type { InspectionDetail, InspectionItem, InspectionLanguage, InspectionZone } from '../../lib/inspection-types';
import PlanLocator from './PlanLocator';
import { reviewCopy } from './review-copy';
import { clock } from './review-model';
import s from './FindingPlace.module.css';

type Props = {
  detail: InspectionDetail;
  item: InspectionItem;
  items: InspectionItem[];
  language: InspectionLanguage;
  onChange: (change: Partial<InspectionItem>) => void;
  verified: boolean;
  onVerified: (checked: boolean) => void;
  disabled: boolean;
};

const copy = {
  fr: {
    placeholder: 'Ex. Séjour, côté baie vitrée',
    names: 'Lieux connus', more: 'Tous les lieux', search: 'Rechercher un lieu', empty: 'Aucun lieu correspondant.',
    pin: 'Repère sur le plan', restore: 'Point d’origine', recorded: 'Reprendre un point filmé',
    move: 'Déplacer le repère à ce point',
    help: 'Déplacer le repère ne change ni le nom du lieu ni la photo.',
    shared: 'constats partagent ce point. Vérifiez celui-ci.',
    mismatch: 'Ce lieu ne correspond pas au nom filmé à cet emplacement. Vérifiez le repère.',
    otherFrame: 'La photo correspond à un autre point filmé. Vérifiez le repère.',
    moved: 'Point déplacé. Le point d’origine est en pointillé.',
    checked: 'J’ai vérifié le repère sur le plan.',
  },
  en: {
    placeholder: 'E.g. Living room, by the window',
    names: 'Known locations', more: 'All locations', search: 'Search locations', empty: 'No matching locations.',
    pin: 'Pin on the plan', restore: 'Original point', recorded: 'Use a recorded point',
    move: 'Move the pin to this point',
    help: 'Moving the pin keeps the location name and photo unchanged.',
    shared: 'findings share this point. Check this one.',
    mismatch: 'The location name differs from the name recorded at this point. Check the pin.',
    otherFrame: 'The photo is from a different recorded point. Check the pin.',
    moved: 'Pin moved. The original point has a dashed outline.',
    checked: 'I checked the pin on the plan.',
  },
  es: {
    placeholder: 'Ej. Salón, junto a la ventana',
    names: 'Lugares conocidos', more: 'Todos los lugares', search: 'Buscar un lugar', empty: 'No se encontró ningún lugar.',
    pin: 'Marcador en el plano', restore: 'Punto original', recorded: 'Usar un punto grabado',
    move: 'Mover el marcador a este punto',
    help: 'Mover el marcador conserva el nombre del lugar y la foto.',
    shared: 'hallazgos comparten este punto. Revise este marcador.',
    mismatch: 'El nombre del lugar no coincide con el grabado en este punto. Revise el marcador.',
    otherFrame: 'La foto corresponde a otro punto grabado. Revise el marcador.',
    moved: 'Marcador desplazado. El borde discontinuo indica el punto original.',
    checked: 'He comprobado el marcador en el plano.',
  },
};

type Point = Pick<InspectionZone, 'x' | 'y'>;
const samePoint = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
const key = (name: string) => name.trim().normalize('NFC').replace(/\s+/g, ' ').toLowerCase();
const searchKey = (name: string) => key(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function recordedAt(zones: InspectionZone[], at: number) {
  return zones.reduce<InspectionZone | undefined>((last, zone) => zone.at <= at ? zone : last, undefined);
}

function knownNames(detail: InspectionDetail, items: InspectionItem[], id: string) {
  const { plan, rules, existing, zoneNames } = detail.context;
  const names = new Map<string, string>();
  function add(name?: string) {
    const value = name?.trim();
    if (value && value.length <= 120 && !names.has(key(value))) names.set(key(value), value);
  }
  zoneNames?.forEach(add);
  detail.zones.forEach(zone => add(zone.label));
  items.forEach(row => { if (row.id !== id) add(row.zone); });
  existing.forEach(row => add(row.zone));
  for (const rule of rules) {
    if ((!rule.building || key(rule.building) === key(plan.building)) &&
        (!rule.level || key(rule.level) === key(plan.level))) add(rule.zone);
  }
  return [...names.values()];
}

export default function FindingPlace({ detail, item, items, language, onChange, verified, onVerified, disabled }: Props) {
  const c = copy[language];
  const t = reviewCopy(language);
  const inputId = useId();
  const { plan } = detail.context;
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const choices = useMemo(() => knownNames(detail, items, item.id), [detail, items, item.id]);
  const shown = expanded ? choices.filter(name => searchKey(name).includes(searchKey(query))) : choices.slice(0, 3);

  // The recorded reference belongs to the initial observation, even if its photo is replaced.
  const originalAt = item.evidence?.at ?? detail.items.find(row => row.id === item.id)?.at ?? item.at;
  const origin = recordedAt(detail.zones, originalAt);
  const moved = origin && !samePoint(origin, item);
  const here = detail.zones.filter(zone => samePoint(zone, item));
  const shared = items.filter(row => samePoint(row, item)).length;
  const named = here.filter(zone => key(zone.label));
  const frame = recordedAt(detail.zones, item.at);
  const mismatch = key(item.zone) && named.length > 0 && !named.some(zone => key(zone.label) === key(item.zone))
    ? c.mismatch : frame && here.length > 0 && !samePoint(frame, item) ? c.otherFrame : '';
  const showHint = !verified && (shared > 1 || mismatch || moved);

  function changeName(zone: string) {
    if (disabled || item.zone === zone) return;
    onChange({ zone });
    onVerified(false);
  }

  function move({ x, y }: Point) {
    if (disabled || samePoint({ x, y }, item)) return;
    onChange({ x, y });
    onVerified(false);
  }

  return (
    <div className={s.place}>
      <div className={s.context}>
        <label htmlFor={inputId}>{t.zone}</label>
        <span>{[plan.building, plan.level].filter(Boolean).join(' · ')}</span>
      </div>
      <input id={inputId} data-testid="finding-zone" className={s.input} value={item.zone} maxLength={120}
        autoComplete="off" disabled={disabled} onChange={event => changeName(event.target.value)} placeholder={c.placeholder} />
      {choices.length > 0 && (
        <div className={s.names} role="group" aria-label={c.names}>
          {expanded && <input type="search" className={s.input} disabled={disabled} aria-label={c.search}
            placeholder={c.search} value={query} onChange={event => setQuery(event.target.value)} />}
          <div className={s.choices} data-open={expanded}>
            {shown.map(name => <button key={name} type="button" data-testid="finding-zone-choice"
              aria-pressed={key(name) === key(item.zone)} disabled={disabled}
              onClick={() => { changeName(name); setExpanded(false); setQuery(''); }}>{name}</button>)}
            {!shown.length && <span role="status">{c.empty}</span>}
          </div>
          {choices.length > 3 && <button className={s.more} type="button" disabled={disabled}
            aria-expanded={expanded} onClick={() => { setExpanded(!expanded); setQuery(''); }}>
            {expanded ? t.close : c.more + ' (' + choices.length + ')'}
          </button>}
        </div>
      )}
      <div className={s.mapTitle}>
        <strong>{c.pin}</strong>
        <button type="button" data-testid="finding-restore-point" disabled={!moved || disabled}
          onClick={() => origin && move(origin)}>
          {c.restore}
          {origin && <time>{clock(origin.at)}</time>}
        </button>
      </div>
      <PlanLocator language={language} planUrl={detail.planUrl} fileType={plan.fileType}
        value={item} origin={origin} readOnly={disabled} onChange={move} />
      <p className={s.help}>{c.help}</p>
      {detail.zones.length > 1 && (
        <div className={s.points} role="group" aria-label={c.recorded}>
          <strong>{c.recorded}</strong>
          <div className={s.track}>
            {detail.zones.map((zone, index) => {
              const name = zone.label || t.location + ' ' + (index + 1);
              return <button key={zone.at} type="button" disabled={disabled} data-testid="finding-recorded-point"
                aria-label={[c.move, clock(zone.at), name].join(' · ')}
                aria-current={here.length === 1 && here[0] === zone ? 'true' : undefined}
                onClick={() => move(zone)}>
                <time>{clock(zone.at)}</time>{name}
              </button>;
            })}
          </div>
        </div>
      )}
      {showHint && (
        <div id={inputId + '-hint'} role="status" className={s.hint} data-warning={Boolean(shared > 1 || mismatch)}>
          {shared > 1 && <p>{shared} {c.shared}</p>}
          {mismatch ? <p>{mismatch}</p> : moved && <p>{c.moved}</p>}
        </div>
      )}
      <label className={s.verify} data-checked={verified}>
        <input type="checkbox" data-testid="finding-point-check" checked={verified} disabled={disabled}
          aria-describedby={showHint ? inputId + '-hint' : undefined}
          onChange={event => onVerified(event.target.checked)} />
        {c.checked}
      </label>
    </div>
  );
}
