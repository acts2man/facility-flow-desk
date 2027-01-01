-- esign_request.provider may now also be 'signwell' (PandaDoc stays the default provider).
-- Only the CHECK changes; no row is touched. Access is unchanged (RLS on, service role only).
set local lock_timeout = '3s';
alter table public.esign_request drop constraint if exists esign_request_provider_check;
alter table public.esign_request add constraint esign_request_provider_check check (provider in ('pandadoc', 'signwell'));
