-- 2026-12-26 — first-party funnel measurement
--
-- Why: nothing recorded a visit, so nobody could say whether a page with no
-- sales had no visitors or visitors who left. Written only by api/funnel.js
-- with the service role; RLS is on with no policies, so the browser's key can
-- neither read nor write it.
--
-- Holds no IP address, no cookie or visitor id, no email and no form contents.
-- submission_id is set only on 'checkout'. It is what joins a visit's source to
-- the paid and delivered steps, which already live in navigator_submissions
-- and are deliberately not logged a second time here.

create table if not exists public.funnel_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  event text not null check (event in ('view', 'check_started', 'check_completed', 'check_unavailable', 'checkout')),
  path text not null,
  product text,
  is_landing boolean not null default false,
  landing_path text,
  referrer_host text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  internal boolean not null default false,
  submission_id uuid
);

create index if not exists funnel_events_created_at_idx on public.funnel_events (created_at);
create index if not exists funnel_events_submission_idx on public.funnel_events (submission_id)
  where submission_id is not null;

alter table public.funnel_events enable row level security;
