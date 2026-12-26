import { comparisonRead } from '../../lib/copilot/comparison-read';
import { comparisonRows, featureCounts, featureGroup, planListWindow } from '../../lib/copilot/planListWindow';
import { nativeSyncV2 } from '../../lib/nativeSyncV2';
import { beginPlanChoice, observePlanChoice } from '../../lib/planReadPriority';
import { neighbours } from '../../lib/copilot/plan-connectivity';
import { technicalHint } from '../../lib/copilot/plan-technical-network';
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, AppState, FlatList, Image, Keyboard, ScrollView, Text, TextInput, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { randomUUID } from 'expo-crypto';
import { C } from '../../constants/colors';
import type { Choice, Lang, PlanPin } from '../../lib/copilot/contracts';
import { withInitialReviews } from '../../lib/copilot/plan-initial-reviews';
import { planMemoryRequest, previewPlanPage, type ReaderPage } from '../../lib/copilot/mobileService';
import { axisKey, matchesAxisLabel, planFeatureView } from '../../lib/copilot/plan-axis-view';
import { comparePlans, featureName, matchesPlanFeature, roomTranslation, type FeatureKind, type LocatedFeature, type PlanFeature, type PlanReview, type Point } from '../../lib/copilot/plan-intelligence';
import { usePlanTools } from '../../lib/copilot/usePlanTools';
import { pinLabels, pinsForPage } from '../../lib/copilot/planPinView';
import type { ReaderHandle } from './CopilotReader';
import { Action, Options, s } from './MobileControls';
import { PageChooser, PlanDrawing } from './MobilePlanPreview';
import { MobilePinRooms, PinRoomAction } from './MobilePinRooms';
import { MobileNetworkTrial, trialTitle } from './MobileNetworkTrial';
import type { MobileCopy } from './mobileCopy';

export function planLabels(lang: Lang) {
  const t = (fr: string, en: string, es: string) => lang === 'es' ? es : lang === 'en' ? en : fr;
  return {
    zone: t('Zone à vérifier', 'Area to check', 'Zona por verificar'),
    learned: t('D’après vos exemples · À vérifier', 'Based on your examples · To check', 'Según tus ejemplos · Por verificar'),
    teach: (name: string) => t('Utiliser « ' + name + ' » comme exemple sur mes autres plans de ce chantier',
      'Use “' + name + '” as an example on my other plans for this project',
      'Usar «' + name + '» como ejemplo en mis otros planos de esta obra'),
    exampleHint: t('Pour en faire un exemple, tracez la pièce et nommez-la Chambre, WC, Bureau…',
      'To use this room as an example, draw its outline and name it Bedroom, Toilet, Office…',
      'Para usarla como ejemplo, traza la estancia y llámala Dormitorio, Inodoro, Oficina…'),
    removeExample: t('Pour retirer cet exemple, décochez la case et enregistrez.',
      'To remove this example, clear the checkbox and save.',
      'Para retirar este ejemplo, desmarca la casilla y guarda los cambios.'),
    ineligible: t('Cette modification retirera l’exemple.', 'This change will remove the example.',
      'Este cambio retirará el ejemplo.'),
    inferredUse: t('Usage supposé', 'Inferred use', 'Uso supuesto'),
    pointOnly: t('Équipement repéré. Les limites de la pièce restent à tracer.',
      'Fixture located. The room still needs an outline.',
      'Equipamiento localizado. Falta trazar los límites de la estancia.'),
    nameZone: t('Nommer la zone', 'Name this area', 'Nombrar la zona'),
    axis: t('Axe', 'Grid line', 'Eje'),
    axes: t('Axes', 'Grid lines', 'Ejes'),
    noAxes: t('Hors axes', 'Except grid lines', 'Sin ejes'),
    axisEnd: t('Extrémité', 'Endpoint', 'Extremo'),
    axisPair: t('Deux extrémités', 'Two endpoints', 'Dos extremos'),
    endHint: t('Choisissez le repère à consulter ou à modifier.', 'Choose a marker to view or edit.', 'Elija la referencia que desea consultar o editar.'),
    printedAxes: t('Les axes imprimés restent visibles sur le plan.', 'Printed grid lines remain visible on the plan.', 'Los ejes impresos permanecen visibles en el plano.'),
    onlyAxes: t('Consultez les repères dans « Axes ».', 'Open Grid lines to see the markers.', 'Consulte las referencias en « Ejes ».'),
    compareGrid: t('Les axes sont exclus de la comparaison.', 'Grid lines are excluded from this comparison.', 'Los ejes se excluyen de la comparación.'),
    projected: t('Calage sur le plan', 'Projected from sheet', 'Proyección del plano'),
    caution: t('Contour indicatif. Vérifiez les limites avant de valider.', 'Approximate outline. Check the boundaries before confirming.', 'Contorno aproximado. Comprueba los límites antes de confirmar.'),
    explore: t('Explorer et comparer', 'Explore and compare', 'Explorar y comparar'),
    anchored: t('Sources localisées sur le plan', 'Sources located on the plan', 'Fuentes localizadas en el plano'),
    ambiguous: t('Plusieurs réponses possibles', 'Multiple possible matches', 'Varias coincidencias posibles'),
    review: t('Réponse à vérifier', 'Check this answer', 'Respuesta por verificar'),
    elements: t('Éléments', 'Elements', 'Elementos'),
    compare: t('Comparer', 'Compare', 'Comparar'),
    common: t('En commun', 'In common', 'En común'),
    removed: t('Uniquement sur A', 'Only on A', 'Solo en A'),
    added: t('Uniquement sur B', 'Only on B', 'Solo en B'),
    moved: t('Position différente', 'Different position', 'Posición distinta'),
    compareHint: t('Comparaison des éléments repérés, en coordonnées relatives. Vérifiez le cadrage et l’échelle.',
      'Compares detected items in relative coordinates. Check framing and scale.',
      'Compara elementos detectados en coordenadas relativas. Revise el encuadre y la escala.'),
    none: t('Aucun élément repéré automatiquement sur cette page.', 'No items detected on this page.', 'Sin elementos detectados en esta página.'),
    partial: t('Lecture partielle de la page.', 'Partial page analysis.', 'Lectura parcial de la página.'),
    calibrated: t('Mesures estimées selon l’étalonnage du plan.', 'Measurements estimated from plan calibration.', 'Medidas estimadas según la calibración del plano.'),
    scale: t('Étalonnez le plan dans le suivi de travaux pour obtenir les mesures.', 'Calibrate the plan in work tracking for measurements.', 'Calibre el plano en el seguimiento de obra para obtener las medidas.'),
    add: t('Ajouter', 'Add', 'Añadir'),
    undo: t('Annuler la dernière modification', 'Undo last change', 'Deshacer el último cambio'),
    all: t('Tous', 'All', 'Todos'),
    valid: t('Validé', 'Confirmed', 'Validado'),
    confirm: t('Valider', 'Confirm', 'Validar'),
    correct: t('Corriger', 'Correct', 'Corregir'),
    reject: t('Ignorer', 'Ignore', 'Ignorar'),
    label: t('Nom de l’élément', 'Element name', 'Nombre del elemento'),
    ask: t('Expliquer cet élément', 'Explain this element', 'Explicar este elemento'),
    trace: t('Tracer sur le plan', 'Draw on plan', 'Trazar en el plano'),
    points: t('points', 'points', 'puntos'),
    point: t('Poser le point', 'Place point', 'Colocar punto'),
    undoPoint: t('Retirer le dernier point', 'Remove last point', 'Quitar el último punto'),
    finish: t('Terminer le tracé', 'Finish path', 'Finalizar trazado'),
    position: t('Placer sur le plan', 'Place on plan', 'Colocar en el plano'),
    guide: t('Déplacez le plan sous le viseur', 'Move the plan under the crosshair', 'Mueva el plano bajo la mira'),
    apply: t('Choisir cette position', 'Use this position', 'Usar esta posición'),
    save: t('Enregistrer', 'Save', 'Guardar'),
    shared: t('Vos corrections restent personnelles et sont utilisées pour vos prochaines questions sur cette page.',
      'Your corrections are private and will be used for your next questions on this page.',
      'Tus correcciones son privadas y se usarán para tus próximas preguntas sobre esta página.'),
    conflict: t('Cette page a changé. Rechargez les éléments.', 'This page changed. Reload the elements.', 'Esta página cambió. Vuelva a cargar los elementos.'),
    saved: t('Modification enregistrée', 'Change saved', 'Cambio guardado'),
  };
}

export type PlanToolActions = { back(): void };
type Preview = Awaited<ReturnType<typeof previewPlanPage>>;
type Props = {
  tools: ReturnType<typeof usePageTools>; actions: React.Ref<PlanToolActions>; reader: React.RefObject<ReaderHandle | null>;
  online: boolean; preview: Preview; plans: Choice[]; projectId: string; owner: string; lang: Lang; copy: MobileCopy;
  pins: PlanPin[]; canEdit: boolean; exit(): void; focusPin(pin: PlanPin): void;
  ask?(question: string): void; onDenied(code: string): void; onChanged(): void;
};
const kinds: FeatureKind[] = ['room', 'equipment', 'network', 'symbol', 'note', 'label'];
const noop = () => {};
const fold = (str: string) => str.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const empty: PlanFeature = { id: 'undo', label: '—', kind: 'label', x: 50, y: 50 };

// A review update can replace the caption, counts and differences without
// touching either large image. A different authorized URI always redraws.
const ComparisonImage = React.memo(function ComparisonImage({uri}: {uri: string}) {
  return <Image source={{ uri }} fadeDuration={0} resizeMode="contain" style={{ width: '100%', height: 170 }} />;
});

const FeatureRow = React.memo(function FeatureRow({item, describe, pick}: {
  item: LocatedFeature; describe(f: LocatedFeature): string; pick(id: string): void;
}) {
  return <TouchableOpacity style={[s.item, s.border]} accessibilityRole="button"
    onPress={() => pick(item.id)}>
    <View style={s.grow}><Text style={s.strong}>{item.label}</Text><Text style={s.sub}>{describe(item)}</Text></View>
    <Ionicons name="locate-outline" size={20} color={C.primary} />
  </TouchableOpacity>;
});

// The scope stays identical when extraction completes. Keep the read
// in flight, then calculate features from the validated page and pins.
export function usePageTools({ owner, projectId, lang }: {owner:string; projectId:string; lang:Lang},
  page?: Preview, early?: ReaderPage, mode?: 'comparison') {
  const target = page ?? early;
  const scope = useMemo(() => target && ({ projectId, lang, page: target.page, planId: target.planId, assetId: target.assetId }),
    [target, projectId, lang]);
  const pins = useMemo(() => page && !mode ? pinsForPage(page.layer, page.page, page.pageCount).items : [], [page,mode]);
  const initial = target?.initial;
  const request = useMemo(() => withInitialReviews(owner,initial,planMemoryRequest(owner)), [owner, initial]);
  const tools=usePlanTools(scope, page?.analysis, pins, request, React, mode);
  // Keep the already indexed list on this mounted sheet. B only needs
  // reviewed features, never the interactive lists or pin assignments.
  const view=useMemo(() => {
    if (!page || mode) return;
    const {main,axes}=planFeatureView([...tools.features,...(tools.suggestions ?? [])]);
    main.sort((a,b)=>Number(!!b.confirmed)-Number(!!a.confirmed) || kinds.indexOf(a.kind)-kinds.indexOf(b.kind));
    const available=[...main,...axes];
    return {main,axes,available,counts:featureCounts(available)};
  }, [page,mode,tools.features,tools.suggestions]);
  return {...tools,view};
}

// A comparison uses only the authorized file preview and its saved reviews.
export function MobilePlanTools(props: Props) {
  const { preview, plans, lang, copy, pins, owner, projectId, reader, canEdit } = props;
  const labels = useMemo(() => planLabels(lang), [lang]);
  const pinText = useMemo(() => pinLabels(lang), [lang]);
  const { width, height } = useWindowDimensions();
  const { tools } = props;
  const [picked, setPicked] = useState('');
  const [draft, setDraft] = useState<PlanFeature>();
  const [placed, setPlaced] = useState(false);
  const [trace, setTrace] = useState<Point[]>();
  const [map, setMap] = useState(false);
  const [query, setQuery] = useState('');
  const [requestedFilter, setFilter] = useState<FeatureKind | 'zone' | 'axis'>();
  const [saved, setSaved] = useState(false);
  const [pinMode, setPinMode] = useState(false);
  const pinActions = React.useRef<PlanToolActions>(null);
  const trialActions = React.useRef<PlanToolActions>(null);
  const [trial, setTrial] = useState<string>();
  const scope = JSON.stringify([owner, projectId, preview.planId, preview.assetId, preview.page, preview.pageCount, lang]);
  useEffect(() => { if (trial && trial !== scope) setTrial(undefined); }, [scope, trial]);
  const [comparing, setComparing] = useState(false);
  const [other, setOther] = useState<{ planId: string; page: number }>();
  const [second, setSecond] = useState<Preview>();
  const [failure, setFailure] = useState('');
  const [pages, setPages] = useState(false);
  const comparingNow = comparing && !second && !failure;
  useEffect(() => !nativeSyncV2 && comparingNow ? beginPlanChoice() : undefined, [comparingNow]);
  useEffect(() => {
    if (!nativeSyncV2 || !comparingNow || other || !props.online) return;
    return observePlanChoice(onState => AppState.addEventListener('change', onState), true);
  }, [comparingNow, other, props.online]);
  const [focus, setFocus] = useState<{ page: Preview; feature: PlanFeature }>();
  const [early, setEarly] = useState<ReaderPage>();
  const right = usePageTools(props, second, early, 'comparison');
  const {main,axes,available}=tools.view ?? {main:[],axes:[],available:[]};
  const filter=requestedFilter==='axis' && !axes.length ? undefined : requestedFilter;
  const [end,setEnd]=useState<number>();
  const item = available.find(f => f.id === picked);
  const ends=item?.axisEnds;
  const endpoint=end===undefined ? undefined : ends?.[end];
  const candidates=endpoint && item && tools.features.filter(f=>f.axis && f.x===endpoint.x && f.y===endpoint.y &&
    axisKey(f.label)===axisKey(item.label));
  const raw=candidates && candidates.length===1 ? candidates[0] : undefined;
  const canReview=!ends || !!raw;
  const selected=raw && item ? {...raw,axisEnds:ends} : item;
  const feature = draft ?? selected;
  const connections=useMemo(()=>draft?[]:neighbours(preview.analysis,tools.features,selected,lang),
    [draft,preview.analysis,tools.features,selected,lang]);
  const example = draft?.kind === 'room' && tools.exampleName?.(draft);
  const min = feature?.kind === 'room' ? 3 : 2;
  const locked = !tools.ready || tools.busy || !!tools.error;
  const options = useMemo(() => plans.filter(p => p.id !== preview.planId), [plans,preview.planId]);
  const diff = useMemo(() => second && tools.ready && right.ready
    ? comparePlans(tools.features, right.features) : undefined,
    [tools.features, tools.ready, right.features, right.ready, second]);
  const emptySide = useMemo(() => !second || !tools.features.some(f=>!f.axis) ||
    !right.features.some(f=>!f.axis), [second, tools.features, right.features]);
  const differences = useMemo(() => comparisonRows(diff, emptySide, labels), [diff, emptySide, labels]);
  const denied = React.useRef(props.onDenied);
  denied.current = props.onDenied;
  useEffect(() => {
    if (right.error==='SESSION' || right.error==='FORBIDDEN') denied.current(right.error);
  }, [right.error]);

  const waitingForNetwork = !props.online && !second;
  const selectedRead = useMemo(() => comparisonRead<NonNullable<typeof other>>((other,controller,live) => {
    setFailure('');
    setEarly(undefined);
    previewPlanPage(owner, { projectId, lang, ...other }, controller, reader, undefined, undefined, undefined,
      page => { if (!controller.signal.aborted) setEarly(page); },'comparison').then(result => {
      if (!controller.signal.aborted) setSecond(result);
    }, reason => {
      // The deadline also aborts its controller. Only a discarded
      // selection should ignore the rejection and leave without feedback.
      if (!live()) return;
      setEarly(undefined);
      const code = reason instanceof Error ? reason.message : 'NETWORK';
      if (code === 'SESSION' || code === 'FORBIDDEN') denied.current(code);
      else setFailure(copy.errors[code] || copy.errors.INPUT);
    });
  }), [scope,owner,projectId,lang,reader,copy]);
  React.useLayoutEffect(() => () => selectedRead.cancel(), [selectedRead]);
  React.useLayoutEffect(() => {
    if (!other || waitingForNetwork) {
      selectedRead.cancel();
      return;
    }
    selectedRead.begin(other);
  }, [other,selectedRead,waitingForNetwork]);

  function compare(value?: typeof other) {
    // Start the authenticated request at the tap, before committing the new
    // list and closing the keyboard. An offline choice starts on reconnect.
    selectedRead.cancel();
    setOther(value);
    setEarly(undefined);
    setSecond(undefined);
    setPages(false);
    setFailure('');
    if (value && props.online && process.env.EXPO_PUBLIC_PLAN_READER_V2 === '1') selectedRead.begin(value);
  }
  function back() {
    Keyboard.dismiss();
    if (trial === scope) trialActions.current?.back();
    else if (pinMode) pinActions.current?.back();
    else if (focus) setFocus(undefined);
    else if (pages) setPages(false);
    else if (other) compare();
    else if (comparing) setComparing(false);
    else if (map) { setMap(false); setTrace(undefined); }
    else if (draft) setDraft(undefined);
    else if (picked) setPicked('');
    else props.exit();
  }
  React.useImperativeHandle(props.actions, () => ({ back }));

  async function save(action: PlanReview['action']) {
    if (locked || !canEdit || (action!=='undo' && !canReview)) return false;
    const source = action === 'undo' ? empty : feature;
    if (!source) return false;
    const { id, kind, label, x, y, polygon } = source;
    if (!await tools.save({ action, feature: {
      id, label: label.trim(), kind, x, y, polygon,
      ...(source.teach && (action === 'add' || action === 'correct') ? { teach: true } : {}),
    } })) return false;
    props.onChanged();
    setPicked('');
    setDraft(undefined);
    setMap(false);
    if(action==='reject' && filter==='axis' && axes.length===1 && !ends) { setFilter(undefined); setQuery(''); }
    setSaved(!pinMode);
    if (action === 'add' || action === 'correct') {
      setQuery('');
      setFilter(action==='correct' && selected?.axis && source.kind==='symbol' ? 'axis' : undefined);
    }
    return true;
  }
  const description = React.useCallback((f: LocatedFeature) => {
    const format = (n: number) => n.toLocaleString(lang, { maximumFractionDigits: 2 });
    return [f.learned ? labels.learned : f.candidate ? (f.inferred ? labels.inferredUse : labels.zone) : f.axis ? labels.axis : featureName(f.kind, lang), roomTranslation(f, lang),
      f.axis && (f.axisEnds?.length===2 ? labels.axisPair : 'x '+format(f.x)+' % · y '+format(f.y)+' %'),
      f.candidate && !f.reference && 'x ' + Math.round(f.x) + ' % · y ' + Math.round(f.y) + ' %',
      f.reference && !f.candidate && labels.projected + ' ' + f.reference, f.room, f.confirmed && labels.valid,
      f.area != null && '≈ ' + format(f.area) + ' m²', f.length != null && '≈ ' + format(f.length) + ' m',
      !!f.pins.length && pinText.count(f.pins.length)].filter(Boolean).join(' · ');
  }, [labels, lang, pinText]);
  const pickFeature = React.useCallback((id: string) => {
    Keyboard.dismiss(); setSaved(false); setEnd(undefined); setPicked(id);
  }, []);
  function header(title: string) {
    return <View style={[s.wrap, { paddingHorizontal: 10, paddingVertical: 3 }]}>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={copy.back} style={s.action} onPress={back}>
        <Ionicons name="arrow-back" size={20} color={C.primary} />
      </TouchableOpacity>
      <Text style={[s.strong, s.grow]} numberOfLines={2} accessibilityRole="header">{title}</Text>
    </View>;
  }
  function status(api: typeof tools) {
    if (api.error) return <>
      <Text style={s.warning} accessibilityRole="alert">{api.error === 'CONFLICT' ? labels.conflict : copy.errors[api.error] || copy.errors.NETWORK}</Text>
      <Action icon="reload" title={copy.retry} onPress={() => {
        setDraft(undefined); setPicked(''); api.reload();
      }} />
    </>;
    return (!api.ready || api.busy) && <ActivityIndicator color={C.primary} />;
  }
  function drawing(page: Preview, item: PlanFeature, full: boolean, placing = false) {
    return <PlanDrawing key={page.planId + ':' + item.id + (full ? ':zoom' : '')} uri={page.images[0]} page={page.page}
      marker={item} label={item.label} feature={item} count={page.pageCount}
      connections={page===preview&&item.id===selected?.id&&!placing?connections:undefined} copy={copy} hidden
      layer={pinsForPage(undefined, page.page, page.pageCount)} labels={pinText}
      focusPin={noop} closePin={noop} canAsk={false} toggle={noop} list={noop} ask={noop} locked={false}
      select={noop} onLoad={noop} onError={() => setFailure(copy.errors.INPUT)}
      expanded={full ? 'marker' : undefined} expand={() => setMap(true)}
      locator={placing ? { title: trace ? labels.point : labels.apply,
        trace: trace && { points: trace, undo: labels.undoPoint, finish: labels.finish,
          ready: trace.length >= min,
          remove: () => setTrace(trace.slice(0, -1)),
          done() {
            const center = trace.reduce((p, v) => ({ x: p.x + v.x / trace.length, y: p.y + v.y / trace.length }), { x: 0, y: 0 });
            setDraft({ ...item, ...center, polygon: trace });
            setPlaced(true);
            setTrace(undefined);
            setMap(false);
          },
        },
        apply(point) {
          if (trace) { setTrace([...trace, point]); return; }
          setDraft({ ...item, ...point, polygon: undefined });
          setPlaced(true);
          setMap(false);
        },
      } : undefined} />;
  }
  function chips(active: FeatureKind | 'zone' | 'axis' | undefined, change: (value: FeatureKind) => void, editing = false) {
    return <View style={s.wrap}>
      {!editing && <Action title={axes.length ? labels.noAxes + ' · ' + main.length : labels.all} icon="apps-outline" primary={!active} onPress={() => {if(active==='axis')setQuery('');setFilter(undefined);}} />}
      {!editing && (['zone','axis'] as const).map(key => {
        const total = tools.view?.counts.get(key) ?? 0;
        if (!total) return null;
        return <Action key={key} title={(key === 'axis' ? labels.axes : labels.zone) + ' · ' + total}
          primary={active === key} icon={key === 'axis' ? 'grid-outline' : 'scan-outline'}
          onPress={() => {if(active==='axis'||key==='axis')setQuery('');setFilter(active === key ? undefined : key);}} />;
      })}
      {kinds.map(kind => {
        const total = tools.view?.counts.get(kind) ?? 0;
        if (!editing && !total) return null;
        return <TouchableOpacity key={kind} accessibilityRole="button" accessibilityState={{ selected: active === kind }}
          style={[s.action, active === kind && s.primary]} onPress={() => change(kind)}>
          <Text style={[s.strong, active === kind && s.white]}>
            {featureName(kind, lang)}{editing ? '' : ' · ' + total}
          </Text>
        </TouchableOpacity>;
      })}
    </View>;
  }

  if (trial === scope) return <MobileNetworkTrial key={scope} actions={trialActions}
    owner={owner} projectId={projectId} preview={preview} lang={lang} copy={copy} reader={reader}
    header={header} exit={() => setTrial(undefined)} onDenied={props.onDenied} />;
  if (pinMode) return <MobilePinRooms key={preview.planId + ':' + preview.page} actions={pinActions}
    tools={tools} header={header} status={status(tools)} labels={labels} copy={copy} lang={lang}
    uri={preview.images[0]} page={preview.page} count={preview.pageCount} canEdit={canEdit}
    undo={() => save('undo')} exit={() => setPinMode(false)} onChanged={props.onChanged} />;
  if (focus) return <>{header(focus.feature.label)}{drawing(focus.page, focus.feature, true)}</>;
  if (pages && second) return <PageChooser copy={copy} page={second.page} count={second.pageCount}
    choose={page => page === second.page ? setPages(false) : compare({ planId: second.planId, page })} />;
  if (comparing && !other) return <>{header(labels.compare)}
    <Options planPicker copy={copy} options={options} selected="" pick={planId => { compare({ planId, page: 1 }); Keyboard.dismiss(); }} />
  </>;
  if (other) {
    const view = (letter: string, page: Preview) => <View style={width >= 630 ? s.grow : undefined}>
      <Text style={s.strong}>{letter} · {plans.find(p => p.id === page.planId)?.label} · {copy.page} {page.page}</Text>
      <ComparisonImage uri={page.images[0]} />
    </View>;
    const locate = (page: Preview, item: PlanFeature, prefix: string) => <TouchableOpacity accessibilityRole="button"
      style={[s.item, s.border]} key={prefix + item.id} onPress={() => setFocus({ page, feature: item })}>
      <Ionicons name="locate-outline" size={20} color={C.primary} />
      <Text style={[s.strong, s.grow]}>{prefix} · {item.label}</Text>
    </TouchableOpacity>;
    if (failure || waitingForNetwork || (!second && !nativeSyncV2)) return <>{header(labels.compare)}
      <ScrollView contentContainerStyle={[s.centered, { gap: 10 }]}>
        {waitingForNetwork ? <Text style={s.warning}>{copy.plan.reconnect}</Text> :
          failure ? <><Text style={s.warning}>{failure}</Text>
          <Action icon="reload" title={copy.retry} onPress={() => compare({ ...other })} /></> :
          <ActivityIndicator color={C.primary} />}
      </ScrollView>
    </>;
    // Mount the native list during the selected request. Its empty header
    // contains only a spinner until the validated second page arrives.
    return <>{header(labels.compare)}
      <FlatList style={s.grow} contentContainerStyle={[s.centered, { gap: 10 }]} data={differences}
        {...planListWindow} keyExtractor={row => row.key}
        ListHeaderComponent={!second ? <ActivityIndicator color={C.primary} /> : <View style={{gap:10}}>
          <View style={width >= 630 && { flexDirection: 'row', gap: 8 }}>{view('A', preview)}{view('B', second)}</View>
          {second.pageCount > 1 && <Action title={'B · ' + copy.plan.select} icon="documents-outline" onPress={() => setPages(true)} />}
          <Text style={s.sub}>{labels.compareHint}</Text>
          {status(tools)}{status(right)}
          {(preview.analysis?.partial || second.analysis?.partial) && <Text style={s.warning}>{labels.partial}</Text>}
          {(axes.length>0 || right.features.some(f=>f.axis)) && <Text style={s.sub}>{labels.compareGrid}</Text>}
          {diff && (emptySide ? <Text style={s.warning}>{labels.none}</Text> : <Text style={s.heading}>{labels.common} · {diff.common}</Text>)}
        </View>}
        renderItem={({item:row}) => !second ? null : 'title' in row ? <Text style={s.strong}>{row.title}</Text>
          : 'from' in row ? <View>{locate(preview,row.from,'A')}{locate(second,row.to,'B')}</View>
          : locate(row.side==='A' ? preview : second,row.item,row.side)} />
    </>;
  }

  if (feature && map) return <>{header(trace ? labels.guide + ' · ' + trace.length +
    (trace.length < min ? ' / ' + min : '') + ' ' + labels.points : draft ? labels.guide : feature.label)}{drawing(preview, feature, true, !!draft)}</>;
  if (feature) return <>{header(draft ? (selected ? labels.correct : labels.add) : feature.label)}
    <ScrollView key={draft ? 'edit' : 'detail:'+feature.id} keyboardShouldPersistTaps="handled" contentContainerStyle={[s.centered, { gap: 10 }]}>
      <View style={{ height: Math.max(130, Math.min(290, height * .32)) }}>{drawing(preview, feature, false)}</View>
      {status(tools)}
      {!!failure && <Text style={s.warning}>{failure}</Text>}
      {draft ? <>
        <Action title={labels.position} icon="locate-outline" primary={!placed} onPress={() => { Keyboard.dismiss(); setMap(true); }} />
        <TextInput value={draft.label} maxLength={140} placeholder={labels.label} placeholderTextColor={C.textSub}
          accessibilityLabel={labels.label} style={s.input} onChangeText={label => setDraft({ ...draft, label })} />
        {chips(draft.kind, kind => setDraft({ ...draft, kind, polygon: kind === draft.kind ? draft.polygon : undefined }), true)}
        {(draft.kind === 'room' || draft.kind === 'network') && <Action title={labels.trace} icon="git-network-outline"
          onPress={() => { Keyboard.dismiss(); setTrace([]); setMap(true); }} />}
        {example ? <>
          <TouchableOpacity accessibilityRole="checkbox" aria-checked={!!draft.teach} accessibilityLabel={labels.teach(example)}
            accessibilityState={{ checked: !!draft.teach, disabled: locked }} disabled={locked}
            style={[s.item, { paddingVertical: 5 }]}
            onPress={() => setDraft({ ...draft, teach: draft.teach ? undefined : true })}>
            <View style={{ width: 22, height: 22, borderWidth: 2, borderRadius: 5, borderColor: C.primary,
              alignItems: 'center', justifyContent: 'center', backgroundColor: draft.teach ? C.primary : 'transparent' }}>
              {draft.teach && <Text style={{ color: 'white', fontSize: 15, lineHeight: 18 }}>✓</Text>}
            </View>
            <Text style={[s.strong, s.grow]}>{labels.teach(example)}</Text>
          </TouchableOpacity>
          {selected?.teach && <Text style={s.sub}>{labels.removeExample}</Text>}
        </> : <>
          {draft.kind === 'room' && tools.exampleName && <Text style={s.sub}>{labels.exampleHint}</Text>}
          {selected?.teach && <Text style={s.warning}>{labels.ineligible}</Text>}
        </>}
        <Text style={s.sub}>{labels.shared}</Text>
        <Action icon="checkmark" title={labels.save} primary disabled={locked || !draft.label.trim() || !placed}
          onPress={() => void save(selected ? 'correct' : 'add')} />
      </> : selected && <>
        <Text style={s.heading} selectable>{selected.label}</Text>
        <Text style={s.sub}>{description(selected)}</Text>
        {technicalHint(selected,lang) && <Text style={s.sub}>{technicalHint(selected,lang)}</Text>}
        {!!connections.length && <>
          <Text style={s.strong}>{lang==='fr'?'Liaisons à vérifier':lang==='es'?'Conexiones por verificar':'Connections to check'}</Text>
          {connections.map(({item,caption})=><TouchableOpacity key={item.id} accessibilityRole="button"
            style={[s.item,s.border]} disabled={tools.busy} onPress={()=>{setSaved(false);setPicked(item.id);setEnd(undefined);}}>
            <Text style={[s.strong,s.grow]}>{caption} ›</Text>
          </TouchableOpacity>)}
        </>}
        {ends?.length===2 && <>
          <Text style={s.sub}>{labels.endHint}</Text>
          <View style={s.wrap}>
            {ends.map((_,i)=><Action key={i} title={labels.axisEnd+' '+(i+1)} primary={end===i}
              icon="locate-outline" onPress={()=>{setEnd(i);setMap(true);}}/>)}
          </View>
        </>}
        {!!(selected.reference || selected.candidate) && <Text style={s.warning}>{selected.candidate && !selected.polygon ? labels.pointOnly : labels.caution}</Text>}
        <Action title={copy.enlarge} icon="expand-outline" onPress={() => setMap(true)} />
        {!selected.candidate && <Action title={labels.ask} icon="sparkles-outline" disabled={!props.ask || tools.busy}
          onPress={() => props.ask?.(labels.ask + ' · ' +
            (selected.axis ? labels.axis+' ' : selected.kind==='symbol' ? featureName('symbol',lang)+' ' : '') + selected.label +
            ' (' + selected.x.toFixed(1) + ' %, ' + selected.y.toFixed(1) + ' %)')} />}
        {pins.filter(pin => selected.pins.includes(pin.number)).map(pin =>
          <TouchableOpacity key={pin.number} accessibilityRole="button" style={[s.item, s.border]} onPress={() => props.focusPin(pin)}>
            <Text style={[s.strong, s.grow]}>#{pin.number} · {pin.title}</Text>
            <Text style={s.sub}>{pinText.status(pin)}</Text>
          </TouchableOpacity>)}
        {canEdit && <>
          <Text style={s.sub}>{labels.shared}</Text>
          <View style={s.wrap}>
            {!selected.confirmed && !selected.candidate && <Action title={labels.confirm} icon="checkmark" primary disabled={locked || !canReview} onPress={() => void save('confirm')} />}
            <Action title={selected.candidate ? labels.nameZone : labels.correct} primary={!!selected.candidate}
              icon="pencil-outline" disabled={locked || !canReview} onPress={() => {
                setPlaced(true);
                // The edit and the review refer only to the selected endpoint.
                setDraft({ ...selected, axisEnds:undefined, axisTip:undefined, axis:undefined, ...(selected.candidate ? {label:''}:{}) });
              }} />
            <Action title={labels.reject} icon="eye-off-outline" disabled={locked || !canReview} onPress={() => void save('reject')} />
          </View>
        </>}
      </>}
    </ScrollView>
  </>;

  const search = fold(query.trim());
  const grid=filter==='axis';
  const rows = grid ? axes.filter(f=>matchesAxisLabel(f.label,query)) : !filter && !search ? main :
    main.filter(f => (!filter || featureGroup(f) === filter) &&
      (!search || matchesPlanFeature(f, lang, search) || fold(f.label + ' ' + description(f)).includes(search)));
  const title=grid ? labels.axes+' · '+axes.length : labels.elements+' · '+main.length;
  return <>{header(title + ' · ' + copy.page + ' ' + preview.page)}
    <FlatList style={s.grow} {...planListWindow} data={rows} keyExtractor={f => f.id} keyboardShouldPersistTaps="handled"
      contentContainerStyle={[s.centered, { gap: 0 }]}
      ListHeaderComponent={<View style={{ gap: 10, marginBottom: 8 }}>
        {!!tools.pinRooms?.length && <PinRoomAction items={tools.pinRooms} lang={lang} disabled={locked}
          open={() => { Keyboard.dismiss(); setSaved(false); setPinMode(true); }} />}
        <View style={s.wrap}>
          {canEdit && <Action title={labels.add} icon="add" primary disabled={locked}
            onPress={() => { Keyboard.dismiss(); setPlaced(false); setDraft({ ...empty, id: randomUUID(), label: '' }); setSaved(false); }} />}
          {!!options.length && <Action title={labels.compare} icon="git-compare-outline" onPress={() => { Keyboard.dismiss(); setComparing(true); }} />}
          <Action title={trialTitle(lang)} icon="git-network-outline"
            onPress={() => { Keyboard.dismiss(); setTrial(scope); }} />
        </View>
        {status(tools)}
        {saved && <Text style={s.strong} accessibilityLiveRegion="polite">{labels.saved}</Text>}
        {canEdit && tools.canUndo && <Action title={labels.undo} icon="arrow-undo-outline" disabled={locked} onPress={() => void save('undo')} />}
        {preview.analysis?.partial && <Text style={s.warning}>{labels.partial}</Text>}
        <Text style={s.sub}>{tools.calibrated ? labels.calibrated : labels.scale}</Text>
        {!!available.length && <>
          <TextInput value={query} onChangeText={setQuery} accessibilityLabel={copy.filter} style={s.input}
            placeholder={copy.filter} placeholderTextColor={C.textSub} />
          {grid && <Text style={s.sub}>{labels.printedAxes}</Text>}
          {chips(filter, kind => {if(filter==='axis')setQuery('');setFilter(kind === filter ? undefined : kind);})}
        </>}
      </View>}
      ListEmptyComponent={<Text style={s.sub}>{!filter && !main.length && axes.length ? labels.onlyAxes : available.length ? copy.noResults : labels.none}</Text>}
      renderItem={({ item }) => <FeatureRow item={item} describe={description} pick={pickFeature} />} />
  </>;
}
