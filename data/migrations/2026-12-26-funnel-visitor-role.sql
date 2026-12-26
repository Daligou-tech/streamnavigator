-- 2026-12-26 — the optional "Who are you?" answer on /condo-reserve-requirement
--
-- Why: tells us whether associations and agents use the calculator, not only
-- buyers. One of six fixed values, on its own row, with no visitor id. Until
-- this runs, those rows are refused and every other event is unaffected.

alter table public.funnel_events add column if not exists visitor_role text
  check (visitor_role in ('buyer', 'agent', 'association', 'lender', 'attorney', 'other'));

alter table public.funnel_events drop constraint if exists funnel_events_event_check;
alter table public.funnel_events add constraint funnel_events_event_check
  check (event in ('view', 'check_started', 'check_completed', 'check_unavailable', 'checkout', 'visitor_role'));
