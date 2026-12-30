type Authority = Record<string, unknown> | null;
type Read = () => Promise<Authority>;
type Source = 'getSession' | 'INITIAL_SESSION';
type Session = { user?: { id?: string }; access_token?: string };

export type FirstProfileRead = (read: Read) => Promise<Authority>;
export class SupersededStartupRead extends Error {}

// The storage restore, getSession and the first auth event may settle in
// any order. Ignore late bootstrap results after a newer authority wins.
export function createBootstrapOwnership() {
  let active = true;
  let initial: { owner: string; token: string } | undefined;
  let checkingOwner: string | undefined;
  function invalidate() {
    active = false;
    initial = undefined;
  }
  function observeInitial(session: Session | null) {
    if (!active) return;
    const owner = session?.user?.id, token = session?.access_token;
    if (!owner || !token || initial) return invalidate();
    initial = { owner, token };
  }
  function current(session: Session | null) {
    if (!active) return false;
    const owner = session?.user?.id;
    if (initial && (owner !== initial.owner || session?.access_token !== initial.token)) return false;
    if (owner) checkingOwner = owner;
    return true;
  }
  function canRestore(owner: string) {
    return active && (!initial || initial.owner === owner) && (!checkingOwner || checkingOwner === owner);
  }
  return { observeInitial, current, canRestore, invalidate };
}

// One provider mount, one pair of startup callers. Never share a completed
// read or a write. The session token is compared locally, never sent or logged.
export function createStartupProfileRead() {
  let closed = false;
  let joined = false;
  let invalidated = false;
  let pending: { source: Source; owner: string; token: string; result: Promise<Authority> } | undefined;

  // Stop new joins at the first write or profile event. Only an auth
  // transition or disposal should also invalidate an already joined pair.
  function close() {
    closed = true;
    pending = undefined;
  }

  function invalidate() {
    invalidated = true;
    close();
  }

  function forSession(source: Source, session: Session): FirstProfileRead | undefined {
    if (closed) return;
    const owner = session?.user?.id;
    const token = session?.access_token;
    if (typeof owner !== 'string' || !owner.trim() || typeof token !== 'string' || !token.trim()) {
      close();
      return;
    }
    return read => {
      if (closed) return read();
      if (pending) {
        const first = pending;
        close();
        if (first.source !== source && first.owner === owner && first.token === token) {
          joined = true;
          return first.result;
        }
        return read();
      }
      const result = read().then(row => {
        if (joined && row && row.id !== owner) throw new SupersededStartupRead();
        return row;
      }).finally(() => {
        close();
        // An old success or failure must not restore a logged-out user,
        // begin profile setup, or sign out a newly authenticated account.
        if (joined && invalidated) throw new SupersededStartupRead();
      });
      pending = { source, owner, token, result };
      return result;
    };
  }
  return { forSession, close, invalidate };
}
