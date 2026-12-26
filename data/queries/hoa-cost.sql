-- What each HOA free check and paid report cost in model tokens. Read-only.
-- Rows written before 2026-12-26 have no usage recorded and are left out.
-- A paid report has one step per document plus the synthesis. Attempts that
-- failed are not counted, so a report that needed retries cost more than this.
with u as (
  select id, created_at, is_test, 'free check' as kind,
         jsonb_build_array(form_data #> '{model_usage,free_check}') as steps
  from public.navigator_submissions
  where form_data #> '{model_usage,free_check}' is not null
  union all
  select id, created_at, is_test, 'paid report', form_data #> '{model_usage,report}'
  from public.navigator_submissions
  where form_data #> '{model_usage,report}' is not null
)
select kind, id, created_at::date as day, is_test,
       count(*) as steps,
       sum((s ->> 'calls')::int) as model_calls,
       sum((s ->> 'input')::bigint) as input_tokens,
       sum((s ->> 'output')::bigint) as output_tokens,
       round(sum((s ->> 'usd')::numeric), 2) as cost_usd
from u, jsonb_array_elements(u.steps) s
group by 1, 2, 3, 4
order by day desc, kind;
