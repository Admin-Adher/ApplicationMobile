// One mounted image. Native decode and layout can finish in either order.
// Hold only the pending aspect and a per-source identity, never page bytes.
export function planImageLayout() {
  let measured = false;
  let waiting: { id: object; aspect: number } | undefined;
  function clear() { waiting = undefined; }
  function layout(id: object, width: number, height: number) {
    measured = width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height);
    if (!measured) return;
    const pending = waiting;
    clear();
    return pending?.id === id ? pending.aspect : undefined;
  }
  function decoded(id: object, width: number, height: number) {
    clear();
    const aspect = width / height;
    if (!(width > 0 && height > 0 && Number.isFinite(aspect) && aspect > 0)) return null;
    if (measured) return aspect;
    waiting = { id, aspect };
  }
  return { layout, decoded, clear };
}
