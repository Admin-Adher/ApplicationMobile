import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, FlatList, Keyboard, KeyboardAvoidingView, Modal, Platform,
  Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions,
} from 'react-native';
import { useBottomNavigationInset } from '@/hooks/useBottomNavigationInset';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import {
  emptyFilters, toggleFilter, type Filters, type Item, type PickerProps,
  type ReportLang, type ReportSource,
} from '@/lib/reportPicker';
import { useReportPicker } from '@/lib/useReportPicker';

const words = {
  fr: {
    close: 'Fermer', back: 'Retour', plan: 'Ce plan', global: 'Tout le chantier', list: 'Réserves',
    scope: 'Périmètre du rapport', filter: 'Filtres', filters: 'Filtrer les réserves', reset: 'Réinitialiser',
    show: 'Voir les résultats', all: 'Tout inclure', select: 'Tout cocher', clear: 'Tout décocher',
    more: 'Agrandir', less: 'Réduire', search: 'N°, titre, zone ou entreprise', remove: 'Retirer',
    empty: 'Aucune réserve trouvée', clearFilters: 'Effacer les filtres et la recherche',
    language: 'Langue du PDF', preview: 'Aperçu du PDF', print: 'Imprimer', share: 'Partager',
    mail: 'Envoyer par e-mail', send: 'Envoyer', addresses: 'Séparez les adresses par une virgule.',
    invalid: 'Vérifiez les adresses e-mail.', busy: 'Préparation du rapport…',
    stale: 'La sélection a changé. Revenez à la liste pour la vérifier.', of: 'sur',
    error: 'Le rapport n’a pas pu être préparé.', cancel: 'Annuler',
  },
  es: {
    close: 'Cerrar', back: 'Volver', plan: 'Este plano', global: 'Toda la obra', list: 'Incidencias',
    scope: 'Alcance del informe', filter: 'Filtros', filters: 'Filtrar incidencias', reset: 'Restablecer',
    show: 'Ver resultados', all: 'Incluir todo', select: 'Marcar todo', clear: 'Desmarcar todo',
    more: 'Ampliar', less: 'Reducir', search: 'N.º, título, zona o empresa', remove: 'Quitar',
    empty: 'No se encontraron incidencias', clearFilters: 'Borrar los filtros y la búsqueda',
    language: 'Idioma del PDF', preview: 'Vista previa del PDF', print: 'Imprimir', share: 'Compartir',
    mail: 'Enviar por correo', send: 'Enviar', addresses: 'Separa las direcciones con una coma.',
    invalid: 'Comprueba las direcciones de correo.', busy: 'Preparando el informe…',
    stale: 'La selección ha cambiado. Vuelve a la lista para revisarla.', of: 'de',
    error: 'No se pudo preparar el informe.', cancel: 'Cancelar',
  },
  en: {
    close: 'Close', back: 'Back', plan: 'This plan', global: 'Entire site', list: 'Issues',
    scope: 'Report scope', filter: 'Filters', filters: 'Filter issues', reset: 'Reset',
    show: 'Show results', all: 'Include all', select: 'Select all', clear: 'Deselect all',
    more: 'Expand', less: 'Collapse', search: 'Number, title, area or company', remove: 'Remove',
    empty: 'No issues found', clearFilters: 'Clear filters and search',
    language: 'PDF language', preview: 'PDF preview', print: 'Print', share: 'Share',
    mail: 'Email report', send: 'Send', addresses: 'Separate addresses with a comma.',
    invalid: 'Check the email addresses.', busy: 'Preparing report…',
    stale: 'The selection changed. Go back to the list and review it.', of: 'of',
    error: 'Could not prepare the report.', cancel: 'Cancel',
  },
};
const languages: Record<ReportLang, string> = { fr: 'Français', es: 'Español', en: 'English' };
const blue = '#063E91';
type Panel = 'filters' | 'language' | 'scope' | 'mail';

function Check({ active }: { active: boolean | 'mixed' }) {
  return (
    <View style={[s.check, !!active && s.checkActive]}>
      {!!active && <Ionicons name={active === 'mixed' ? 'remove' : 'checkmark'} color="white" size={17} />}
    </View>
  );
}

function Action({ label, press, icon, primary, disabled, grow, accessibilityLabel }: {
  label?: string; icon?: React.ComponentProps<typeof Ionicons>['name']; press: () => void;
  primary?: boolean; disabled?: boolean; grow?: boolean; accessibilityLabel?: string;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label}
      disabled={disabled} accessibilityState={{ disabled }} onPress={press}
      style={({ pressed }) => [s.action, !label && s.icon, grow && s.fill,
        primary && s.primary, (disabled || pressed) && s.dim]}>
      {icon && <Ionicons name={icon} color={primary ? 'white' : blue} size={label ? 17 : 21} />}
      {!!label && <Text style={[s.actionText, primary && s.white]}>{label}</Text>}
    </Pressable>
  );
}

export default function ReportPicker<T extends ReportSource>(props: PickerProps<T>) {
  const p = useReportPicker(props);
  const c = words[p.lang];
  const insets = useSafeAreaInsets();
  const bottomInset = useBottomNavigationInset();
  const { width } = useWindowDimensions();
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [draft, setDraft] = useState<Filters>(emptyFilters);
  const [email, setEmail] = useState('');
  const [invalid, setInvalid] = useState(false);
  const list = useRef<FlatList<Item<T>>>(null);
  const filterKey = JSON.stringify(p.filters);
  useEffect(() => {
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }, [p.query, p.scope, filterKey]);
  const count = p.selected.length;
  const total = p.items.length;
  const blocked = p.busy || p.stale || !count;
  const canEmail = !props.shareListOnly && props.allowEmail === p.scope;
  const scopeName = p.scope === 'plan' ? props.planName || c.plan : c[p.scope];
  const language = languages[props.language];
  const small = width - insets.left - insets.right < 360;
  const closePanel = () => {
    Keyboard.dismiss();
    setPanel(null);
    setEmail('');
    setInvalid(false);
  };
  const clearSearch = () => {
    Keyboard.dismiss();
    setSearch(false);
    p.setQuery('');
  };
  const back = () => {
    if (p.busy) return;
    if (panel) closePanel();
    else if (p.preview) p.endPreview();
    else if (expanded) setExpanded(false);
    else if (search) clearSearch();
    else props.onClose();
  };
  const open = (next: Panel) => {
    Keyboard.dismiss();
    if (next === 'filters') setDraft(p.filters);
    setPanel(next);
  };
  const submit = async (action: 'share' | 'print' | 'email') => {
    if (!p.preview || blocked || (props.shareListOnly && action !== 'share') || (action === 'email' && !canEmail)) return;
    if (action === 'email') {
      const addresses = email.split(/[\s,;]+/).filter(Boolean);
      if (!addresses.length || addresses.some(a => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a))) {
        setInvalid(true);
        return;
      }
    }
    Keyboard.dismiss();
    try {
      await p.submit(action, action === 'email' ? email.trim() : undefined);
    } catch {
      Alert.alert(c.error);
    }
  };

  function renderRow({ item }: { item: Item<T> }) {
    const checked = p.isChecked(item.id);
    const number = item.number !== null ? '#' + item.number : '';
    return (
      <Pressable accessibilityRole={p.preview ? undefined : 'checkbox'}
        accessibilityState={p.preview ? undefined : { checked }} disabled={p.preview || p.busy}
        onPress={() => p.toggle(item.id)}
        style={({ pressed }) => [s.item, small && s.smallRow, !checked && s.unchecked, pressed && s.selected]}>
        {!p.preview && <Check active={checked} />}
        <View style={s.fill}>
          <Text style={[s.title, !checked && s.muted]}>
            {!!number && <Text style={s.number}>{number}  </Text>}{item.title}
          </Text>
          {!!item.subtitle && <Text style={s.subtitle}>{item.subtitle}</Text>}
        </View>
        <View style={s.details}>
          <View style={[s.badge, { backgroundColor: item.background }]}>
            <View style={[s.dot, { backgroundColor: item.color }]} />
            <Text style={[s.status, { color: item.color }]}>{item.statusLabel}</Text>
          </View>
          {!!item.deadline && <Text style={[s.deadline, item.overdue && s.late]}>{item.deadline}</Text>}
        </View>
      </Pressable>
    );
  }

  return (
    <Modal visible animationType="slide" onRequestClose={back}
      supportedOrientations={['portrait', 'landscape']} statusBarTranslucent navigationBarTranslucent>
      <KeyboardAvoidingView style={s.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={s.fill}>
          <View style={[s.frame, { paddingTop: insets.top, paddingBottom: bottomInset,
            paddingLeft: insets.left, paddingRight: insets.right }]} pointerEvents={panel || p.busy ? 'none' : 'auto'}
            accessibilityElementsHidden={!!panel} importantForAccessibility={panel ? 'no-hide-descendants' : 'auto'}>
            {!p.preview && !expanded && (
              <>
                <View style={s.header}>
                  <Action icon="close" accessibilityLabel={c.close} press={props.onClose} />
                  <Pressable accessibilityRole={p.scope === 'list' ? 'header' : 'button'} disabled={p.scope === 'list'}
                    onPress={() => open('scope')} style={[s.row, s.fill, s.scope]}>
                    <View style={s.shrink}>
                      <Text numberOfLines={1} style={s.eyebrow}>BuildTrack · PDF</Text>
                      <Text numberOfLines={1} style={s.heading}>{scopeName}</Text>
                    </View>
                    {p.scope !== 'list' && <Ionicons name="chevron-down" size={14} color={blue} />}
                  </Pressable>
                  <Action icon="search-outline" accessibilityLabel={c.search} press={() => search ? clearSearch() : setSearch(true)} />
                  <Pressable onPress={() => open('filters')} accessibilityRole="button"
                    accessibilityLabel={c.filter + (p.chips.length ? ' (' + p.chips.length + ')' : '')}
                    style={s.filtersButton}>
                    <Ionicons name="options-outline" size={18} color={blue} />
                    {(!small || p.chips.length > 0) && (
                      <Text style={s.actionText}>{small ? '' : c.filter}{p.chips.length ? ' (' + p.chips.length + ')' : ''}</Text>
                    )}
                  </Pressable>
                </View>
                {search && (
                  <View style={s.inputRow}>
                    <TextInput autoFocus accessibilityLabel={c.search} style={s.input} value={p.query}
                      placeholder={c.search} placeholderTextColor="#64748B" onChangeText={p.setQuery}
                      autoCorrect={false} returnKeyType="search" onSubmitEditing={Keyboard.dismiss} />
                    <Action icon="close" accessibilityLabel={c.close} press={clearSearch} />
                  </View>
                )}
                {p.chips.length > 0 && (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
                    style={s.chips} contentContainerStyle={s.chipContent}>
                    {p.chips.map(chip => (
                      <Pressable key={chip.key} accessibilityRole="button" accessibilityLabel={c.remove + ' ' + chip.label}
                        onPress={() => p.setFilters({ ...p.filters, [chip.key]: null })} style={s.chip}>
                        <Text style={s.actionText}>{chip.label}</Text>
                        <Ionicons name="close" size={15} color={blue} />
                      </Pressable>
                    ))}
                  </ScrollView>
                )}
              </>
            )}
            {!p.preview && (
              <View style={[s.selection, expanded && s.enlarged]}>
                <Pressable accessibilityRole="checkbox" disabled={!total}
                  accessibilityState={{ checked: p.all ? true : count ? 'mixed' : false }}
                  onPress={() => p.selectVisible(!p.all)} style={[s.row, s.fill, s.counter]}>
                  <Check active={p.all ? true : count ? 'mixed' : false} />
                  <Text accessibilityLiveRegion="polite" style={s.counterText}>
                    {small || total >= 100 ? count + '/' + total : count + ' ' + c.of + ' ' + total}
                  </Text>
                </Pressable>
                <Action label={p.all ? c.clear : c.select} disabled={!total} press={() => p.selectVisible(!p.all)} />
                <Action label={small ? undefined : expanded ? c.less : c.more} accessibilityLabel={expanded ? c.less : c.more}
                  icon={expanded ? 'contract' : 'expand'} primary={expanded}
                  press={() => { Keyboard.dismiss(); setExpanded(v => !v); }} />
              </View>
            )}
            {p.preview && (
              <View style={[s.header, s.rule]}>
                <Action icon="chevron-back" press={back} accessibilityLabel={c.back} disabled={p.busy} />
                <View style={s.fill}>
                  <Text style={s.heading}>{c.preview} · {count}</Text>
                  <Text style={s.subtitle} numberOfLines={1}>{scopeName} · {language}</Text>
                  {props.shareListOnly && <Text style={s.subtitle}>{({
                    fr:'Liste sans plans ni photos', en:'List without plans or photos', es:'Lista sin planos ni fotos',
                  })[props.language]}</Text>}
                </View>
              </View>
            )}
            {p.stale && <Text style={s.warn}>{c.stale}</Text>}
            <FlatList key={p.preview ? 'review' : 'select'} ref={list} data={p.preview ? p.selected : p.items}
              style={s.fill} keyExtractor={item => item.id} renderItem={renderRow}
              keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
              ListEmptyComponent={
                <View style={s.empty}>
                  <Text style={s.title}>{c.empty}</Text>
                  {!p.preview && <Action label={c.clearFilters} press={() => { clearSearch(); p.setFilters(emptyFilters()); }} />}
                </View>
              } />
            {!expanded && !p.preview && (
              <View style={s.footer}>
                <Action label={language} accessibilityLabel={c.language + ' · ' + language} icon="chevron-down" press={() => open('language')} />
                <Action label={c.preview + '  ' + count} icon="eye-outline" primary grow disabled={!count || p.busy}
                  press={() => { Keyboard.dismiss(); p.beginPreview(); }} />
              </View>
            )}
            {p.preview && (
              <View style={s.footer}>
                {canEmail && <Action icon="mail-outline" accessibilityLabel={c.mail} disabled={blocked} press={() => open('mail')} />}
                {!props.shareListOnly && <Action label={c.print} icon="print-outline" grow disabled={blocked} press={() => void submit('print')} />}
                <Action label={c.share} icon="share-outline" grow primary disabled={blocked} press={() => void submit('share')} />
              </View>
            )}
          </View>
          {panel && (
            <View style={[s.scrim, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}
              accessibilityViewIsModal pointerEvents={p.busy ? 'none' : 'auto'}>
              <Pressable style={StyleSheet.absoluteFill} onPress={closePanel} accessible={false} />
              <View style={[s.sheet, { paddingBottom: bottomInset + 12 }]}>
                <View style={[s.header, s.rule]}>
                  <Text accessibilityRole="header" style={[s.fill, s.sheetTitle]}>{c[panel]}</Text>
                  <Action icon="close" accessibilityLabel={c.close} press={closePanel} />
                </View>
                <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.sheetBody} style={s.scroll}>
                  {panel === 'scope' && (['plan', 'global'] as const).map(key => (
                    <Pressable key={key} accessibilityRole="radio" accessibilityState={{ checked: key === p.scope }}
                      onPress={() => { p.setScope(key); closePanel(); }} style={[s.card, p.scope === key && s.selected]}>
                      <Text style={s.title}>{c[key]}</Text>
                      <Text style={s.subtitle}>{key === 'global' ? props.projectName : props.planName}</Text>
                    </Pressable>
                  ))}
                  {panel === 'language' && (Object.keys(languages) as ReportLang[]).map(lang => (
                    <Pressable key={lang} accessibilityRole="radio" accessibilityState={{ checked: lang === props.language }}
                      onPress={() => { props.onLanguage(lang); closePanel(); }} style={[s.card, props.language === lang && s.selected]}>
                      <Text style={s.title}>{languages[lang]}</Text>
                    </Pressable>
                  ))}
                  {panel === 'filters' && (
                    <>
                      <View style={s.wrap}>
                        {p.presets(draft).map(preset => (
                          <Pressable key={preset.key} accessibilityRole="button" accessibilityState={{ selected: preset.active }}
                            style={[s.quick, preset.active && s.primary]} onPress={() => setDraft(preset.filters)}>
                            <Text style={[s.quickLabel, small && s.quickSmall, preset.active && s.white]}>
                              {preset.label} {preset.count}
                            </Text>
                          </Pressable>
                        ))}
                      </View>
                      {p.groups.map(group => (
                        <View key={group.key} style={s.group}>
                          <View style={s.row}>
                            <Text style={[s.title, s.fill]}>{group.label}</Text>
                            <Action label={c.all} icon={draft[group.key] === null ? 'checkmark' : undefined}
                              press={() => setDraft(f => ({ ...f, [group.key]: null }))} />
                          </View>
                          <View style={s.wrap}>
                            {group.options.map(option => {
                              const checked = draft[group.key]?.includes(option.key) ?? false;
                              return (
                                <Pressable key={option.key} accessibilityRole="checkbox" accessibilityState={{ checked }}
                                  style={[s.row, s.option]} onPress={() => setDraft(f => toggleFilter(f, group.key, option.key))}>
                                  <Check active={checked} />
                                  <Text style={s.optionText}>{option.label}</Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        </View>
                      ))}
                    </>
                  )}
                  {panel === 'mail' && (
                    <>
                      <Text style={s.title}>{scopeName} · {count} · {language}</Text>
                      <Text style={s.subtitle}>{c.addresses}</Text>
                      <TextInput autoFocus accessibilityLabel={c.mail} autoCapitalize="none" autoCorrect={false}
                        placeholder="nom@exemple.com" placeholderTextColor="#64748B" keyboardType="email-address"
                        value={email} onChangeText={value => { setEmail(value); setInvalid(false); }} style={s.input} />
                      {invalid && <Text style={s.warn}>{c.invalid}</Text>}
                      {p.stale && <Text style={s.warn}>{c.stale}</Text>}
                    </>
                  )}
                </ScrollView>
                {panel === 'filters' && (
                  <View style={s.sheetFooter}>
                    <Action label={c.reset} press={() => setDraft(emptyFilters())} />
                    <Action primary grow label={c.show + ' · ' + p.count(draft)}
                      press={() => { p.setFilters(draft); closePanel(); }} />
                  </View>
                )}
                {panel === 'mail' && (
                  <View style={s.sheetFooter}>
                    <Action label={c.cancel} press={closePanel} />
                    <Action primary grow icon="mail-outline" label={c.send} disabled={!email.trim() || blocked || !canEmail}
                      press={() => void submit('email')} />
                  </View>
                )}
              </View>
            </View>
          )}
          {p.busy && (
            <View style={s.busy} accessibilityViewIsModal>
              <ActivityIndicator size="large" color={blue} />
              <Text style={s.title} accessibilityLiveRegion="polite">{props.progress || c.busy}</Text>
            </View>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const ink = '#112B4B';
const muted = '#52647C';
const line = '#DCE4EF';
const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: 'white' },
  frame: { flex: 1, width: '100%', maxWidth: 920, alignSelf: 'center' },
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 4, gap: 6 },
  rule: { borderBottomColor: line, borderBottomWidth: 1 },
  scope: { minHeight: 48 },
  eyebrow: { color: blue, fontSize: 11, fontWeight: '700', marginBottom: 2 },
  heading: { color: ink, fontSize: 16, fontWeight: '700' },
  filtersButton: { backgroundColor: '#EFF5FF', borderColor: '#CFDEF4', borderRadius: 9, borderWidth: 1,
    minHeight: 48, minWidth: 48, justifyContent: 'center', paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 6 },
  inputRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingBottom: 7 },
  input: { flexGrow: 1, flexShrink: 1, minHeight: 48, borderWidth: 1, borderColor: line,
    paddingHorizontal: 10, paddingVertical: 8, color: ink, fontSize: 16, borderRadius: 9 },
  chips: { flexGrow: 0, flexShrink: 0 },
  chipContent: { paddingHorizontal: 12, paddingBottom: 6, gap: 6 },
  chip: { alignItems: 'center', flexDirection: 'row', gap: 4, paddingHorizontal: 10,
    backgroundColor: '#EFF5FF', minHeight: 36, borderRadius: 8 },
  action: { minHeight: 48, paddingHorizontal: 9, alignItems: 'center', justifyContent: 'center',
    flexDirection: 'row', gap: 5, borderRadius: 9 },
  icon: { width: 48, paddingHorizontal: 0 },
  actionText: { color: blue, fontSize: 12.5, fontWeight: '700', textAlign: 'center', flexShrink: 1 },
  dim: { opacity: 0.48 },
  primary: { backgroundColor: blue, borderColor: blue },
  white: { color: 'white' },
  selection: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#F4F7FB',
    borderColor: line, borderTopWidth: 1, borderBottomWidth: 1, paddingLeft: 12, paddingRight: 6 },
  enlarged: { backgroundColor: '#E8F1FF', paddingVertical: 2 },
  counter: { minHeight: 48 },
  counterText: { color: ink, fontSize: 13, fontWeight: '700', flexShrink: 1 },
  check: { width: 20, height: 20, borderRadius: 4, borderWidth: 1.5, borderColor: '#8899AC',
    backgroundColor: 'white', alignItems: 'center', justifyContent: 'center' },
  checkActive: { backgroundColor: blue, borderColor: blue },
  item: { flexDirection: 'row', minHeight: 64, alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 9,
    borderBottomWidth: 1, borderBottomColor: line },
  smallRow: { paddingHorizontal: 9, gap: 8 },
  unchecked: { backgroundColor: '#F8FAFC' },
  selected: { backgroundColor: '#ECF4FF', borderColor: '#6390DB' },
  number: { color: blue, fontWeight: '700', fontSize: 13 },
  title: { color: ink, fontSize: 14.5, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2 },
  subtitle: { color: muted, fontSize: 12, lineHeight: 16, marginTop: 4 },
  muted: { color: muted, fontWeight: '400' },
  details: { alignItems: 'flex-end', gap: 4, maxWidth: '36%' },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6, paddingVertical: 3, borderRadius: 6 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  status: { fontWeight: '700', fontSize: 11, flexShrink: 1 },
  deadline: { fontSize: 11.5, color: muted },
  late: { color: '#BB3526', fontWeight: '700' },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'white',
    borderTopColor: line, borderTopWidth: 1, paddingHorizontal: 10, paddingTop: 6, paddingBottom: 10 },
  empty: { gap: 10, alignItems: 'center', padding: 18 },
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(8,31,66,0.42)', justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 18, borderTopRightRadius: 18, backgroundColor: 'white', alignSelf: 'center',
    maxHeight: '96%', maxWidth: 600, width: '100%', overflow: 'hidden' },
  sheetBody: { paddingVertical: 12, paddingHorizontal: 14, gap: 10 },
  sheetFooter: { flexDirection: 'row', alignItems: 'center', borderTopWidth: 1, borderColor: line,
    paddingTop: 9, paddingHorizontal: 12, gap: 8 },
  sheetTitle: { fontSize: 18, fontWeight: '700', color: ink, paddingLeft: 5 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  card: { borderWidth: 1, borderRadius: 10, borderColor: line, padding: 13 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 6 },
  group: { borderTopColor: line, borderTopWidth: 1, paddingTop: 6, gap: 4 },
  option: { width: '49%', minHeight: 48, paddingHorizontal: 1 },
  optionText: { fontSize: 13, color: ink, flex: 1 },
  quick: { width: '32.5%', minHeight: 48, justifyContent: 'center', borderColor: line,
    borderWidth: 1, borderRadius: 9, paddingHorizontal: 2 },
  quickLabel: { fontSize: 12, fontWeight: '700', textAlign: 'center', color: ink },
  quickSmall: { fontSize: 11 },
  warn: { backgroundColor: '#FFF2DE', color: '#844514', padding: 12, fontSize: 13 },
  busy: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', gap: 12,
    backgroundColor: 'rgba(255,255,255,0.92)' },
});
