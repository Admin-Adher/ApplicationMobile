import React, { useImperativeHandle, useRef, useState } from 'react';
import { FlatList, Keyboard, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { C } from '../../constants/colors';
import type { Lang } from '../../lib/copilot/contracts';
import { sectorSummary, pinRange, roomTranslation, type LocatedFeature, type PinRoom, type PlanTools } from '../../lib/copilot/plan-intelligence';
import { pinLabels, pinsForPage } from '../../lib/copilot/planPinView';
import type { MobileCopy } from './mobileCopy';
import { Action, s } from './MobileControls';
import { PlanDrawing } from './MobilePlanPreview';

function pinRoomLabels(lang: Lang) {
  const t = (fr: string, en: string, es: string) => lang === 'es' ? es : lang === 'en' ? en : fr;
  return {
    title: t('Réserves par pièce', 'Issues by room', 'Incidencias por estancia'),
    check: t('À vérifier', 'To check', 'Por verificar'),
    manual: t('Lien manuel', 'Manual link', 'Vínculo manual'),
    auto: t('Automatique', 'Automatic', 'Automático'),
    suggested: t('Suggestion', 'Suggestion', 'Sugerencia'),
    filter: t('N° ou titre de la réserve', 'Issue number or title', 'Número o título de la incidencia'),
    personal: t('Vos liens sont personnels. Le repère et son numéro restent inchangés.',
      'Your links are private. The marker and its number stay unchanged.',
      'Tus vínculos son personales. El marcador y su número no cambian.'),
    margin: t('Le cadre bleu indique la marge d’incertitude du repère.',
      'The blue box shows the marker’s position uncertainty.',
      'El recuadro azul indica el margen de incertidumbre del marcador.'),
    outline: t('Contour orange', 'Orange outline', 'Contorno naranja'),
    sector: t('Zone indicative. Nommez cette zone dans « Éléments » avant de rattacher une réserve.',
      'Approximate area. Name this area in Elements before linking an issue.',
      'Zona orientativa. Nómbrala en Elementos antes de vincular una incidencia.'),
    choose: t('Choisir une pièce voisine', 'Choose a nearby room', 'Elegir una estancia cercana'),
    bind: t('Rattacher à cette pièce', 'Link to this room', 'Vincular a esta estancia'),
    unbind: t('Retirer le lien manuel', 'Remove manual link', 'Quitar el vínculo manual'),
    skip: t('Laisser en attente', 'Leave pending', 'Dejar pendiente'),
    none: t('Aucune pièce voisine avec un contour. Vérifiez ou nommez une zone dans les éléments du plan.',
      'No nearby room has an outline. Check or name an area in the plan elements.',
      'No hay estancias cercanas con contorno. Verifica o nombra una zona en los elementos del plano.'),
    readOnly: t('Consultation uniquement pour cette réserve.', 'This issue is read-only.', 'Esta incidencia es de solo lectura.'),
  };
}

export function PinRoomAction({ items, lang, disabled, open }: {
  items: PinRoom[]; lang: Lang; disabled: boolean; open(): void;
}) {
  const text = pinRoomLabels(lang);
  const pending = items.filter(item => !item.room).length;
  return <TouchableOpacity accessibilityRole="button" disabled={disabled}
    accessibilityLabel={text.title + ' · ' + text.check + ' · ' + pending}
    style={[s.action, disabled && s.disabled]} onPress={open}>
    <Ionicons name="location-outline" size={20} color={C.primary} />
    <Text style={[s.strong, s.grow]}>{text.title}</Text>
    <Text style={[s.eyebrow, pending > 0 && styles.pending]}>{text.check} · {pending}</Text>
    <Ionicons name="chevron-forward" size={16} color={C.primary} />
  </TouchableOpacity>;
}

type Props = {
  actions: React.Ref<{back(): void}>;
  tools: PlanTools; lang: Lang; copy: MobileCopy; labels: {all: string; undo: string; saved: string};
  uri: string; page: number; count: number; canEdit: boolean;
  status: React.ReactNode; header(title: string): React.ReactNode;
  undo(): Promise<boolean>; exit(): void; onChanged(): void;
};
const noop = () => {};
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function MobilePinRooms({ actions, tools, lang, copy, labels, uri, page, count, canEdit,
  status, header, undo, exit, onChanged }: Props) {
  const { width, height } = useWindowDimensions();
  const text = pinRoomLabels(lang);
  const pins = pinLabels(lang);
  const [query, setQuery] = useState('');
  const [pendingOnly, setPendingOnly] = useState(false);
  const [number, setNumber] = useState<number>();
  const [choice, setChoice] = useState('');
  const [full, setFull] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);
  const details = useRef<ScrollView>(null);
  const rows = tools.pinRooms ?? [];
  const item = rows.find(row => row.pin.number === number);
  const state = (row: PinRoom) => !row.room ? text.check : row.manual ? text.manual : text.auto;
  const name = (room: LocatedFeature) => [room.label, roomTranslation(room, lang)].filter(Boolean).join(' · ');
  function select(value?: number) {
    Keyboard.dismiss();
    setChoice('');
    setSaved(false);
    setFailed(false);
    setFull(false);
    setNumber(value);
  }
  useImperativeHandle(actions, () => ({ back() {
    if (full) setFull(false);
    else if (item) select();
    else exit();
  } }));

  if (tools.error || !tools.ready) return <>{header(text.title)}<View style={s.spacing}>{status}</View></>;
  if (!item) {
    const needle = fold(query.trim());
    const digits = /^#?\d+$/.test(needle) ? Number(needle.replace('#', '')) : undefined;
    const visible = rows.filter(row => (!pendingOnly || !row.room) &&
      (!needle || (digits !== undefined ? row.pin.number === digits :
        fold(row.pin.title + ' ' + (row.room ? name(row.room) : sectorSummary(row,lang))).includes(needle))))
      .sort((a,b) => Number(!!a.room) - Number(!!b.room) || a.pin.number - b.pin.number);
    return <>{header(text.title)}
      <FlatList style={s.grow} data={visible} keyboardShouldPersistTaps="handled"
        keyExtractor={row => String(row.pin.number)} contentContainerStyle={[s.centered, {gap: 0}]}
        ListHeaderComponent={<View style={[s.stack, {marginBottom: 10}]}>
          <TextInput value={query} onChangeText={setQuery} style={s.input} accessibilityLabel={text.filter}
            placeholder={text.filter} placeholderTextColor={C.textSub} returnKeyType="search" onSubmitEditing={Keyboard.dismiss} />
          <View style={s.wrap}>
            <Action title={labels.all + ' · ' + rows.length} icon="list-outline" primary={!pendingOnly}
              onPress={() => { Keyboard.dismiss(); setPendingOnly(false); }} />
            <Action title={text.check + ' · ' + rows.filter(row => !row.room).length} icon="help-circle-outline"
              primary={pendingOnly} onPress={() => { Keyboard.dismiss(); setPendingOnly(!pendingOnly); }} />
          </View>
          <Text style={s.sub}>{text.personal}</Text>
          {canEdit && tools.canUndo && <Action title={labels.undo} icon="arrow-undo-outline"
            disabled={tools.busy} onPress={() => { Keyboard.dismiss(); void undo(); }} />}
        </View>}
        ListEmptyComponent={<Text style={s.sub}>{copy.noResults}</Text>}
        renderItem={({item: row}) => <TouchableOpacity accessibilityRole="button"
          accessibilityLabel={[pins.label(row.pin), state(row), row.room && name(row.room)].filter(Boolean).join(' · ')}
          style={[s.item, s.border]} onPress={() => select(row.pin.number)}>
          <Text style={s.strong}>#{row.pin.number}</Text>
          <View style={s.grow}>
            <Text style={s.strong} numberOfLines={2}>{row.pin.title}</Text>
            <Text style={[s.sub, !row.room && styles.pending]}>
              {state(row)}{row.room ? ' · ' + name(row.room) : ''}
            </Text>
            {!!row.suggested && <Text style={s.sub}>{text.suggested} · {name(row.suggested)}</Text>}
            {!!row.sectors?.length && <Text style={s.sub}>{sectorSummary(row,lang)}</Text>}
          </View>
          <Ionicons name={row.manual ? 'link-outline' : 'chevron-forward'} size={19} color={C.primary} />
        </TouchableOpacity>} />
    </>;
  }

  const { pin, room, manual, candidates } = item;
  const selected = candidates.find(candidate => candidate.id === choice);
  // A preview never constitutes a selection. The explicit action below is
  // the only way to link an issue. Untitled suggestions are not candidates.
  const preview = selected ?? room ?? item.suggested ?? candidates[0] ?? item.sector;
  const editable = canEdit && !!tools.bindPin && !!pin.id;
  const locked = !editable || tools.busy;
  async function change(action: 'link' | 'unlink' | 'undo') {
    if (locked || (action === 'link' && (!selected || failed)) || (action === 'unlink' && !manual)) return;
    const ok = action === 'undo' ? await undo() : await tools.bindPin?.(pin, action === 'link' ? selected : undefined);
    if (!ok) return;
    if (action !== 'undo') onChanged();
    setChoice('');
    setSaved(true);
    details.current?.scrollTo({y: 0, animated: false});
  }

  const sideBySide = width >= 740 || (width >= 520 && width > height);
  const mapHeight = Math.min(335, Math.max(145, (height - 300) * .58));
  return <>{header('#' + pin.number + ' · ' + pin.title)}
    <View style={[s.grow, sideBySide && {flexDirection: 'row'}]}>
      <View style={full || sideBySide ? s.grow : {height: mapHeight}}>
        <PlanDrawing uri={uri} page={page} count={count} copy={copy} labels={pins} label={pins.label(pin)}
          expanded="marker" marker={pin} inspection={{pin, range: pinRange(pin), full}} feature={preview}
          layer={pinsForPage(undefined, page, count)} hidden locked={tools.busy} canAsk={false}
          toggle={noop} list={noop} focusPin={noop} closePin={noop} ask={noop} select={noop} onLoad={noop}
          onError={() => { setFailed(true); setFull(false); }} expand={() => setFull(!full)} />
      </View>
      {!full && <View style={s.grow}>
        <ScrollView ref={details} style={s.grow} contentContainerStyle={[s.centered, {gap: 10}]}>
          {status}
          {failed && <Text style={s.warning} accessibilityRole="alert">{copy.errors.INPUT}</Text>}
          {saved && <Text style={s.strong} accessibilityLiveRegion="polite">{labels.saved}</Text>}
          <Text style={[s.strong, !room && styles.pending]} accessibilityLiveRegion="polite">
            {state(item)}{room ? ' · ' + name(room) : ''}
          </Text>
          {editable && saved && tools.canUndo && <Action title={labels.undo} icon="arrow-undo-outline"
            disabled={tools.busy} onPress={() => void change('undo')} />}
          {editable && manual && <Action title={text.unbind} icon="unlink-outline" disabled={tools.busy}
            onPress={() => void change('unlink')} />}
          <Text style={s.sub}>{text.margin}</Text>
          {!!preview && <Text style={styles.outline} accessibilityLiveRegion="polite">{text.outline} · {name(preview)}</Text>}
          {!!candidates.length && <>
            <Text style={s.strong}>{text.choose}</Text>
            {candidates.map(candidate => {
              const active = selected?.id === candidate.id;
              return <TouchableOpacity key={candidate.id} accessibilityRole="radio" aria-checked={active}
                style={[s.action, active && s.primary]} onPress={() => { setChoice(candidate.id); setSaved(false); }}>
                <Ionicons name={active ? 'radio-button-on' : 'radio-button-off'} size={20} color={active ? 'white' : C.primary} />
                <Text style={[s.strong, s.grow, active && s.white]}>{name(candidate)}</Text>
              </TouchableOpacity>;
            })}
          </>}
          {!!item.sectors?.length && <Text style={s.warning}>{sectorSummary(item,lang)}</Text>}
          {!candidates.length && !room && <Text style={s.warning}>{item.sectors?.length ? text.sector : text.none}</Text>}
          <Text style={s.sub}>{editable ? text.personal : text.readOnly}</Text>
          {!room && <Action title={text.skip} icon="time-outline" disabled={tools.busy} onPress={() => select()} />}
        </ScrollView>
        {editable && !!candidates.length && (!manual || (selected && selected.id !== room?.id)) && <View style={[s.border, styles.footer]}>
          <Action title={text.bind} icon="link-outline" primary disabled={locked || failed || !selected}
            onPress={() => void change('link')} />
        </View>}
      </View>}
    </View>
  </>;
}

const styles = StyleSheet.create({
  footer: { paddingVertical: 7, paddingHorizontal: 12, backgroundColor: 'white' },
  pending: { color: '#8a4903' },
  outline: { ...s.sub, color: '#944000' },
});
