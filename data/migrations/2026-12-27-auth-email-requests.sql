-- 2026-12-27 — limits on the account emails sent by api/auth-email.js
--
-- One row per sign-up or password-reset request, so requests can be counted
-- per address, per connection and per day. Email and IP are stored only as
-- salted hashes, and api/auth-email.js deletes rows after a day. RLS is on with
-- no policies: only the service role can read or write it.

create table if not exists public.auth_email_requests (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  email_hash text not null,
  ip_hash text not null
);

create index if not exists auth_email_requests_created_at_idx on public.auth_email_requests (created_at);

alter table public.auth_email_requests enable row level security;
