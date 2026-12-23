// Some Android windows resize for the IME, others draw behind it. Use only
// the overlap still present after the native window's latest layout.
export function sheetMetrics(windowHeight: number, keyboardTop: number | null, topInset: number, bottomInset: number) {
  const editing = keyboardTop !== null && keyboardTop > 0;
  const bottom = editing ? Math.max(0, windowHeight - keyboardTop) : bottomInset;
  const top = Math.max(topInset, editing ? 0 : 12);
  return { top, bottom, editing, height: Math.max(0, windowHeight - top - bottom) };
}

export function fieldScroll(offset: number, viewTop: number, viewHeight: number, fieldTop: number, fieldHeight: number) {
  const top = viewTop + 8;
  const delta = fieldTop < top || fieldHeight > viewHeight - 16 ? fieldTop - top :
    Math.max(0, fieldTop + fieldHeight - (viewTop + viewHeight - 8));
  return Math.max(0, offset + delta);
}
