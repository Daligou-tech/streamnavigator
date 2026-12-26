-- The last seven days' funnel, by product and traffic source. Read-only.
-- Run it in the Supabase SQL editor. Change the interval for a longer window.
--
-- visits      = page views that arrived from outside the site
-- turned_away = refused because reports could not be generated at that moment
-- Our own browsing (opened once with ?internal=1) and test-address submissions
-- are excluded. A paid order with no checkout event (script blocked) shows
-- under source '(untracked)' rather than disappearing.
-- Streaming's $19.99/year payments are not in navigator_submissions: count
-- those in Stripe. Its checkout column counts clicks, without a submission.
-- subscriptions, home-savings and government-money score answers live as they
-- are typed, so they report check_started but never check_completed.
with e as (
  select *, coalesce(utm_source, referrer_host, '(direct)') as source
  from public.funnel_events
  where created_at >= now() - interval '7 days' and not internal
),
steps as (
  select coalesce(product, '(site pages)') as product, source,
         count(*) filter (where event = 'view' and is_landing) as visits,
         count(*) filter (where event = 'view') as views,
         count(*) filter (where event = 'check_started') as checks_started,
         count(*) filter (where event = 'check_completed') as checks_completed,
         count(*) filter (where event = 'check_unavailable') as turned_away,
         count(*) filter (where event = 'checkout') as checkouts,
         0::bigint as paid, 0::bigint as delivered, 0::bigint as revenue_cents
  from e group by 1, 2
),
orders as (
  select s.product, coalesce(c.source, '(untracked)') as source,
         0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint,
         count(*), count(*) filter (where s.status = 'complete'),
         sum(s.price_cents)::bigint
  from public.navigator_submissions s
  left join lateral (
    select coalesce(f.utm_source, f.referrer_host, '(direct)') as source, f.internal
    from public.funnel_events f
    where f.submission_id = s.id and f.event = 'checkout'
    order by f.created_at desc limit 1
  ) c on true
  where s.created_at >= now() - interval '7 days'
    and s.stripe_checkout_session_id is not null and s.price_cents > 0
    and not coalesce(s.is_test, false) and not coalesce(c.internal, false)
  group by 1, 2
)
select product, source,
       sum(visits) as visits, sum(views) as views,
       sum(checks_started) as checks_started, sum(checks_completed) as checks_completed,
       sum(turned_away) as turned_away, sum(checkouts) as checkouts, sum(paid) as paid, sum(delivered) as delivered,
       round(sum(revenue_cents) / 100.0, 2) as revenue_usd
from (select * from steps union all select * from orders) t
group by 1, 2
order by paid desc, checkouts desc, visits desc;
