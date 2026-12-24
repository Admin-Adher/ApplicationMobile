import React, { useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Keyboard, ScrollView, Text, TextInput, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { C } from '../../constants/colors';
import type { Lang } from '../../lib/copilot/contracts';
import { previewPlanPage } from '../../lib/copilot/mobileService';
import { neighbours } from '../../lib/copilot/plan-connectivity';
import type { InkMark } from '../../lib/copilot/plan-ink-types';
import type { PlanAnalysis, Point } from '../../lib/copilot/plan-intelligence';
import { pinLabels, pinsForPage } from '../../lib/copilot/planPinView';
import type { ReaderHandle } from './CopilotReader';
import { Action, s } from './MobileControls';
import { PlanDrawing } from './MobilePlanPreview';
import type { MobileCopy } from './mobileCopy';

type Preview = Awaited<ReturnType<typeof previewPlanPage>>;
type Entry = (InkMark & { traced?: never }) | (Point & { id: string; code: string; traced: boolean; service?: never });
type Props = {
  actions: React.Ref<{ back(): void }>; owner: string; projectId: string; preview: Preview;
  lang: Lang; copy: MobileCopy; reader: React.RefObject<ReaderHandle | null>;
  header(title: string): React.ReactNode; exit(): void; onDenied(code: string): void;
};
const noop = () => {};
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f.]/g, '').toLowerCase()
  .replace(/×/g, 'x').replace(/[⌀∅]/g, 'ø').trim();
export const trialTitle = (lang: Lang) => lang === 'fr' ? 'Réseaux · Essai' : lang === 'es' ? 'Redes · Prueba' : 'Networks · Trial';

function label(name: string, lang: Lang) {
  const translations: Record<string, [string, string]> = {
    'Eau froide': ['Cold water', 'Agua fría'], 'Eau chaude': ['Hot water', 'Agua caliente'],
    'Bouclage ECS': ['Hot water return', 'Retorno de agua caliente'],
    'Eau chaude retour': ['Hot water return', 'Retorno de agua caliente'],
    'Eau glacée départ': ['Chilled water supply', 'Impulsión de agua helada'],
    'Eau glacée retour': ['Chilled water return', 'Retorno de agua helada'],
    'Eau refroidie secondaire aller': ['Secondary chilled water supply', 'Impulsión secundaria de agua helada'],
    'Eau refroidie secondaire retour': ['Secondary chilled water return', 'Retorno secundario de agua helada'],
    'Réseau incendie': ['Fire protection', 'Protección contra incendios'],
    'Raccord terminal': ['Terminal fitting', 'Conexión terminal'], Sprinkler: ['Sprinkler', 'Rociador'],
  };
  return lang === 'fr' ? name : translations[name]?.[lang === 'es' ? 1 : 0] ?? name;
}

// A fresh, component-local reading. Never pass these features to usePlanTools,
// questions, saved corrections or the comparison view.
export function MobileNetworkTrial({ actions, owner, projectId, preview, lang, copy, reader, header, exit, onDenied }: Props) {
  const { planId, page, pageCount, assetId } = preview;
  const { height } = useWindowDimensions();
  const t = (fr: string, en: string, es: string) => lang === 'es' ? es : lang === 'en' ? en : fr;
  const title = trialTitle(lang);
  const warning = t('Essai en lecture seule. Des sigles, tracés ou raccordements peuvent manquer ou être erronés. Vérifiez le PDF.',
    'Read-only trial. Labels, routes or connections may be missing or wrong. Check the PDF.',
    'Prueba de solo lectura. Pueden faltar siglas, trazados o conexiones o ser incorrectos. Comprueba el PDF.');
  const [reading, setReading] = useState<{ uri: string; sheet?: PlanAnalysis }>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState('');
  const [mark, setMark] = useState<Entry>();
  const [terminal, setTerminal] = useState<string>();
  const [zoom, setZoom] = useState(false);
  const denied = useRef(onDenied);
  denied.current = onDenied;
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    previewPlanPage(owner, { projectId, planId, page, lang }, controller, reader.current?.prepare,
      undefined, undefined, { assetId, pageCount }).then(result => {
      if (active) setReading({ uri: result.images[0], sheet: result.analysis });
    }, reason => {
      if (!active) return;
      const code = reason instanceof Error ? reason.message : 'NETWORK';
      if (code === 'SESSION' || code === 'FORBIDDEN') {
        denied.current(code);
      } else setError(code);
    });
    return () => { active = false; controller.abort(); };
  }, [owner, projectId, planId, page, lang, assetId, pageCount, reader, attempt]);

  useImperativeHandle(actions, () => ({ back() {
    Keyboard.dismiss();
    if (zoom) setZoom(false);
    else if (terminal) setTerminal(undefined);
    else if (mark) setMark(undefined);
    else exit();
  } }));
  const sheet = reading?.sheet;
  // Keep the original label separate from a code registered to a stroke.
  // Two printed codes on one segment are still two selectable locations.
  const marks = useMemo<Entry[]>(() => {
    if (!sheet) return [];
    const networks = sheet.features.filter(f => f.kind === 'network');
    const ids = new Set(networks.map(f => f.id));
    const ink = sheet.ink?.filter(m => ids.has(m.id)) ?? [];
    const linked = new Set(ink.map(m => m.id));
    return [...ink, ...networks.filter(f => !linked.has(f.id)).map(f => ({
      id: f.id, code: f.label, x: f.x, y: f.y, traced: (f.polygon?.length ?? 0) >= 2,
    }))];
  }, [sheet]);
  const origin = (entry: Entry) => entry.service
    ? t('Sigle relié au trait', 'Code linked to line', 'Sigla vinculada al trazado')
    : entry.traced ? t('Tracé proposé', 'Proposed route', 'Trazado propuesto')
    : t('Libellé du plan', 'Plan label', 'Etiqueta del plano');
  const caption = (entry: Entry) => entry.service ? entry.code + ' · ' + label(entry.service, lang) : entry.code;
  const selected = mark && sheet?.features.find(f => f.id === mark.id && f.kind === 'network');
  // For an existing traced duct without a registered code, show only the
  // explicit equipment connection recorded for that exact feature.
  const equipment = useMemo(() => {
    if (!sheet || !selected || (!mark?.service && !mark?.traced)) return [];
    return neighbours(sheet, sheet.features, selected, lang).filter(({ item, link }) =>
      item.kind === 'equipment' && link.type === 'equipment' &&
      (mark.service || (link.from === selected.id && link.to === item.id)));
  }, [sheet, selected, mark, lang]);
  const chosen = equipment.find(row => row.item.id === terminal);
  const position = (p: Point) => 'x ' + p.x.toLocaleString(lang, { maximumFractionDigits: 2 }) +
    ' % · y ' + p.y.toLocaleString(lang, { maximumFractionDigits: 2 }) + ' %';
  const notice = <Text style={s.warning} accessibilityRole="alert">{warning}</Text>;
  const heading = header(title + ' · ' + copy.page + ' ' + page);
  if (error || !reading) return <>{heading}
    <ScrollView contentContainerStyle={[s.centered, { gap: 12 }]}>
      {notice}
      {error ? <>
        <Text style={s.warning} accessibilityRole="alert">{error === 'CONFLICT'
          ? t('Le plan a changé. Rouvrez la page.', 'The plan changed. Reopen this page.', 'El plano cambió. Vuelve a abrir la página.')
          : copy.errors[error] || copy.errors.INPUT}</Text>
        {error !== 'CONFLICT' && <Action icon="reload" title={copy.retry} onPress={() => {
          setError(''); setMark(undefined); setTerminal(undefined); setZoom(false);
          setReading(undefined); setAttempt(n => n + 1);
        }} />}
      </> : <>
        <ActivityIndicator color={C.primary} />
        <Text style={s.sub}>{t('Relecture de la page…', 'Reading the page again…', 'Volviendo a leer la página…')}</Text>
      </>}
    </ScrollView>
  </>;

  if (mark && selected) {
    const drawing = <PlanDrawing key={terminal || mark.id} copy={copy} uri={reading.uri}
      marker={chosen?.item ?? mark} feature={selected} label={mark.code} page={page} count={pageCount}
      connections={chosen ? [chosen] : equipment} expanded={zoom ? 'marker' : undefined}
      layer={pinsForPage(undefined, page, pageCount)} labels={pinLabels(lang)} hidden locked={false}
      focusPin={noop} closePin={noop} canAsk={false} toggle={noop} list={noop} ask={noop}
      select={noop} onLoad={noop} onError={() => setError('INPUT')} expand={() => setZoom(true)} />;
    const subtitle = caption(mark);
    if (zoom) return <>{header(title + ' · ' + mark.code)}
      <Text style={[s.warning, { paddingHorizontal: 10 }]}>{t('Tracé incomplet ou erroné possible.', 'Route may be incomplete or wrong.', 'El trazado puede ser incompleto o incorrecto.')}</Text>
      {drawing}</>;
    return <>{heading}
      <ScrollView key={terminal || mark.id} contentContainerStyle={[s.centered, { gap: 10 }]}>
        {notice}
        <Text style={s.heading}>{subtitle}</Text>
        <Text style={s.sub}>{origin(mark)} · {position(mark)}</Text>
        <View style={{ height: Math.max(165, Math.min(350, height * .37)) }}>{drawing}</View>
        <Action title={copy.enlarge} icon="expand-outline" onPress={() => setZoom(true)} />
        {chosen ? <>
          <Text style={s.strong}>{t('Équipement proposé', 'Possible equipment', 'Posible equipo')} · {label(chosen.item.label, lang)}</Text>
          <Text style={s.sub}>{position(chosen.item)}</Text>
        </> : equipment.length ? <>
          <Text style={s.strong}>{t('Équipements à vérifier', 'Equipment to check', 'Equipos por verificar')} · {equipment.length}</Text>
          {equipment.map(({ item }) => <TouchableOpacity key={item.id} accessibilityRole="button"
            style={[s.item, s.border]} onPress={() => setTerminal(item.id)}>
            <View style={s.grow}><Text style={s.strong}>{label(item.label, lang)}</Text><Text style={s.sub}>{position(item)}</Text></View>
            <Ionicons name="locate-outline" size={20} color={C.primary} />
          </TouchableOpacity>)}
        </> : <Text style={s.sub}>{mark.service || mark.traced
          ? t('Aucun raccordement proposé vers un équipement.', 'No equipment connection proposed.', 'No se propone ninguna conexión con un equipo.')
          : t('Libellé seul. Aucun lien établi avec une conduite ou un équipement.', 'Label only. No link to a line or equipment established.', 'Solo se localizó la etiqueta. No se estableció ningún vínculo con una línea o equipo.')}</Text>}
      </ScrollView>
    </>;
  }
  const query = fold(search);
  const rows = marks.filter(m => !query || fold(caption(m) + ' ' + origin(m)).includes(query));
  const placeholder = t('Filtrer par sigle ou réseau', 'Filter by code or network', 'Filtrar por sigla o red');
  return <>{heading}
    <FlatList style={s.grow} data={rows} keyExtractor={(item, i) => item.id + ':' + i}
      keyboardShouldPersistTaps="handled" contentContainerStyle={s.centered}
      ListHeaderComponent={<View style={{ gap: 10, marginBottom: 8 }}>
        {notice}
        <Text style={s.strong}>{t('Repères à vérifier', 'Markers to check', 'Referencias por verificar')} · {rows.length}</Text>
        {!!marks.length && <TextInput value={search} onChangeText={setSearch} style={s.input} autoCorrect={false}
          placeholder={placeholder} placeholderTextColor={C.textSub} accessibilityLabel={placeholder} />}
      </View>}
      ListEmptyComponent={<Text style={s.sub}>{marks.length ? copy.noResults :
        t('Aucun sigle ni libellé de réseau repéré sur cette page.', 'No network codes or labels found on this page.', 'No se encontraron siglas ni etiquetas de red en esta página.')}</Text>}
      renderItem={({ item }) => <TouchableOpacity accessibilityRole="button" style={[s.item, s.border]}
        onPress={() => { Keyboard.dismiss(); setMark(item); }}>
        <View style={s.grow}>
          <Text style={s.strong}>{caption(item)}</Text>
          <Text style={s.sub}>{origin(item)} · {position(item)}</Text>
        </View>
        <Ionicons name="locate-outline" size={20} color={C.primary} />
      </TouchableOpacity>} />
  </>;
}
