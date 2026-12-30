#!/usr/bin/env bash
# Run only against the disposable PostgreSQL 17 fixture after installing the fence.
set -euo pipefail

[[ ${PGDATABASE:-} == bt_v3_test && -z ${PGSERVICE:-} && -z ${PGHOSTADDR:-} ]] ||
  { echo 'Expected PGDATABASE=bt_v3_test and a direct local connection.' >&2; exit 1; }
case ${PGHOST:-} in
  ''|/*|localhost|127.0.0.1|::1) ;;
  *) echo 'Refusing to run against a remote database.' >&2; exit 1 ;;
esac
export LC_ALL=C PGUSER=postgres PGCONNECT_TIMEOUT=5
export PGOPTIONS='-c statement_timeout=25000 -c lock_timeout=15000 -c idle_in_transaction_session_timeout=30000'
export PGAPPNAME="bt_v3_test_$$"
sql=(psql -X -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -qAt)
query() { "${sql[@]}" -c "$1"; }
org=00000000-0000-0000-0000-000000000001
activate="UPDATE private.plan_v3_fence SET org='$org', site='site' WHERE singleton;"
disable='UPDATE private.plan_v3_fence SET org=NULL, site=NULL WHERE singleton;'
[[ $(query "SELECT current_database()='bt_v3_test' AND current_user='postgres'
   AND current_setting('server_version_num')::int / 10000 = 17
   AND (SELECT count(*) FROM information_schema.columns
        WHERE table_schema='public' AND table_name='reserves')=5
   AND EXISTS (SELECT FROM private.plan_v3_fence WHERE singleton AND org IS NULL AND site IS NULL)
   AND EXISTS (SELECT FROM public.reserves WHERE id='pin' AND organization_id='$org'
               AND chantier_id='site' AND plan_id='p');") == t ]] ||
  { echo 'Missing disposable fixture or fence already active.' >&2; exit 1; }

tmp=$(mktemp -d)
mkfifo "$tmp/in"
holder= waiter=
cleanup() {
  local pid
  for pid in "$holder" "$waiter"; do
    if [[ -n $pid ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  done
  query "$disable"
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
fail() { echo "$1" >&2; cat "$tmp"/*.log >&2; exit 1; }

# Keep one transaction open via a FIFO until the observer sees a real lock wait.
hold() {
  : >"$tmp/holder.log"
  PGAPPNAME="${PGAPPNAME}_holder" stdbuf -oL "${sql[@]}" <"$tmp/in" >"$tmp/holder.log" 2>&1 &
  holder=$!
  exec 3>"$tmp/in"
  printf '%s\n' "$1" '\echo READY' >&3
  local deadline=$((SECONDS + 8))
  until grep -qx READY "$tmp/holder.log"; do
    if (( SECONDS >= deadline )) || ! kill -0 "$holder" 2>/dev/null; then fail 'Holder never became ready'; fi
    sleep 0.05
  done
}
contend() {
  PGAPPNAME="${PGAPPNAME}_waiter" "${sql[@]}" 3>&- >"$tmp/waiter.log" 2>&1 <<<"$1" &
  waiter=$!
  local deadline=$((SECONDS + 8))
  until [[ $(query "SELECT EXISTS (
    SELECT FROM pg_stat_activity h, pg_stat_activity w
    WHERE h.application_name='${PGAPPNAME}_holder' AND w.application_name='${PGAPPNAME}_waiter'
      AND h.datname=current_database() AND w.datname=h.datname
      AND w.wait_event_type='Lock' AND h.pid=ANY(pg_blocking_pids(w.pid)));") == t ]]; do
    if (( SECONDS >= deadline )) || ! kill -0 "$waiter" 2>/dev/null; then fail 'Expected a lock wait'; fi
    sleep 0.05
  done
}
expect_exit() {
  local role=$1 state=$2 rc=0
  wait "${!role}" || rc=$?
  printf -v "$role" ''
  if [[ $state == OK ]]; then
    (( rc == 0 )) || fail "$role should have succeeded"
  else
    [[ $rc == 3 ]] && grep -Eq "ERROR: +$state:" "$tmp/$role.log" || fail "$role expected SQLSTATE $state"
  fi
}
release() {
  printf '%s\n' "$1" '\q' >&3
  exec 3>&-
  expect_exit holder "${2:-OK}"
}
verify() {
  [[ $(query "SELECT EXISTS (SELECT FROM public.reserves WHERE id='pin' AND title='$1')
         AND EXISTS (SELECT FROM private.plan_v3_fence WHERE singleton AND ($2));") == t ]] ||
    fail 'Unexpected committed reservation or fence state'
}
enabled="org='$org' AND site='site'"
disabled='org IS NULL AND site IS NULL'

hold "BEGIN; UPDATE public.reserves SET title='in_flight' WHERE id='pin';"
contend "$activate"
release 'COMMIT;'
expect_exit waiter OK
verify in_flight "$enabled"
echo 'ok - activation waited for the in-flight reservation'
query "$disable"

hold "BEGIN; $activate"
contend "UPDATE public.reserves SET title='obsolete' WHERE id='pin';"
release 'COMMIT;'
expect_exit waiter 55000
verify in_flight "$enabled"
echo 'ok - pending write rejected after activation committed'
query "$disable"

hold 'BEGIN ISOLATION LEVEL REPEATABLE READ; SELECT org FROM private.plan_v3_fence WHERE singleton;'
query "$activate"
release "UPDATE public.reserves SET title='stale_snapshot' WHERE id='pin'; COMMIT;" 40001
verify in_flight "$enabled"
echo 'ok - previous snapshot could not bypass activation'
query "$disable"

hold "BEGIN; $activate"
contend "UPDATE public.reserves SET title='after_rollback' WHERE id='pin';"
release 'ROLLBACK;'
expect_exit waiter OK
verify after_rollback "$disabled"
echo 'ok - rollback released the waiting writer and left the fence disabled'
