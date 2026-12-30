// Supplemental veto for a technical connection. NOINHERIT does not remove
// privileges granted to PUBLIC. Never inspect the queue or its contents.
// Check effective privileges, including column grants and pg_net upgrades.
export const networkIsolated=`not exists (
  select from pg_catalog.pg_namespace n where n.nspname='net' and (
    pg_catalog.has_schema_privilege(session_user,n.oid,'CREATE')
    or (pg_catalog.has_schema_privilege(session_user,n.oid,'USAGE') and (
      exists (select from pg_catalog.pg_class c where c.relnamespace=n.oid and
        case when c.relkind='S' then pg_catalog.has_sequence_privilege(session_user,c.oid,'SELECT,UPDATE,USAGE')
        when c.relkind in ('r','p','v','m','f') then
          pg_catalog.has_table_privilege(session_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
          or pg_catalog.has_any_column_privilege(session_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
        else false end)
      or exists (select from pg_catalog.pg_proc p where p.pronamespace=n.oid
        and pg_catalog.has_function_privilege(session_user,p.oid,'EXECUTE'))
    ))
  )
)`;
