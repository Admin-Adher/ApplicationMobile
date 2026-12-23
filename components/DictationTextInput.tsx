import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  NativeSyntheticEvent,
  Platform,
  StyleProp,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  TextInputSelectionChangeEventData,
  TextStyle,
  TouchableOpacity,
  View,
  ViewStyle,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
  type ExpoSpeechRecognitionErrorEvent,
  type ExpoSpeechRecognitionResultEvent,
} from 'expo-speech-recognition';
import { C } from '@/constants/colors';
import {
  TEXT_ASSIST_LANGUAGES,
  TextAssistContext,
  TextAssistLanguage,
  detectTextLanguage,
  textAssistAdvancedCacheKey,
} from '@/lib/textAssist';
import { requestAdvancedTranslation } from '@/lib/textAssistOnline';

type DictationLanguage = 'fr-FR' | 'en-US' | 'es-ES';

const DICTATION_LANGUAGE_KEY = 'buildtrack_dictation_language_v1';
const DICTATION_LANGUAGE_CONFIRMED_KEY = 'buildtrack_dictation_language_confirmed_v1';

const LANGUAGES: Array<{ code: DictationLanguage; label: string; key: 'fr' | 'en' | 'es' }> = [
  { code: 'fr-FR', label: 'FR', key: 'fr' },
  { code: 'en-US', label: 'EN', key: 'en' },
  { code: 'es-ES', label: 'ES', key: 'es' },
];

type SelectionRange = { start: number; end: number };

type DictationTextInputProps = Omit<TextInputProps, 'value' | 'onChangeText' | 'style'> & {
  value: string;
  onChangeText: (text: string) => void;
  style?: StyleProp<TextStyle>;
  inputStyle?: StyleProp<TextStyle>;
  containerStyle?: StyleProp<ViewStyle>;
  controlsStyle?: StyleProp<ViewStyle>;
  controlsLeading?: React.ReactNode;
  controlsTrailing?: React.ReactNode;
  compactControls?: boolean;
  // Keep the text, microphone and send button on one row in a conversation.
  composer?: { language: 'fr' | 'en' | 'es'; onActive: (listening: boolean) => void };
  dictationEnabled?: boolean;
  textAssistEnabled?: boolean;
  textAssistContext?: TextAssistContext;
};

function clampSelection(selection: SelectionRange, text: string): SelectionRange {
  const start = Math.max(0, Math.min(selection.start, text.length));
  const end = Math.max(start, Math.min(selection.end, text.length));
  return { start, end };
}

function insertTranscript(
  current: string,
  range: SelectionRange,
  transcript: string,
  maxLength?: number,
) {
  const safeRange = clampSelection(range, current);
  const cleanTranscript = transcript.replace(/\s+/g, ' ').trim();
  const prefix = current.slice(0, safeRange.start);
  const suffix = current.slice(safeRange.end);
  const needsLeadingSpace = !!cleanTranscript && !!prefix && !/\s$/.test(prefix) && !/^[,.;:!?)]/.test(cleanTranscript);
  const needsTrailingSpace = !!cleanTranscript && !!suffix && !/^\s/.test(suffix) && !/^[,.;:!?)]/.test(suffix);
  let insertion = `${needsLeadingSpace ? ' ' : ''}${cleanTranscript}${needsTrailingSpace ? ' ' : ''}`;

  if (typeof maxLength === 'number') {
    const allowed = Math.max(0, maxLength - prefix.length - suffix.length);
    insertion = insertion.slice(0, allowed);
  }

  const text = `${prefix}${insertion}${suffix}`;
  return {
    text,
    range: { start: prefix.length, end: prefix.length + insertion.length },
  };
}

function friendlyDictationError(event: ExpoSpeechRecognitionErrorEvent, t: (key: string) => string) {
  switch (event.error) {
    case 'language-not-supported':
      return t('dictation.languageNotSupported');
    case 'network':
      return t('dictation.network');
    case 'not-allowed':
      return t('dictation.notAllowed');
    case 'service-not-allowed':
      return t('dictation.serviceUnavailable');
    case 'busy':
      return t('dictation.busy');
    case 'no-speech':
    case 'speech-timeout':
      return t('dictation.noSpeech');
    default:
      return event.message || t('dictation.unavailable');
  }
}

const DictationTextInput = forwardRef<TextInput, DictationTextInputProps>(function DictationTextInput({
  value,
  onChangeText,
  style,
  inputStyle,
  containerStyle,
  controlsStyle,
  controlsLeading,
  controlsTrailing,
  compactControls = false,
  composer,
  dictationEnabled = true,
  textAssistEnabled = false,
  textAssistContext = 'generic',
  editable = true,
  onSelectionChange,
  maxLength,
  ...props
}: DictationTextInputProps, ref) {
  const { t } = useTranslation();
  const [language, setLanguage] = useState<DictationLanguage>(
    () => LANGUAGES.find(item => item.key === composer?.language)?.code ?? 'fr-FR',
  );
  const [recognizing, setRecognizing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [selection, setSelection] = useState<SelectionRange>({ start: value.length, end: value.length });
  const [selectionOverride, setSelectionOverride] = useState<SelectionRange | undefined>(undefined);
  const [assistExpanded, setAssistExpanded] = useState(false);
  const [assistBusy, setAssistBusy] = useState(false);
  const [assistSuggestion, setAssistSuggestion] = useState<{ title: string; text: string } | null>(null);
  const [previousText, setPreviousText] = useState<string | null>(null);
  const [dictationPickerOpen, setDictationPickerOpen] = useState(false);
  const [dictationLanguageConfirmed, setDictationLanguageConfirmed] = useState(false);

  const activeRef = useRef(false);
  const pendingRef = useRef(false);
  const mounted = useRef(false);
  const inputRef = useRef<TextInput>(null);
  const dictationRangeRef = useRef<SelectionRange | null>(null);
  const valueRef = useRef(value);
  const selectionRef = useRef(selection);
  const selectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useImperativeHandle(ref, () => inputRef.current as TextInput);

  useEffect(() => {
    valueRef.current = value;
    setSelection(prev => {
      const next = clampSelection(prev, value);
      selectionRef.current = next;
      return next;
    });
  }, [value]);
  useEffect(() => { selectionRef.current = selection; }, [selection]);

  useEffect(() => {
    AsyncStorage.multiGet([DICTATION_LANGUAGE_KEY, DICTATION_LANGUAGE_CONFIRMED_KEY])
      .then(entries => {
        const rawLanguage = entries.find(([key]) => key === DICTATION_LANGUAGE_KEY)?.[1];
        const rawConfirmed = entries.find(([key]) => key === DICTATION_LANGUAGE_CONFIRMED_KEY)?.[1];
        const hasSavedLanguage = LANGUAGES.some(item => item.code === rawLanguage);
        if (hasSavedLanguage) {
          setLanguage(rawLanguage as DictationLanguage);
        }
        setDictationLanguageConfirmed(rawConfirmed === '1' || hasSavedLanguage);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (selectionTimerRef.current) {
        clearTimeout(selectionTimerRef.current);
      }
      if (activeRef.current) {
        activeRef.current = false;
        ExpoSpeechRecognitionModule.abort();
      }
    };
  }, []);

  useSpeechRecognitionEvent('start', () => {
    if (!activeRef.current) return;
    setDictationPickerOpen(false);
    setStarting(false);
    setRecognizing(true);
    setHint(t('dictation.inProgress'));
  });

  useSpeechRecognitionEvent('end', () => {
    if (!activeRef.current) return;
    activeRef.current = false;
    if (composer && dictationRangeRef.current) {
      const { end } = dictationRangeRef.current;
      forceSelection({ start: end, end });
    }
    composer?.onActive(false);
    dictationRangeRef.current = null;
    setDictationPickerOpen(false);
    setStarting(false);
    setRecognizing(false);
    setHint(null);
  });

  useSpeechRecognitionEvent('result', (event: ExpoSpeechRecognitionResultEvent) => {
    if (!activeRef.current) return;
    const transcript = event.results?.[0]?.transcript ?? '';
    if (!transcript.trim()) return;
    const currentRange = dictationRangeRef.current ?? clampSelection(selectionRef.current, valueRef.current);
    const next = insertTranscript(valueRef.current, currentRange, transcript, maxLength);
    dictationRangeRef.current = next.range;
    valueRef.current = next.text;
    forceSelection(next.range);
    onChangeText(next.text);
  });

  useSpeechRecognitionEvent('error', (event: ExpoSpeechRecognitionErrorEvent) => {
    if (!activeRef.current) return;
    activeRef.current = false;
    composer?.onActive(false);
    dictationRangeRef.current = null;
    setDictationPickerOpen(false);
    setStarting(false);
    setRecognizing(false);
    const message = friendlyDictationError(event, t);
    setHint(message);
    if (composer || event.error === 'not-allowed' || event.error === 'service-not-allowed' || event.error === 'language-not-supported') {
      Alert.alert(t('dictation.title'), message);
    }
  });

  const selectedLanguage = useMemo(
    () => LANGUAGES.find(item => item.code === language) ?? LANGUAGES[0],
    [language],
  );
  const getLanguageTitle = (code: DictationLanguage | TextAssistLanguage) => {
    const key = typeof code === 'string' && code.includes('-')
      ? (LANGUAGES.find(item => item.code === code)?.key ?? 'fr')
      : code;
    return t(`dictation.languages.${key}`);
  };
  const selectedLanguageTitle = getLanguageTitle(language);

  const handleLanguageChange = (code: DictationLanguage) => {
    setLanguage(code);
    setDictationLanguageConfirmed(true);
    AsyncStorage.multiSet([
      [DICTATION_LANGUAGE_KEY, code],
      [DICTATION_LANGUAGE_CONFIRMED_KEY, '1'],
    ]).catch(() => {});
  };

  const handleSelectionChange = (event: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => {
    const nextSelection = event.nativeEvent.selection;
    setSelection(nextSelection);
    onSelectionChange?.(event);
  };

  const forceSelection = (nextSelection: SelectionRange) => {
    setSelection(nextSelection);
    selectionRef.current = nextSelection;
    setSelectionOverride(nextSelection);
    if (selectionTimerRef.current) {
      clearTimeout(selectionTimerRef.current);
    }
    selectionTimerRef.current = setTimeout(() => {
      setSelectionOverride(undefined);
      selectionTimerRef.current = null;
    }, 150);
  };

  const startDictation = async (languageOverride?: DictationLanguage) => {
    if (!mounted.current || !dictationEnabled || editable === false || starting || pendingRef.current) return;
    setHint(null);
    setDictationPickerOpen(false);

    if (recognizing && activeRef.current) {
      ExpoSpeechRecognitionModule.stop();
      return;
    }

    try {
      if (!ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
        Alert.alert(t('dictation.title'), t('dictation.unavailable'));
        return;
      }

      pendingRef.current = true;
      composer?.onActive(true);
      setStarting(true);
      const permissions = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!mounted.current) return;
      if (!permissions.granted) {
        composer?.onActive(false);
        setStarting(false);
        Alert.alert(t('dictation.title'), t('dictation.permissionText'));
        return;
      }

      activeRef.current = true;
      const activeLanguage = languageOverride ?? language;
      dictationRangeRef.current = clampSelection(selectionRef.current, valueRef.current);
      setHint(t('dictation.languageHint', { language: getLanguageTitle(activeLanguage) }));
      ExpoSpeechRecognitionModule.start({
        lang: activeLanguage,
        interimResults: true,
        continuous: false,
        maxAlternatives: 1,
        iosTaskHint: 'dictation',
        addsPunctuation: Platform.OS === 'ios',
      });
    } catch (err: any) {
      if (!mounted.current) return;
      composer?.onActive(false);
      activeRef.current = false;
      dictationRangeRef.current = null;
      setDictationPickerOpen(false);
      setStarting(false);
      setRecognizing(false);
      const message = err?.message ?? t('dictation.startError');
      setHint(message);
      Alert.alert(t('dictation.title'), message);
    } finally {
      pendingRef.current = false;
    }
  };

  const showControls = dictationEnabled && editable !== false;
  const showAssist = textAssistEnabled && editable !== false;
  const controlsDisabled = !showControls;
  const showDictationPicker = showControls && dictationPickerOpen && !recognizing;
  const assistSourceLanguage = useMemo(() => detectTextLanguage(value), [value]);

  const limitSuggestion = (text: string) => typeof maxLength === 'number' ? text.slice(0, maxLength) : text;

  const proposeTranslation = async (target: TextAssistLanguage) => {
    if (!showAssist || !value.trim()) return;
    setAssistBusy(true);
    setHint(null);
    try {
      const source = detectTextLanguage(value);
      const targetLabel = getLanguageTitle(target);
      if (source === target) {
        setAssistSuggestion(null);
        setHint(t('dictation.alreadyLanguage', { language: targetLabel }));
        return;
      }

      const advancedCacheKey = textAssistAdvancedCacheKey(value, target, source);
      const cachedAdvanced = await AsyncStorage.getItem(advancedCacheKey);
      if (cachedAdvanced) {
        setHint(t('dictation.azureCache'));
        setAssistSuggestion({ title: t('dictation.translationTitle', { language: targetLabel }), text: limitSuggestion(cachedAdvanced) });
        return;
      }

      const advanced = await requestAdvancedTranslation({
        text: value,
        target,
        source,
        context: textAssistContext,
      });

      if (advanced?.text) {
        AsyncStorage.setItem(advancedCacheKey, advanced.text).catch(() => {});
        setHint(t('dictation.azureOnline', { provider: advanced.provider }));
        setAssistSuggestion({ title: t('dictation.translationTitle', { language: targetLabel }), text: limitSuggestion(advanced.text) });
        return;
      }

      setHint(t('dictation.azureUnavailable'));
    } catch {
      setAssistSuggestion(null);
      setHint(t('dictation.azureUnavailable'));
    } finally {
      setAssistBusy(false);
    }
  };

  const applySuggestion = () => {
    if (!assistSuggestion) return;
    setPreviousText(value);
    onChangeText(assistSuggestion.text);
    setAssistSuggestion(null);
    setHint(t('dictation.replacedUndo'));
  };

  const restorePreviousText = () => {
    if (previousText == null) return;
    onChangeText(previousText);
    setPreviousText(null);
    setHint(t('dictation.restored'));
  };

  const handleAssistPress = () => {
    setDictationPickerOpen(false);
    setAssistExpanded(v => !v);
  };

  const openDictationPicker = () => {
    if (!showControls || recognizing || starting) return;
    if (composer) {
      Alert.alert(t('dictation.languageTitle'), t('dictation.languageSubtitle'), [
        ...LANGUAGES.map(item => ({
          text: getLanguageTitle(item.code),
          onPress: () => { if (mounted.current) handleDictationLanguagePick(item.code); },
        })),
        ...(Platform.OS === 'ios' ? [{ text: t('common.cancel'), style: 'cancel' as const }] : []),
      ], { cancelable: true });
      return;
    }
    setAssistExpanded(false);
    setDictationPickerOpen(true);
    setHint(t('dictation.chooseLanguage'));
  };

  const handleMicPress = () => {
    if (recognizing) {
      void startDictation();
      return;
    }
    if (starting) return;
    if (!dictationLanguageConfirmed && !composer) {
      openDictationPicker();
      return;
    }
    void startDictation();
  };

  const handleDictationLanguagePick = (code: DictationLanguage) => {
    handleLanguageChange(code);
    setAssistExpanded(false);
    setDictationPickerOpen(false);
    void startDictation(code);
  };

  return (
    <View style={[styles.container, containerStyle]}>
      <TextInput
        {...props}
        ref={inputRef}
        value={value}
        onChangeText={onChangeText}
        editable={editable && !(composer && (starting || recognizing))}
        maxLength={maxLength}
        onSelectionChange={handleSelectionChange}
        selection={selectionOverride}
        style={[style, inputStyle]}
      />
      {(showControls || showAssist) && (
        <View style={[styles.controls, controlsStyle, controlsDisabled && styles.controlsDisabled]}>
          {controlsLeading}
          {!compactControls && (hint ? <Text style={styles.hint} numberOfLines={2}>{hint}</Text> : <View style={{ flex: 1 }} />)}
          {previousText != null && (
            <TouchableOpacity
              style={styles.undoButton}
              onPress={restorePreviousText}
              accessibilityRole="button"
              accessibilityLabel={t('dictation.undoAccessibility')}
            >
              <Ionicons name="arrow-undo-outline" size={16} color={C.primary} />
            </TouchableOpacity>
          )}
          {showAssist && (
            <TouchableOpacity
              style={[styles.assistButton, assistExpanded && styles.assistButtonActive]}
              onPress={handleAssistPress}
              accessibilityRole="button"
              accessibilityLabel={t('dictation.translationAccessibility')}
            >
              {assistBusy ? (
                <ActivityIndicator size="small" color={assistExpanded ? '#fff' : C.primary} />
              ) : (
                <Ionicons name="sparkles-outline" size={16} color={assistExpanded ? '#fff' : C.primary} />
              )}
            </TouchableOpacity>
          )}
          {showControls && (
            <TouchableOpacity
              style={[
                styles.micButton,
                composer && styles.inlineMic,
                recognizing && styles.micButtonActive,
                controlsDisabled && styles.micButtonDisabled,
              ]}
              onPress={handleMicPress}
              onLongPress={openDictationPicker}
              disabled={controlsDisabled || starting}
              accessibilityRole="button"
              accessibilityLabel={recognizing ? t('dictation.stopAccessibility') : t('dictation.micAccessibility', { language: selectedLanguageTitle })}
              accessibilityHint={t('dictation.longPressHint')}
            >
              {starting ? (
                <ActivityIndicator size="small" color={composer ? C.primary : '#fff'} />
              ) : (
                <Ionicons name={recognizing ? 'stop' : 'mic'} size={composer ? 21 : 16}
                  color={composer && !recognizing ? C.primary : '#fff'} />
              )}
              {!composer && !starting && !recognizing ? (
                <View style={styles.micLanguageBadge}>
                  <Text style={styles.micLanguageBadgeText}>{selectedLanguage.label}</Text>
                </View>
              ) : null}
            </TouchableOpacity>
          )}
          {controlsTrailing}
        </View>
      )}
      {showDictationPicker ? (
        <View style={styles.dictationPicker}>
          <View style={styles.dictationPickerHeader}>
            <Text style={styles.dictationPickerTitle}>{t('dictation.languageTitle')}</Text>
            <Text style={styles.dictationPickerSubtitle}>
              {t('dictation.languageSubtitle')}
            </Text>
          </View>
          <View style={styles.dictationPickerOptions}>
            {LANGUAGES.map(item => {
              const active = item.code === language;
              return (
                <TouchableOpacity
                  key={item.code}
                  style={[styles.dictationLanguageChip, active && styles.dictationLanguageChipActive]}
                  onPress={() => handleDictationLanguagePick(item.code)}
                  accessibilityRole="button"
                  accessibilityLabel={t('dictation.startInLanguage', { language: getLanguageTitle(item.code) })}
                >
                  <View style={styles.dictationLanguageTopRow}>
                    <Ionicons
                      name={active ? 'checkmark-circle' : 'mic-outline'}
                      size={14}
                      color={active ? C.primary : C.textMuted}
                    />
                    <Text style={[styles.dictationLanguageChipLabel, active && styles.dictationLanguageChipLabelActive]}>
                      {item.label}
                    </Text>
                  </View>
                  <Text style={[styles.dictationLanguageChipTitle, active && styles.dictationLanguageChipTitleActive]}>
                    {getLanguageTitle(item.code)}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      ) : null}
      {!composer && compactControls && hint ? <Text style={styles.compactHint} numberOfLines={1}>{hint}</Text> : null}
      {showAssist && assistExpanded && (
        <View style={styles.assistPanel}>
          <View style={styles.assistHeader}>
            <Text style={styles.assistTitle}>{t('dictation.translation')}</Text>
            <Text style={styles.assistSource}>{t('dictation.source', { language: assistSourceLanguage.toUpperCase() })}</Text>
          </View>
          <View style={styles.assistActions}>
            {TEXT_ASSIST_LANGUAGES.map(item => (
              <TouchableOpacity
                key={item.code}
                style={styles.assistChip}
                onPress={() => proposeTranslation(item.code)}
                disabled={assistBusy || !value.trim()}
                accessibilityRole="button"
                accessibilityLabel={t('dictation.translateTo', { language: getLanguageTitle(item.code) })}
              >
                <Ionicons name="language-outline" size={13} color={C.primary} />
                <Text style={styles.assistChipText}>{item.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
          {assistSuggestion && (
            <View style={styles.suggestionCard}>
              <Text style={styles.suggestionTitle}>{assistSuggestion.title}</Text>
              <Text style={styles.suggestionText} numberOfLines={4}>{assistSuggestion.text}</Text>
              <View style={styles.suggestionActions}>
                <TouchableOpacity style={styles.suggestionCancel} onPress={() => setAssistSuggestion(null)}>
                  <Text style={styles.suggestionCancelText}>{t('common.cancel')}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.suggestionApply} onPress={applySuggestion}>
                  <Text style={styles.suggestionApplyText}>{t('dictation.replace')}</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      )}
    </View>
  );
});

export default DictationTextInput;

const styles = StyleSheet.create({
  container: { width: '100%' },
  controls: { flexWrap: 'wrap',
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  controlsDisabled: { opacity: 0.55 },
  hint: {
    flex: 1,
    color: C.textMuted,
    fontSize: 11,
    fontFamily: 'Inter_400Regular',
  },
  compactHint: {
    marginTop: 5,
    color: C.textMuted,
    fontSize: 11,
    fontFamily: 'Inter_400Regular',
  },
  dictationPicker: {
    marginTop: 8,
    borderWidth: 1,
    borderColor: C.primary + '24',
    borderRadius: 16,
    backgroundColor: '#fff',
    padding: 10,
    gap: 10,
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 3,
  },
  dictationPickerHeader: {
    gap: 2,
  },
  dictationPickerTitle: {
    color: C.text,
    fontSize: 13,
    fontFamily: 'Inter_700Bold',
  },
  dictationPickerSubtitle: {
    color: C.textMuted,
    fontSize: 11,
    fontFamily: 'Inter_400Regular',
    lineHeight: 15,
  },
  dictationPickerOptions: {
    flexDirection: 'row',
    gap: 8,
  },
  dictationLanguageChip: {
    flex: 1,
    minHeight: 50,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: C.border,
    backgroundColor: C.surface2,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
    paddingVertical: 7,
    gap: 3,
  },
  dictationLanguageChipActive: {
    borderColor: C.primary,
    backgroundColor: C.primary + '12',
  },
  dictationLanguageTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  dictationLanguageChipLabel: {
    color: C.textSub,
    fontSize: 12,
    fontFamily: 'Inter_700Bold',
  },
  dictationLanguageChipLabelActive: {
    color: C.primary,
  },
  dictationLanguageChipTitle: {
    color: C.textMuted,
    fontSize: 10,
    fontFamily: 'Inter_600SemiBold',
  },
  dictationLanguageChipTitleActive: {
    color: C.primary,
  },
  micButton: {
    width: 48,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: C.primary,
    position: 'relative',
  },
  inlineMic: { width: 44, height: 44, borderRadius: 22, backgroundColor: C.primaryBg },
  micButtonActive: {
    backgroundColor: C.open,
  },
  micButtonDisabled: {
    backgroundColor: C.textMuted,
  },
  micLanguageBadge: {
    position: 'absolute',
    top: -5,
    right: -6,
    minWidth: 19,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 3,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: '#fff',
    backgroundColor: C.surface2,
  },
  micLanguageBadgeText: {
    color: C.primary,
    fontSize: 8,
    fontFamily: 'Inter_700Bold',
  },
  undoButton: {
    width: 48,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: C.border,
    backgroundColor: '#fff',
  },
  assistButton: {
    width: 48,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: C.primary + '35',
    backgroundColor: C.primary + '10',
  },
  assistButtonActive: {
    backgroundColor: C.primary,
    borderColor: C.primary,
  },
  assistPanel: {
    marginTop: 8,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 12,
    backgroundColor: '#fff',
    padding: 10,
    gap: 8,
  },
  assistHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  assistTitle: {
    color: C.text,
    fontSize: 12,
    fontFamily: 'Inter_700Bold',
  },
  assistSource: {
    color: C.textMuted,
    fontSize: 10,
    fontFamily: 'Inter_600SemiBold',
    textTransform: 'uppercase',
  },
  assistActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  assistChip: {
    minHeight: 30,
    borderRadius: 9,
    paddingHorizontal: 9,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderWidth: 1,
    borderColor: C.primary + '25',
    backgroundColor: C.primary + '08',
  },
  assistChipText: {
    color: C.primary,
    fontSize: 11,
    fontFamily: 'Inter_700Bold',
  },
  suggestionCard: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: C.border,
    backgroundColor: C.surface2,
    padding: 10,
    gap: 7,
  },
  suggestionTitle: {
    color: C.text,
    fontSize: 12,
    fontFamily: 'Inter_700Bold',
  },
  suggestionText: {
    color: C.textSub,
    fontSize: 12,
    fontFamily: 'Inter_400Regular',
    lineHeight: 18,
  },
  suggestionActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
  suggestionCancel: {
    minHeight: 32,
    paddingHorizontal: 12,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: C.border,
    backgroundColor: '#fff',
  },
  suggestionCancelText: {
    color: C.textSub,
    fontSize: 12,
    fontFamily: 'Inter_600SemiBold',
  },
  suggestionApply: {
    minHeight: 32,
    paddingHorizontal: 12,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: C.primary,
  },
  suggestionApplyText: {
    color: '#fff',
    fontSize: 12,
    fontFamily: 'Inter_700Bold',
  },
});
