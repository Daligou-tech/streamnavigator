-- Where a favorite show airs, set only when TVmaze's date for it could not be
-- tied to the service the customer tagged it to. See confirmOn() in
-- navigator-streaming-engine.js.
alter table public.favorite_watches add column if not exists airs_on text;
