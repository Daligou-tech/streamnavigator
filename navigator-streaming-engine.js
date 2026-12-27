/* =========================================================================
   navigator-streaming-engine.js — the whole product, in one file.

   StreamNavigator answers one question per subscription:

       Should I be paying for this right now, and if not, when do I
       start again?

   Everything here exists to answer that with a DATE and a DOLLAR FIGURE
   the customer can check. There is no scoring, no "how often do you watch
   it" slider, no AI. A recommendation is a function of three facts:

       1. what the customer said they watch
       2. when that content is actually on (TVmaze, free, public)
       3. when the customer's next charge lands

   Loaded as a plain script (sets window.StreamingEngine) and as a CommonJS
   module (for the test suite). No dependencies, no key, no paid data.

   PRICING. Every figure is a US list price read on the service's own page
   (`source`) on the day in `checked`. A price we could not confirm there is
   null, and the pages say so instead of showing one. There is no pricing API
   for these services, so re-pricing means re-running that check by hand.
   ========================================================================= */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.StreamingEngine = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const CATALOG_VERIFIED = '2026-12-27';

  // What StreamNavigator itself costs. One tier. Read by the pages and by
  // tests/streaming-claims.test.js so the number cannot drift between them.
  const PRICING = {
    annualCents: 1999,
    label: '$19.99',
    period: 'per year',
    // A customer should feel they are keeping much more than they pay. At
    // $19.99 an average household clears roughly 6:1 and a heavy one 15:1.
    // Above ~$29/yr the median household drops under 4:1 and the product
    // starts losing to a calendar reminder, which is free.
    maxDefensibleCents: 2900,
  };

  const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];

  /* -----------------------------------------------------------------------
     canPause — whether the service offers a real pause/hold, or whether
     "suspending" actually means cancelling and resubscribing.

     This changes the advice, so it is worth carrying. On a cancel-only
     service the customer keeps access to the end of the period they have
     already paid for, which is why the recommendation is always dated to
     the renewal rather than "do it now". Checked by hand; services change
     these policies, so it is stated as guidance, not gospel.
     ----------------------------------------------------------------------- */
  const SERVICES = {
    netflix: { id:'netflix', name:'Netflix', source:'help.netflix.com', checked:'2026-10-26', canPause:false,
      tiers:[ {id:'ads', name:'Standard with Ads', price:8.99, adFree:false, streams:2},
              {id:'standard', name:'Standard', price:19.99, adFree:true, streams:2},
              {id:'premium', name:'Premium', price:26.99, adFree:true, streams:4} ],
      sports:[], kidFriendly:true,
      flagship:['stranger things','wednesday','squid game','the crown','bridgerton','emily in paris','outer banks'] },

    max: { id:'max', name:'HBO Max', source:'hbomax.com', checked:'2026-12-27', canPause:false,
      tiers:[ {id:'ads', name:'Basic with Ads', price:10.99, adFree:false, streams:2},
              {id:'adfree', name:'Standard', price:18.49, adFree:true, streams:2},
              {id:'ultimate', name:'Premium', price:22.99, adFree:true, streams:4} ],
      sports:['nhl','mlb','college'], kidFriendly:false,
      flagship:['house of the dragon','the last of us','euphoria','the white lotus','hacks','peacemaker'] },

    hulu: { id:'hulu', name:'Hulu', source:'hulu.com', checked:'2026-12-26', canPause:true,
      tiers:[ {id:'ads', name:'With Ads', price:12.49, adFree:false, streams:2},
              {id:'noads', name:'No Ads', price:21.49, adFree:true, streams:2} ],
      sports:[], kidFriendly:false,
      flagship:['the bear','only murders in the building','shogun','american horror story',"handmaid's tale"] },

    // Disney+ collapsed its middle tier: the current standalone lineup is
    // Basic (with ads) and Premium (no ads).
    disney: { id:'disney', name:'Disney+', source:'disneyplus.com', checked:'2026-12-26', canPause:false,
      tiers:[ {id:'ads', name:'Basic with Ads', price:12.49, adFree:false, streams:2},
              {id:'premium', name:'Premium (No Ads)', price:21.49, adFree:true, streams:4} ],
      sports:['college'], kidFriendly:true,
      flagship:['the mandalorian','andor','loki','moana','marvel','star wars','percy jackson'] },

    paramount: { id:'paramount', name:'Paramount+', source:'paramountplus.com', checked:'2026-12-27', canPause:false,
      tiers:[ {id:'essential', name:'Essential', price:8.99, adFree:false, streams:2},
              {id:'showtime', name:'Premium', price:13.99, adFree:true, streams:3} ],
      sports:['nfl','college','other_soccer'], kidFriendly:false,
      flagship:['yellowstone','landman','tulsa king','star trek','1923','mayor of kingstown'] },

    peacock: { id:'peacock', name:'Peacock', source:'peacocktv.com', checked:'2026-12-26', canPause:false,
      tiers:[ {id:'select', name:'Select', price:8.99, adFree:false, streams:2},
              {id:'premium', name:'Premium', price:12.99, adFree:false, streams:3},
              {id:'premiumplus', name:'Premium Plus', price:19.99, adFree:true, streams:3} ],
      sports:['nfl','nba','mlb','epl','college'], kidFriendly:true,
      flagship:['the office','days of our lives','poker face','love island usa','bel-air'] },

    youtubetv: { id:'youtubetv', name:'YouTube TV', source:'tv.youtube.com', checked:'2026-09-29', canPause:true,
      tiers:[ {id:'entertainment', name:'Entertainment Plan', price:54.99, adFree:false, streams:3},
              {id:'sports', name:'Sports Plan', price:64.99, adFree:false, streams:3},
              {id:'sportsnews', name:'Sports + News Plan', price:71.99, adFree:false, streams:3},
              {id:'base', name:'Base Plan (all channels)', price:null, adFree:false, streams:3} ],
      sports:['nfl','nba','mlb','nhl','college'], kidFriendly:true,
      flagship:[] },

    appletv: { id:'appletv', name:'Apple TV', source:'apple.com', checked:'2026-12-25', canPause:false,
      tiers:[ {id:'standard', name:'Apple TV', price:14.99, adFree:true, streams:6} ],
      sports:['mls'], kidFriendly:true,
      flagship:['ted lasso','severance','slow horses','the morning show','foundation','silo'] },

    primevideo: { id:'primevideo', name:'Amazon Prime Video', source:'aboutamazon.com', checked:'2026-10-25', canPause:false,
      tiers:[ {id:'ads', name:'With Ads', price:null, adFree:false, streams:3},
              {id:'noads', name:'Ad-Free', price:null, adFree:true, streams:3},
              {id:'withprime', name:'Bundled with Prime', price:14.99, adFree:false, streams:3} ],
      sports:['nfl'], kidFriendly:true,
      // Prime Video bundled with Prime carries shipping, music and more. The
      // engine must never tell someone to cancel that as if it were only a
      // streaming service.
      nonStreamingBenefits:'withprime',
      flagship:['the boys','fallout','reacher','the wheel of time','invincible','jack ryan'] },

    espn: { id:'espn', name:'ESPN', source:'espn.com', checked:'2026-12-08', canPause:false,
      tiers:[ {id:'select', name:'ESPN Select', price:13.99, adFree:false, streams:2},
              {id:'unlimited', name:'ESPN Unlimited', price:31.99, adFree:false, streams:2} ],
      sports:['nfl','nba','mlb','nhl','college','laliga'], kidFriendly:false,
      flagship:[] },

    discoveryplus: { id:'discoveryplus', name:'Discovery+', source:'discoveryplus.com', checked:'2026-12-27', canPause:false,
      tiers:[ {id:'ads', name:'With Ads', price:6.99, adFree:false, streams:2},
              {id:'noads', name:'Ad-Free', price:11.99, adFree:true, streams:2} ],
      sports:[], kidFriendly:false,
      flagship:['deadliest catch','the pioneer woman','moonshiners','my 600-lb life'] },

    starz: { id:'starz', name:'Starz', source:'starz.com', checked:'2026-12-26', canPause:false,
      tiers:[ {id:'standard', name:'Starz', price:11.99, adFree:true, streams:2} ],
      sports:[], kidFriendly:false,
      flagship:['power','outlander','the girlfriend experience'] },

    amcplus: { id:'amcplus', name:'AMC+', source:'amcplus.com', checked:'2026-12-27', canPause:false,
      tiers:[ {id:'ads', name:'With Ads', price:7.99, adFree:false, streams:2},
              {id:'standard', name:'Premium', price:10.99, adFree:true, streams:2} ],
      sports:[], kidFriendly:false,
      flagship:['the walking dead','better call saul','interview with the vampire'] },

    fubotv: { id:'fubotv', name:'Fubo', source:'fubo.tv', checked:'2026-12-26', canPause:true,
      extraFee:'Fubo may add a regional sports fee of $12.99 to $16.99 a month, depending on where you live.',
      tiers:[ {id:'sports', name:'Sports Plan', price:null, adFree:false, streams:3},
              {id:'pro', name:'Pro Plan', price:88.99, adFree:false, streams:3} ],
      sports:['nfl','nba','mlb','nhl','college','other_soccer'], kidFriendly:true,
      flagship:[] },

    slingtv: { id:'slingtv', name:'Sling TV', source:'sling.com', checked:'2026-12-27', canPause:true,
      tiers:[ {id:'onecolor', name:'Orange or Blue', price:45.99, adFree:false, streams:1},
              {id:'both', name:'Orange + Blue', price:60.99, adFree:false, streams:4} ],
      sports:['nfl','nba','mlb','nhl','college','other_soccer'], kidFriendly:true,
      flagship:[] },

    crunchyroll: { id:'crunchyroll', name:'Crunchyroll', source:null, checked:null, canPause:false,
      tiers:[ {id:'fan', name:'Fan', price:null, adFree:true, streams:1},
              {id:'megafan', name:'Mega Fan', price:null, adFree:true, streams:4},
              {id:'ultimatefan', name:'Ultimate Fan', price:null, adFree:true, streams:6} ],
      sports:[], kidFriendly:false,
      flagship:['one piece','jujutsu kaisen','attack on titan','demon slayer','my hero academia'] },

    mlbtv: { id:'mlbtv', name:'MLB.TV', source:null, checked:null, canPause:false,
      tiers:[ {id:'allteams', name:'All Teams', price:null, adFree:true, streams:2} ],
      sports:['mlb'], kidFriendly:false, flagship:[] },

    nbaleaguepass: { id:'nbaleaguepass', name:'NBA League Pass', source:null, checked:null, canPause:false,
      tiers:[ {id:'teampass', name:'Team Pass', price:null, adFree:true, streams:2},
              {id:'standard', name:'Standard', price:null, adFree:true, streams:2},
              {id:'premium', name:'Premium', price:null, adFree:true, streams:2} ],
      sports:['nba'], kidFriendly:false, flagship:[] },

    nflplus: { id:'nflplus', name:'NFL+', source:'nfl.com', checked:'2026-12-27', canPause:false,
      tiers:[ {id:'regular', name:'Regular', price:6.99, adFree:false, streams:2},
              {id:'premium', name:'Premium', price:14.99, adFree:true, streams:2} ],
      sports:['nfl'], kidFriendly:false, flagship:[] },
  };

  // The oldest check date. The pages quote this one, so no price is older
  // than they say.
  const PRICES_CHECKED_SINCE = Object.values(SERVICES).map((s) => s.checked).filter(Boolean).sort()[0];

  const BUNDLES = [
    { id:'disneyhulumax', services:['disney','hulu','max'], price:{ads:21.99, noads:34.99}, name:'Disney+ / Hulu / HBO Max bundle' },
    { id:'disneyhuluespn', services:['disney','hulu','espn'], price:{ads:35.99, noads:44.99}, name:'Disney+ / Hulu / ESPN Unlimited bundle' },
    { id:'disneyhulu', services:['disney','hulu'], price:{ads:12.99, noads:21.99}, name:'Disney+ / Hulu bundle' },
  ];

  const MANAGE_URLS = {
    netflix:'https://www.netflix.com/account',
    max:'https://www.max.com/settings/subscription',
    hulu:'https://secure.hulu.com/account',
    disney:'https://www.disneyplus.com/account/subscription',
    paramount:'https://www.paramountplus.com/account/',
    peacock:'https://www.peacocktv.com/account/subscription',
    youtubetv:'https://tv.youtube.com/subscription/',
    appletv:'https://tv.apple.com/settings',
    primevideo:'https://www.amazon.com/mc/pipelines/subscription',
    espn:'https://www.espn.com/subscription/manage',
    discoveryplus:'https://www.discoveryplus.com/account',
    starz:'https://www.starz.com/account',
    amcplus:'https://www.amcplus.com/account',
    fubotv:'https://www.fubo.tv/welcome/account',
    slingtv:'https://www.sling.com/account',
    crunchyroll:'https://www.crunchyroll.com/account/membership',
    mlbtv:'https://www.mlb.com/account',
    nbaleaguepass:'https://www.nba.com/leaguepass/account',
    nflplus:'https://www.nfl.com/account/profile',
    disneyhulumax:'https://www.disneyplus.com/account/subscription',
    disneyhuluespn:'https://www.disneyplus.com/account/subscription',
    disneyhulu:'https://www.disneyplus.com/account/subscription',
  };

  function manageLink(serviceId, name) {
    const url = MANAGE_URLS[serviceId] || `https://www.google.com/search?q=${encodeURIComponent((name || serviceId) + ' manage subscription')}`;
    const label = MANAGE_URLS[serviceId] ? `Manage on ${name || serviceId}` : `Search: manage ${name || serviceId}`;
    return { url, label };
  }

  /* -----------------------------------------------------------------------
     Sports calendar. Typical US season windows, not a live schedule. The
     start day is only used to count billing cycles: it is never shown as a
     date, and nothing here claims to know when a particular game is on.
     Reviewed annually; there is no free per-league schedule feed worth the
     complexity, and month-level accuracy is enough to decide a billing cycle.
     ----------------------------------------------------------------------- */
  const SPORT_SEASONS = {
    nfl:        { startMonth:9,  startDay:4,  endMonth:2,  label:'NFL season',              short:'Sep–Feb' },
    nba:        { startMonth:10, startDay:21, endMonth:6,  label:'NBA season',              short:'Oct–Jun' },
    mlb:        { startMonth:3,  startDay:27, endMonth:10, label:'MLB season',              short:'Mar–Oct' },
    nhl:        { startMonth:10, startDay:7,  endMonth:6,  label:'NHL season',              short:'Oct–Jun' },
    epl:        { startMonth:8,  startDay:15, endMonth:5,  label:'Premier League season',   short:'Aug–May' },
    laliga:     { startMonth:8,  startDay:15, endMonth:5,  label:'La Liga season',          short:'Aug–May' },
    bundesliga: { startMonth:8,  startDay:22, endMonth:5,  label:'Bundesliga season',       short:'Aug–May' },
    mls:        { startMonth:2,  startDay:22, endMonth:12, label:'MLS season',              short:'Feb–Dec' },
    other_soccer:{startMonth:8,  startDay:15, endMonth:5,  label:'European club season',    short:'Aug–May' },
    college:    { startMonth:8,  startDay:30, endMonth:1,  label:'College football season', short:'Aug–Jan' },
  };
  const SPORT_LABELS = {
    nfl:'NFL', nba:'NBA', mlb:'MLB', nhl:'NHL', epl:'Premier League', laliga:'La Liga',
    bundesliga:'Bundesliga', mls:'MLS', other_soccer:'European soccer', college:'College Football',
  };

  // ------------------------------------------------------------------ dates
  const DAY = 86400000;
  function toDate(v) {
    if (v instanceof Date) { const d = new Date(v); d.setHours(0, 0, 0, 0); return d; }
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return new Date(v.slice(0, 10) + 'T00:00:00');
    return null;
  }
  function iso(d) { return d ? d.toISOString().slice(0, 10) : null; }
  function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function daysBetween(a, b) { return Math.round((toDate(b) - toDate(a)) / DAY); }
  function advance(d, billingPeriod) {
    const x = new Date(d);
    if (billingPeriod === 'annual') x.setFullYear(x.getFullYear() + 1);
    else x.setMonth(x.getMonth() + 1);
    return x;
  }
  function prettyDate(v) {
    const d = toDate(v);
    if (!d) return '';
    return `${MONTH_NAMES[d.getMonth()]} ${d.getDate()}`;
  }
  function prettyDateYear(v) {
    const d = toDate(v);
    if (!d) return '';
    return `${MONTH_NAMES[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  }
  function fmt(n) { return '$' + Number(n).toFixed(2).replace(/\.00$/, ''); }
  function round2(n) { return Math.round(n * 100) / 100; }

  function isSportInSeason(sportKey, today) {
    const s = SPORT_SEASONS[sportKey];
    if (!s) return false;
    const m = (toDate(today) || new Date()).getMonth() + 1;
    return s.startMonth <= s.endMonth
      ? (m >= s.startMonth && m <= s.endMonth)
      : (m >= s.startMonth || m <= s.endMonth);
  }
  // The next date this sport's season starts, as an actual day.
  function nextSeasonStart(sportKey, today) {
    const s = SPORT_SEASONS[sportKey];
    if (!s) return null;
    const t = toDate(today) || new Date();
    let d = new Date(t.getFullYear(), s.startMonth - 1, s.startDay || 1);
    if (d < t) d = new Date(t.getFullYear() + 1, s.startMonth - 1, s.startDay || 1);
    return d;
  }

  /* -----------------------------------------------------------------------
     lookupShow — the one live data call in the product. TVmaze is free,
     needs no key, allows 20 calls / 10s, and is CC BY-SA (attribution is on
     both pages). Runs in the customer's own browser; nothing is sent to us.

     TVmaze's "next episode" only ever points at a FUTURE, scheduled episode.
     It goes blank while a show is actively airing but has no date posted for
     the next one, so "no next date" must not be read as "nothing is on".
     currentlyAiring is derived from the PREVIOUS episode being recent and
     the show's own status still being Running.

     Those dates are when the show airs on ITS channel. confirmOn() below is
     what decides whether that says anything about the service the customer
     pays for.
     ----------------------------------------------------------------------- */
  async function lookupShow(query, fetchImpl) {
    const doFetch = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    const title = String(query || '').trim();
    if (!title || !doFetch) return null;
    try {
      const res = await doFetch('https://api.tvmaze.com/singlesearch/shows?q='
        + encodeURIComponent(title) + '&embed[]=nextepisode&embed[]=previousepisode');
      if (!res.ok) return { query: title, found: false, nextAirDate: null, currentlyAiring: false, status: null };
      const data = await res.json();
      const emb = data && data._embedded ? data._embedded : {};
      const nextAirDate = emb.nextepisode ? emb.nextepisode.airdate : null;
      const prevAirDate = emb.previousepisode ? emb.previousepisode.airdate : null;
      let currentlyAiring = false;
      if (prevAirDate && data.status === 'Running') {
        const days = daysBetween(prevAirDate, new Date());
        if (days >= 0 && days <= 10) currentlyAiring = true;
      }
      return {
        query: title, found: true, id: data.id || null, name: data.name || title,
        status: data.status || null, nextAirDate, prevAirDate, currentlyAiring,
        ...showHome(data),
        checkedAt: iso(new Date()),
      };
    } catch (err) {
      return null;
    }
  }

  // Where TVmaze says a show premieres. Only a show with no TV network that
  // premieres on a streaming service has air dates that are streaming dates.
  // The Simpsons airs on FOX, and its FOX dates say nothing about Disney+.
  function showHome(data) {
    const network = data.network && data.network.name;
    const web = data.webChannel && data.webChannel.name;
    return { channel: network || web || null, streamsOn: network ? null : matchServiceId(web) };
  }

  // Keeps a looked-up show's dates only if they are dates on this service.
  // airsOn is set when we had a date and could not use it, so the page can say
  // where the show airs instead of going quiet.
  function confirmOn(found, serviceName) {
    const { nextAirDate, currentlyAiring, streamsOn, channel } = found;
    if (streamsOn && streamsOn === matchServiceId(serviceName)) {
      return { nextAirDate, currentlyAiring, airsOn: null };
    }
    return {
      nextAirDate: null, currentlyAiring: false,
      airsOn: nextAirDate || currentlyAiring ? (channel || 'another channel') : null,
    };
  }

  /* -----------------------------------------------------------------------
     decide() — the whole product, for one subscription.

     Returns { action, headline, why, evidence[], actBy, restartDate,
               savings, cycles, confidence, ... }

     action is one of:
       keep     — something they watch is on now, or lands before they pay again
       suspend  — nothing is on, and nothing lands before the charge after next
       restart  — it's paused and something they watch is back (or imminent)
       watch    — paused, nothing scheduled: stay off, we keep checking

     RULES, and why each exists:

     * Suspending is only worth doing if it skips at least one charge. A
       recommendation that saves nothing is noise, so a suspend must skip a
       whole billing cycle to be issued at all.
     * A suspend must clear MIN_PAUSE_DAYS. Cancelling and resubscribing three
       weeks later costs the customer two chores to save part of one month;
       churn like that is what makes people stop trusting the product.
     * Annual plans are prepaid. Telling someone to cancel one mid-term
       forfeits the months they bought. Only actionable near the renewal.
     * A restart only ever fires against a REAL date. If nothing is
       scheduled, the answer is "stay off, we're still watching" — never a
       calendar guess, because that is an instruction to start paying with
       nothing to watch.
     ----------------------------------------------------------------------- */
  const MIN_PAUSE_DAYS = 45;
  const ACT_WINDOW_DAYS = 7;     // surface a suspend within a week of the charge
  const RESTART_LEAD_DAYS = 2;   // tell them 2 days before they need it back

  function nextRenewalFrom(sub, today) {
    const t = toDate(today);
    let d = toDate(sub.renewalDate);
    if (!d) return null;
    let guard = 0;
    while (d < t && guard++ < 500) d = advance(d, sub.billingPeriod);
    return d;
  }

  function decide(sub, items, today, opts) {
    const o = opts || {};
    const t = toDate(today) || new Date();
    const svc = SERVICES[sub.serviceId] || null;
    const name = sub.name || (svc && svc.name) || sub.serviceId;
    const price = Number(sub.price) || 0;
    const period = sub.billingPeriod === 'annual' ? 'annual' : 'monthly';
    const status = sub.status === 'paused' ? 'paused' : 'active';
    // Match on whichever key the caller has. Comparing loosely here would
    // make every untagged item match every service whose id is also absent,
    // so both sides must be present before they can be equal.
    const tagged = (items || []).filter((i) => (
      (i.serviceId != null && sub.serviceId != null && i.serviceId === sub.serviceId)
      || (i.service_name != null && i.service_name === name)
    ));

    const evidence = [];
    const undated = tagged.filter((i) => i.airsOn);
    // One dated show does not settle it: another they watch, with no date yet,
    // could be back first.
    const noDate = tagged.filter((i) => i.kind !== 'sport' && !i.currentlyAiring && !i.nextAirDate).map((i) => i.title);
    const sooner = noDate.length
      ? ` We have no date for ${noDate.join(' or ')}, which could return sooner and shrink the saving, so check before then.` : '';
    const undatedWhy = undated.length
      ? `${undated[0].title} airs on ${undated[0].airsOn}, and we can't confirm when new episodes reach ${name}.` : '';

    // ---- what is on right now, and what is next ----
    let airingNow = null;
    let next = null; // { date, label, approximate }

    for (const it of tagged) {
      if (it.kind === 'sport') {
        if (isSportInSeason(it.title, t)) {
          const s = SPORT_SEASONS[it.title];
          airingNow = airingNow || { label: `${SPORT_LABELS[it.title] || it.title} is in season`, detail: s ? `${s.label} runs ${s.short}` : '' };
        } else {
          const d = nextSeasonStart(it.title, t);
          if (d && (!next || d < next.date)) {
            next = { date: d, label: `${SPORT_LABELS[it.title] || it.title} starts`, approximate: true };
          }
        }
        evidence.push({
          kind: 'sport', title: SPORT_LABELS[it.title] || it.title, viewer: it.viewer || null,
          state: isSportInSeason(it.title, t) ? 'in season' : 'off-season',
          nextDate: null,
          source: 'StreamNavigator season calendar', approximate: true,
        });
        continue;
      }
      // a show
      if (it.currentlyAiring) {
        airingNow = airingNow || { label: `${it.title} is airing new episodes`, detail: it.prevAirDate ? `latest episode ${prettyDate(it.prevAirDate)}` : '' };
      }
      const nd = toDate(it.nextAirDate);
      if (nd && nd >= t && (!next || nd < next.date)) {
        next = { date: nd, label: `${it.title} returns`, approximate: false };
      }
      evidence.push({
        kind: 'show', title: it.title, viewer: it.viewer || null,
        state: it.airsOn ? `airs on ${it.airsOn}, no confirmed date on ${name}` : it.currentlyAiring ? 'airing now' : (nd ? 'scheduled' : (it.found === false ? 'not found' : 'no date announced')),
        nextDate: nd ? iso(nd) : null,
        lastAired: it.prevAirDate || null,
        source: 'TVmaze', checkedAt: it.checkedAt || null,
      });
    }

    const renewal = nextRenewalFrom(sub, t);
    const daysToRenewal = renewal ? daysBetween(t, renewal) : null;

    // Things that are true whatever the recommendation, and that a customer
    // would be angry to discover only after acting on it. Each one exists
    // because acting on a correct recommendation can still lose you money or
    // access if nobody mentions these.
    const cautions = [];
    if (sub.isPromoRate) {
      cautions.push({
        kind: 'promo',
        text: `You're on a promotional or legacy rate for ${name}. Cancelling almost always means coming back at the current list price, so check what that is before you decide — the saving below may not survive a round trip.`,
      });
    }
    if (svc && svc.nonStreamingBenefits && svc.nonStreamingBenefits === sub.tierId) {
      cautions.push({
        kind: 'bundle-benefits',
        text: `If your ${name} comes with a Prime membership, that also carries delivery, Prime Music and the rest. Cancelling it drops all of that, not just the video — treat the figure here as the video part of a much bigger decision.`,
      });
    }
    const viewers = [...new Set(tagged.map((i) => i.viewer).filter(Boolean))];
    if (viewers.length > 1) {
      cautions.push({
        kind: 'household',
        text: `${viewers.join(' and ')} both follow something on ${name}. Check with whoever isn't reading this before you switch it off.`,
      });
    }

    const base = {
      serviceId: sub.serviceId, name, price, billingPeriod: period, status,
      renewalDate: iso(renewal), daysToRenewal, evidence, cautions, viewers,
      canPause: svc ? svc.canPause !== false : false,
      isPromoRate: !!sub.isPromoRate,
      tracked: tagged.length,
      annualCost: round2(price * (period === 'annual' ? 1 : 12)),
    };

    // The customer said "no, I want to keep this". That answer sticks until
    // they take it back or the date they set runs out — a product that
    // re-suggests something you have already declined is one you stop
    // reading. Snoozing suppresses only the suggestion, never the facts.
    const snoozedUntil = toDate(sub.snoozedUntil);
    if (snoozedUntil && snoozedUntil >= t && status === 'active') {
      return Object.assign(base, {
        action: 'snoozed',
        headline: `Keeping ${name} — your call`,
        why: `You told us to leave this one alone${sub.snoozedUntil ? ` until ${prettyDateYear(snoozedUntil)}` : ''}. We won't suggest switching it off before then. Everything we know about it is still below.`,
        savings: 0, snoozedUntil: iso(snoozedUntil), confidence: 'none',
      });
    }

    // ---- nothing tagged: we cannot honestly decide ----
    if (!tagged.length) {
      return Object.assign(base, {
        action: 'untracked',
        headline: `Tell us what you watch on ${name}`,
        why: `We won't guess. Name one show or sport you watch on ${name} and we'll check whether it has anything new on for you.`,
        savings: 0, confidence: 'none',
      });
    }

    // A typical season start is a month, never a day.
    const when = next && (next.approximate
      ? `around ${MONTH_NAMES[next.date.getMonth()]} ${next.date.getFullYear()}`
      : `on ${prettyDateYear(next.date)}`);
    const restartOn = next && !next.approximate ? iso(addDays(next.date, -1)) : null;

    // ---- paused already ----
    if (status === 'paused') {
      if (airingNow) {
        return Object.assign(base, {
          action: 'restart',
          headline: `Restart ${name}`,
          why: `${airingNow.label}${airingNow.detail ? ` (${airingNow.detail})` : ''}. It's worth paying for again.`,
          restartDate: iso(t), savings: 0, confidence: 'high',
        });
      }
      if (next && !next.approximate && daysBetween(t, next.date) <= RESTART_LEAD_DAYS + 1) {
        return Object.assign(base, {
          action: 'restart',
          headline: `Restart ${name} before ${prettyDate(next.date)}`,
          why: `${next.label} ${when}. Turn it back on the day before so you don't miss it.`,
          restartDate: restartOn, savings: 0, confidence: 'high',
        });
      }
      if (next) {
        return Object.assign(base, {
          action: 'watch',
          headline: next.approximate ? `Keep ${name} off for now` : `Keep ${name} off until ${prettyDate(next.date)}`,
          why: next.approximate
            ? `${next.label} ${when}. That is when the season usually starts, not a confirmed date, so check the schedule before you pay again.${sooner}`
            : `${next.label} ${when} — that's ${daysBetween(t, next.date)} days away.${sooner}`,
          restartDate: restartOn,
          savings: round2(price * cyclesBetween(t, next.date, period)),
          confidence: next.approximate || sooner ? 'medium' : 'high',
        });
      }
      return Object.assign(base, {
        action: 'watch',
        headline: undatedWhy ? `Keep ${name} off for now` : `Keep ${name} off — nothing is scheduled`,
        why: undatedWhy ? `${undatedWhy} Check there before you pay again.` : `Nothing you follow on ${name} has an announced return date yet. No date, no reminder — we will not tell you to start paying again on a guess.`,
        restartDate: null, savings: round2(price * (period === 'annual' ? 1 : 12)),
        savingsIsRate: true, confidence: 'high',
      });
    }

    // ---- active, and something is on ----
    if (airingNow) {
      return Object.assign(base, {
        action: 'keep',
        headline: `Keep ${name}`,
        why: `${airingNow.label}${airingNow.detail ? ` — ${airingNow.detail}` : ''}. You're getting what you're paying for.`,
        savings: 0, confidence: 'high',
      });
    }

    // ---- active, something lands before you would pay twice more ----
    //
    // The test is billing dates, not a number of days. A gap only earns a
    // cancellation if it spans a charge the customer would otherwise pay,
    // and leaves them off for a whole cycle rather than resubscribing days
    // later. A fixed day-count floor used to stand in for this and got it
    // wrong in both directions: at 37 days out with a renewal in 3, it said
    // "not worth the hassle" about a real $18.99 the customer would have
    // skipped. Comparing against the renewal AFTER next is the same churn
    // guard expressed in the units that actually cost money.
    const renewalAfter = renewal ? advance(renewal, period) : null;
    if (next && renewalAfter && next.date <= renewalAfter) {
      const beforeFirst = next.date <= renewal;
      return Object.assign(base, {
        action: 'keep',
        headline: `Keep ${name}`,
        why: beforeFirst
          ? `${next.label} ${when}, before your ${prettyDate(renewal)} renewal. Cancelling now would only mean paying to switch it back on.`
          : `${next.label} ${when}. Switching off would skip one charge on ${prettyDate(renewal)} and you would be paying again by ${prettyDate(renewalAfter)} — a round trip for a single month, which is rarely worth it.`,
        savings: 0, confidence: next.approximate ? 'medium' : 'high',
      });
    }

    // ---- active, but we can't date something they watch: don't call it off ----
    if (undatedWhy) {
      return Object.assign(base, {
        action: 'keep',
        headline: `We can't date what you watch on ${name}`,
        why: `${undatedWhy} So we won't tell you to switch it off.`,
        savings: 0, confidence: 'none',
      });
    }

    // ---- active, nothing on: is suspending actually worth it? ----
    const gapDays = next ? daysBetween(t, next.date) : null;
    const suspendUntil = next ? next.date : null;
    // With a known return date the saving is exact: the charges that fall in
    // the gap. With no return date we still know ONE thing for certain — a
    // suspend is only ever issued when it skips at least the next charge —
    // so we bank exactly that one cycle and report the rest as a monthly
    // rate. Crediting zero was worse than dishonest, it was useless: a
    // household told to cancel three services was shown "you save $0" and
    // "you're $19.99 behind", which is the opposite of what had just
    // happened. Crediting a guess at the gap length would have been the
    // other failure. One cycle is the number we can actually stand behind.
    const cycles = renewal ? cyclesBetween(renewal, suspendUntil, period) : (suspendUntil ? cyclesBetween(t, suspendUntil, period) : null);
    const guaranteedCycles = cycles === null ? 1 : cycles;
    const savings = round2(price * guaranteedCycles);

    // With no renewal date on file there is no billing anchor to reason
    // about, so fall back to a plain day count. This is the only place the
    // day floor still applies, and it is why the renewal date is worth
    // asking for: without it the engine has to be cruder.
    if (!renewal && gapDays !== null && gapDays < MIN_PAUSE_DAYS) {
      return Object.assign(base, {
        action: 'keep',
        headline: `Keep ${name} for now`,
        why: `Nothing you follow is on right now, but ${next.label} ${when} — ${gapDays} days away. Add this subscription's renewal date and we can tell you whether switching off would actually skip a charge.`,
        savings: 0, confidence: 'medium',
      });
    }

    // (A return that lands on or before the next charge is already a KEEP
    // above, so by here cycles is always >= 1: a suspend issued from this
    // point always skips at least one real charge.)

    // Annual plans are prepaid — only actionable as the renewal approaches.
    if (period === 'annual' && daysToRenewal !== null && daysToRenewal > 14) {
      return Object.assign(base, {
        action: 'keep',
        headline: `Don't cancel ${name} yet — it's an annual plan`,
        why: `Nothing you follow is on, but you've prepaid through ${prettyDateYear(renewal)}. Cancelling now forfeits the rest of the year instead of saving anything.`,
        savings: 0, decideOn: iso(addDays(renewal, -14)), confidence: 'high',
      });
    }

    const actBy = renewal ? addDays(renewal, -1) : null;
    const verb = base.canPause ? 'Pause' : 'Cancel';
    // What happens to the account is not something to be breezy about. Most
    // services keep a profile and watchlist for a while after cancellation,
    // but the window varies and downloads go immediately — so say what is
    // reliably true and flag the rest rather than promising it all survives.
    const mechanic = base.canPause
      ? `${name} lets you pause without cancelling, so the account stays exactly as it is.`
      : `${name} has no pause, so this means cancelling — you keep access until ${renewal ? prettyDateYear(renewal) : 'the end of the period you have already paid for'}.`;
    if (!base.canPause) {
      cautions.push({
        kind: 'account',
        text: 'Cancelling ends downloads immediately and most services only hold your profile and watchlist for a limited window afterwards. If there is something downloaded you still want, watch it before the date above.',
      });
    }

    // Urgency is information, not decoration: inside three days the customer
    // needs to know this is the last useful moment, not a nice-to-know.
    const urgent = daysToRenewal !== null && daysToRenewal >= 0 && daysToRenewal <= 3;
    const urgency = urgent
      ? (daysToRenewal === 0
        ? ` It renews TODAY — after today's charge this saving is gone for a month.`
        : ` It renews in ${daysToRenewal} day${daysToRenewal === 1 ? '' : 's'}, so this is the last useful moment to act.`)
      : '';

    const whenBack = next
      ? (next.approximate
        ? `${next.label} ${when}. That is when the season usually starts, not a confirmed date.${sooner}`
        : `${next.label} ${when}, so restart ${prettyDateYear(addDays(next.date, -1))}.${sooner}`)
      : `Nothing you follow on ${name} has an announced return date yet, so we can't tell you when to come back — and we won't invent a date.`;

    const lastOn = evidence.filter((e) => e.lastAired).sort((a, b) => (a.lastAired < b.lastAired ? 1 : -1))[0];

    return Object.assign(base, {
      action: 'suspend',
      headline: `${verb} ${name}${actBy ? ` before ${prettyDate(actBy)}` : ''}`,
      why: [
        lastOn
          ? `${lastOn.viewer ? `${lastOn.viewer}'s ` : ''}${lastOn.title} last aired ${prettyDateYear(lastOn.lastAired)}.`
          : `Nothing you follow on ${name} is on right now.`,
        whenBack,
        mechanic + urgency,
      ].join(' '),
      urgent,
      actBy: iso(actBy),
      actionable: daysToRenewal === null ? true : daysToRenewal <= (period === 'annual' ? 14 : ACT_WINDOW_DAYS),
      restartDate: restartOn,
      cycles: guaranteedCycles, savings,
      // No return date: the saving above is a floor, and every further
      // month off is worth another `price`. The UI must say both.
      openEnded: cycles === null,
      monthlyWhileOff: cycles === null ? round2(price) : 0,
      confidence: next && !next.approximate && !sooner ? 'high' : 'medium',
    });
  }

  // How many charges fall in [from, until)? That is exactly what a suspend
  // saves — not "months of not watching", which is not what a customer is
  // billed for.
  function cyclesBetween(from, until, billingPeriod) {
    const a = toDate(from);
    const b = toDate(until);
    if (!a) return null;
    if (!b) return null;
    let n = 0;
    let d = new Date(a);
    let guard = 0;
    while (d < b && guard++ < 500) { n++; d = advance(d, billingPeriod); }
    return n;
  }

  /* -----------------------------------------------------------------------
     analyze() — runs decide() across a whole household and adds the two
     cross-service savings that no per-subscription rule can see: a tier that
     is bigger than the household needs, and a bundle that beats paying
     separately.

     THE SAVINGS INVARIANT: savingsYearly is the SUM of the actions shown.
     It is never derived from a recommended total, because that let the
     engine bank changes it never told the customer to make.
     ----------------------------------------------------------------------- */
  function analyze(input, options) {
    const opts = options || {};
    const today = toDate(opts.today) || toDate(new Date());
    const { subscriptions = [], watchlist = [], household = 1, adsOk = false, overrides = {} } = input;

    const decisions = [];
    const actions = [];
    let currentMonthly = 0;

    for (const sub of subscriptions) {
      const svc = SERVICES[sub.serviceId];
      const tier = svc ? (svc.tiers.find((t) => t.id === sub.tierId) || svc.tiers[0]) : null;
      const price = sub.price != null ? Number(sub.price) : ((tier && tier.price) || 0);
      const monthly = sub.billingPeriod === 'annual' ? price / 12 : price;
      currentMonthly += monthly;

      const d = decide(Object.assign({}, sub, { price }), watchlist, today, opts);
      d.overridden = !!overrides[sub.serviceId];
      decisions.push(d);

      // A suspend the customer has dismissed still shows, but stops counting.
      if (d.action === 'suspend' && !d.overridden) {
        actions.push({
          type: 'suspend', serviceId: sub.serviceId, name: d.name,
          annualSaving: round2(d.savings),
          monthlyWhileOff: round2(d.monthlyWhileOff || 0),
          detail: d.headline,
        });
      }
      if (d.action === 'watch' && !d.overridden && d.savingsIsRate) {
        actions.push({
          type: 'staying-off', serviceId: sub.serviceId, name: d.name,
          annualSaving: 0, monthlyWhileOff: round2(d.price), detail: d.headline,
        });
      }
    }

    // ---- tier right-sizing (only for services we are keeping) ----
    // Annual and promo prices are left out: we only hold monthly list prices.
    const keeping = decisions.filter((d) => (d.action === 'keep' || d.action === 'restart')
      && d.billingPeriod === 'monthly' && !d.isPromoRate);
    for (const d of keeping) {
      const svc = SERVICES[d.serviceId];
      if (!svc || d.overridden) continue;
      // NEVER downgrade a service the customer is keeping for a sport.
      // Sports tiers differ by which games they carry, not by ads or stream
      // count, and this catalog does not model that. Recommending Peacock
      // Select to someone watching NFL, or ESPN Select to someone watching
      // the games on Unlimited, would take away the exact thing they are
      // paying for. A saving that costs the customer what they wanted is
      // worse than no saving, so this stays suppressed until the catalog
      // knows which tier carries which rights.
      if (d.evidence.some((e) => e.kind === 'sport')) {
        d.tierNote = `We're not suggesting a cheaper ${svc.name} plan because you watch sports on it — cheaper tiers carry different games, and we don't track which.`;
        continue;
      }
      const sub = subscriptions.find((s) => s.serviceId === d.serviceId);
      const currentTier = svc.tiers.find((t) => t.id === sub.tierId);
      if (!currentTier || currentTier.price == null) continue;
      let ideal = adsOk ? cheapest(svc.tiers) : cheapestAdFree(svc.tiers);
      if (household >= 3) {
        const need = svc.tiers.filter((t) => t.price != null && t.streams >= 3 && (adsOk || t.adFree)).sort((a, b) => a.price - b.price);
        if (need.length) ideal = need[0];
      }
      const saving = round2(currentTier.price - ideal.price);
      if (saving > 0.01) {
        actions.push({
          type: 'downgrade', serviceId: d.serviceId, name: d.name,
          annualSaving: round2(saving * 12), monthlyWhileOff: 0,
          detail: `Move to "${ideal.name}" — ${household >= 3 ? 'still enough streams for your household' : 'everything you watch, ' + fmt(saving) + '/mo less'}.`,
          from: currentTier.name, to: ideal.name, tierId: ideal.id,
        });
        d.suggestedTier = { id: ideal.id, name: ideal.name, price: ideal.price, saving };
      }
    }

    // ---- bundles (only across services we are keeping at full price) ----
    const keptIds = new Set(keeping.map((d) => d.serviceId));
    let bundle = null;
    for (const b of BUNDLES) {
      if (!b.services.every((id) => keptIds.has(id))) continue;
      const sum = b.services.reduce((s, id) => {
        const sub = subscriptions.find((x) => x.serviceId === id);
        const svc = SERVICES[id];
        const dec = decisions.find((x) => x.serviceId === id);
        const tierId = (dec && dec.suggestedTier) ? dec.suggestedTier.id : sub.tierId;
        const tier = svc.tiers.find((t) => t.id === tierId) || svc.tiers[0];
        return s + tier.price;
      }, 0);
      const price = adsOk ? b.price.ads : b.price.noads;
      if (price < sum - 0.01) { bundle = { b, sum, price }; break; }
    }
    if (bundle) {
      // The bundle supersedes the per-service downgrades it covers, or both
      // would claim the same dollars.
      for (let i = actions.length - 1; i >= 0; i--) {
        if (actions[i].type === 'downgrade' && bundle.b.services.includes(actions[i].serviceId)) actions.splice(i, 1);
      }
      const saving = round2(bundle.sum - bundle.price);
      actions.push({
        type: 'bundle', serviceId: bundle.b.id, name: bundle.b.name,
        annualSaving: round2(saving * 12), monthlyWhileOff: 0,
        detail: `${bundle.b.services.map((id) => SERVICES[id].name).join(' + ')} together cost ${fmt(bundle.price)}/mo instead of ${fmt(bundle.sum)}.`,
      });
    }

    const savingsYearly = round2(actions.reduce((s, a) => s + (a.annualSaving || 0), 0));
    const monthlyWhileOff = round2(actions.reduce((s, a) => s + (a.monthlyWhileOff || 0), 0));
    const currentAnnual = round2(currentMonthly * 12);

    return {
      today: iso(today),
      currentMonthly: round2(currentMonthly),
      currentAnnual,
      optimisedAnnual: round2(Math.max(0, currentAnnual - savingsYearly)),
      savingsYearly,
      savingsMonthly: round2(savingsYearly / 12),
      monthlyWhileOff,
      feeAnnual: round2(PRICING.annualCents / 100),
      netSavingsYearly: round2(savingsYearly - PRICING.annualCents / 100),
      catalogVerified: CATALOG_VERIFIED,
      decisions, actions,
    };
  }

  /* -----------------------------------------------------------------------
     Stored row -> engine input.

     These live here rather than in dashboard.html because three callers need
     exactly the same mapping: the dashboard row, the dashboard's analyzer,
     and the daily cron that sends the emails. When they each had their own,
     they drifted — and a dashboard that disagrees with the email it just
     sent you is worse than either being wrong on its own.
     ----------------------------------------------------------------------- */
  const SERVICE_ALIASES = {
    hbomax:'max', max:'max', hbo:'max',
    primevideo:'primevideo', amazonprimevideo:'primevideo', prime:'primevideo', amazonprime:'primevideo',
    disney:'disney', disneyplus:'disney',
    appletv:'appletv', appletvplus:'appletv', apple:'appletv',
    youtubetv:'youtubetv', discoveryplus:'discoveryplus', amcplus:'amcplus', crunchyroll:'crunchyroll',
    paramountplus:'paramount', paramount:'paramount', peacock:'peacock', hulu:'hulu', netflix:'netflix',
    espn:'espn', espnplus:'espn', starz:'starz', fubotv:'fubotv', fubo:'fubotv',
    slingtv:'slingtv', sling:'slingtv', mlbtv:'mlbtv', nbaleaguepass:'nbaleaguepass', nflplus:'nflplus',
  };
  function matchServiceId(name) {
    const norm = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (SERVICE_ALIASES[norm]) return SERVICE_ALIASES[norm];
    for (const id in SERVICES) {
      if (SERVICES[id].name.toLowerCase().replace(/[^a-z0-9]/g, '') === norm) return id;
    }
    return null;
  }
  function nearestTier(svc, price) {
    const best = priced(svc.tiers).sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price))[0];
    if (best && Math.abs(best.price - price) <= 1) return best;
    // Not a price we hold, so it may be a plan whose price we couldn't confirm.
    return svc.tiers.find((t) => t.id === svc.nonStreamingBenefits)
      || svc.tiers.find((t) => t.price == null) || best;
  }
  function rowToSubscription(row) {
    const matchId = matchServiceId(row.service_name);
    const price = Number(row.monthly_price) || 0;
    return {
      serviceId: matchId || ('row:' + row.id),
      name: row.service_name,
      price,
      tierId: matchId ? nearestTier(SERVICES[matchId], price).id : null,
      billingPeriod: row.billing_period === 'annual' ? 'annual' : 'monthly',
      renewalDate: row.next_renewal_date || null,
      status: row.status === 'paused' ? 'paused' : 'active',
      isPromoRate: !!row.is_promo_rate,
      snoozedUntil: row.suggestion_snoozed_until || null,
    };
  }
  // favorite_watches rows already carry the air dates the daily job keeps
  // fresh, so every surface reasons about the same data.
  function favoriteToItem(f) {
    return {
      kind: f.kind,
      service_name: f.service_name,
      title: f.title,
      viewer: f.viewer || null,
      nextAirDate: f.next_air_date || null,
      currentlyAiring: !!f.currently_airing,
      airsOn: f.airs_on || null,
      checkedAt: f.checked_at ? String(f.checked_at).slice(0, 10) : null,
    };
  }

  function priced(tiers) { return tiers.filter((t) => t.price != null); }
  function cheapest(tiers) { return priced(tiers).sort((a, b) => a.price - b.price)[0]; }
  function cheapestAdFree(tiers) {
    const f = priced(tiers).filter((t) => t.adFree).sort((a, b) => a.price - b.price);
    return f[0] || cheapest(tiers);
  }
  // Which catalog service is a title's flagship home? Used to suggest a
  // service when the customer names a show before picking one.
  function serviceForTitle(title) {
    const t = String(title || '').trim().toLowerCase();
    if (!t) return null;
    for (const id in SERVICES) {
      if (SERVICES[id].flagship.some((f) => f.includes(t) || t.includes(f))) return id;
    }
    return null;
  }

  return {
    CATALOG_VERIFIED, PRICES_CHECKED_SINCE, PRICING, MONTH_NAMES, SERVICES, BUNDLES, MANAGE_URLS,
    SPORT_SEASONS, SPORT_LABELS, MIN_PAUSE_DAYS, RESTART_LEAD_DAYS, ACT_WINDOW_DAYS,
    analyze, decide, lookupShow, showHome, confirmOn, manageLink,
    isSportInSeason, nextSeasonStart, nextRenewalFrom, cyclesBetween,
    serviceForTitle, cheapest, cheapestAdFree,
    SERVICE_ALIASES, matchServiceId, nearestTier, rowToSubscription, favoriteToItem,
    fmt, round2, toDate, iso, addDays, daysBetween, advance, prettyDate, prettyDateYear,
  };
}));
