-- 2027-01-02 — the visit counter and the unsubscribe form without a server
--
-- Why: the site is now plain files, so the browser calls these two functions
-- with the public key. RLS stays on with no policies: that key still can't
-- read either table, and can write only what the functions accept.

-- Anything that is not an expected event is ignored, and a tag that could hold
-- an email address or a sentence is dropped. At most 5,000 rows a day, so a
-- script cannot fill the database.
create or replace function public.log_visit(visit jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  page constant text := '^/[a-z0-9-]{0,64}(/[0-9]{5})?$';
  tag constant text := '^[A-Za-z0-9._-]{1,64}$';
  who constant text := visit->>'visitor_role';
begin
  if (visit->>'path') !~ page or visit->>'path' is null then return; end if;
  if visit->>'event' = 'visitor_role' then
    if who is null or who not in ('buyer', 'agent', 'association', 'lender', 'attorney', 'other') then return; end if;
  elsif visit->>'event' is distinct from 'view' then
    return;
  end if;
  if (select count(*) from public.funnel_events where created_at > now() - interval '1 day') >= 5000 then return; end if;

  insert into public.funnel_events (event, path, is_landing, landing_path, referrer_host,
    utm_source, utm_medium, utm_campaign, utm_content, internal, visitor_role)
  values (visit->>'event', visit->>'path', coalesce(visit->'is_landing' = 'true', false),
    case when visit->>'landing_path' ~ page then visit->>'landing_path' end,
    case when visit->>'referrer_host' ~ '^[a-z0-9.-]{1,100}$' then visit->>'referrer_host' end,
    case when visit->>'utm_source' ~ tag then visit->>'utm_source' end,
    case when visit->>'utm_medium' ~ tag then visit->>'utm_medium' end,
    case when visit->>'utm_campaign' ~ tag then visit->>'utm_campaign' end,
    case when visit->>'utm_content' ~ tag then visit->>'utm_content' end,
    coalesce(visit->'internal' = 'true', false),
    case when visit->>'event' = 'visitor_role' then who end);
end $$;

-- Says 'ok' whether or not the address was already there, so nobody can learn
-- who is on the list. Anyone may add any address: see api/unsubscribe.js.
create or replace function public.unsubscribe(email text, campaign text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare
  address constant text := lower(trim($1));
begin
  if address is null or length(address) > 320 or address !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then return 'invalid'; end if;
  if (select count(*) from public.suppression_list where created_at > now() - interval '1 hour') >= 200 then return 'busy'; end if;
  insert into public.suppression_list (email, source, campaign)
  values (address, 'unsubscribe_page', nullif(left(trim($2), 120), ''))
  on conflict do nothing;
  return 'ok';
end $$;

revoke all on function public.log_visit(jsonb), public.unsubscribe(text, text) from public, authenticated;
grant execute on function public.log_visit(jsonb), public.unsubscribe(text, text) to anon;
