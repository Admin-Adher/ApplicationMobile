import { createContext, useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, Platform, useWindowDimensions, type KeyboardEvent, type ScrollView, type TextInput, type View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fieldScroll, sheetMetrics } from '../../lib/copilot/keyboard';

type Field = TextInput | null;
export const SheetFocus = createContext<{ focus: (input: Field) => void; maxHeight: number }>({
  focus: () => undefined, maxHeight: 360,
});

export function useSheetKeyboard(visible: boolean) {
  const { height, width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [windowHeight, setWindowHeight] = useState(height);
  const [keyboardTop, setKeyboardTop] = useState<number | null>(null);
  const scroll = useRef<ScrollView>(null);
  const viewport = useRef<View>(null);
  const offset = useRef(0);
  const field = useRef<Field>(null);
  const frame = useRef(0);
  const metrics = sheetMetrics(windowHeight, keyboardTop, insets.top, insets.bottom);
  const reveal = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const input = field.current;
      const view = scroll.current;
      if (!input || !view || input.isFocused?.() === false) return;
      viewport.current?.measureInWindow((_x, y, _w, h) => {
        if (!h || view !== scroll.current || input !== field.current) return;
        input.measureInWindow((_left, top, _width, size) => {
          if (!size || view !== scroll.current || input !== field.current) return;
          const next = fieldScroll(offset.current, y, h, top, size);
          if (Math.abs(offset.current - next) > 1) view.scrollTo({ y: next, animated: false });
        });
      });
    });
  }, []);
  const focus = useCallback((input: Field) => {
    field.current = input;
    reveal();
  }, [reveal]);

  useEffect(() => {
    if (!visible) return;
    const show = (event: KeyboardEvent) => setKeyboardTop(event.endCoordinates.screenY);
    const hide = () => setKeyboardTop(null);
    const listeners = [
      Keyboard.addListener('keyboardDidShow', show),
      Keyboard.addListener('keyboardDidHide', hide),
    ];
    if (Platform.OS === 'ios') {
      listeners.push(Keyboard.addListener('keyboardWillChangeFrame', show));
      listeners.push(Keyboard.addListener('keyboardWillHide', hide));
    }
    setKeyboardTop(Keyboard.metrics?.()?.screenY ?? null);
    return () => {
      listeners.forEach(s => s.remove());
      cancelAnimationFrame(frame.current);
      field.current = null;
      offset.current = 0;
    };
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    // The IME can finish its animation after both the focus and layout events.
    reveal();
    const timer = setTimeout(reveal, 240);
    return () => clearTimeout(timer);
  }, [visible, metrics.height, keyboardTop, width, reveal]);

  return { ...metrics, setWindowHeight, scroll, viewport, offset, focus, reveal,
    compact: metrics.editing || metrics.height < 410, tiny: metrics.height < 235,
    left: insets.left, right: insets.right };
}
