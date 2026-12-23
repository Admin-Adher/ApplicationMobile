import { useEffect, useRef } from 'react';
import type { Lang } from '../../../../lib/copilot/contracts';
import { translate } from './copy';

type Speech = {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: (event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void;
  onend: () => void; onerror: () => void;
  start: () => void; stop: () => void; abort: () => void;
};
type SpeechConstructor = new () => Speech;
type SpeechWindow = Window & { SpeechRecognition?: SpeechConstructor; webkitSpeechRecognition?: SpeechConstructor };

export default function SpeechButton({ lang, listening, onListening, onText, onFailure, compact, disabled }: {
  compact?: boolean; disabled?: boolean;
  lang: Lang; listening: boolean; onListening: (v: boolean) => void; onText: (text: string) => void; onFailure: () => void;
}) {
  const recognition = useRef<Speech | null>(null);
  const t = translate(lang);
  const Speech = (window as SpeechWindow).SpeechRecognition ?? (window as SpeechWindow).webkitSpeechRecognition;
  useEffect(() => () => {
    const current = recognition.current;
    recognition.current = null;
    current?.abort();
  }, []);
  if (!Speech && !compact) return <small>{t('voiceFallback')}</small>;
  const label = t(listening ? 'stop' : 'voice');
  return <button type="button" aria-pressed={listening} disabled={disabled}
    aria-label={label} title={!Speech ? t('voiceFallback') : label} onClick={() => {
    if (!Speech) { onFailure(); return; }
    if (recognition.current) { recognition.current.stop(); return; }
    if (!window.confirm(t('voiceConfirm'))) return;
    try {
      const session = new Speech();
      recognition.current = session;
      session.lang = ({ fr: 'fr-FR', en: 'en-GB', es: 'es-ES' })[lang];
      session.continuous = true;
      session.interimResults = false;
      session.onresult = event => {
        if (recognition.current !== session) return;
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          if (result.isFinal && result[0]?.transcript) onText(result[0].transcript.trim());
        }
      };
      session.onend = () => {
        if (recognition.current !== session) return;
        recognition.current = null;
        onListening(false);
      };
      session.onerror = () => {
        if (recognition.current !== session) return;
        session.onend();
        onFailure();
      };
      session.start();
      onListening(true);
    } catch { recognition.current = null; onListening(false); onFailure(); }
  }}>
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {listening ? <rect x="5" y="5" width="14" height="14" rx="3" fill="currentColor"/> :
        <path d="M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6" />}
    </svg>
    {!compact && label}
  </button>;
}
