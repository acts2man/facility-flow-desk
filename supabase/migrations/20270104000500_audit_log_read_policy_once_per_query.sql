-- /audit-log never finished loading (seen 2026-12-31, app_manager login).
-- The read policy on audit_log called _can_read_audit_log() bare, so Postgres ran its
-- user_profile / functional_assignment lookup once for EVERY audit row the list function
-- scanned (about 115,000 rows, and twice per page: the list and the facet sample).
-- Wrapping the call in (select ...) makes it an init-plan: asked once per query.
-- WHO may read does not change: same function, same result, same roles. No row is touched.
set local lock_timeout = '3s';

alter policy audit_log_read_restricted on public.audit_log
  using ((select public._can_read_audit_log()));
