// api/meta-report.js — Meta izveštaj za jednog klijenta: Meta brojke (iz baze, stižu iz Make-a) + GA4 prihod
// spojen po oglasu / kampanji.
// GET /api/meta-report?client_id=..&from=YYYY-MM-DD&to=YYYY-MM-DD   (ili &days=7 – poslednjih N dana do juče)
//     /api/meta-report?client_id=..&check=1                          → samo {connected:true|false}
//
// Načela:
//  • Meta prihod i GA4 prihod se NIKAD ne mešaju – vraćaju se odvojeno (meta_revenue / ga4_revenue).
//  • Spajanje sa GA4 ide lancem, od najtačnijeg ka najslabijem, za svaki GA4 red posebno:
//      1) ID oglasa u bilo kom UTM polju (utm_term, utm_content, utm_id)   → oglas (pa i ad set i kampanja)
//      2) ID kampanje u utm_campaign / utm_id                               → kampanja
//      3) naziv kampanje (očišćen: velika/mala slova, "+", %xx, razmaci)    → kampanja
//      4) sve ostalo                                                        → "nespojeno" (prikazuje se, ne gubi se)
//    Način po nalogu (meta_accounts.utm_match) može da ograniči lanac: ad_id / campaign_id / campaign_name / none / auto.
//  • Novac se prikazuje u EUR (kao ostali moduli); ako kurs nedostaje, ostaje originalna valuta i šalje se upozorenje.
import { guard, clientInWorkspace, dbHeaders, SUPABASE_URL } from "./_lib/auth.js";
import { ga4FetchAll, createLimiter } from "./_lib/ga4.js";

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;

const DATE_OK = /^\d{4}-\d{2}-\d{2}$/;
const PAGE = 1000;           // Supabase vraća najviše 1.000 redova po upitu – čitamo u delovima
const MAX_META_ROWS = 60000; // zaštita: ~400 dana × 150 oglasa
// Meta saobraćaj u GA4 (utm_source): facebook, fb, ig, instagram, meta, messenger, audience network…
const META_SOURCE_RE = "facebook|instagram|messenger|audience_network|^fb$|^ig$|^meta$|^an$|^m\\.facebook|^l\\.facebook|^lm\\.facebook";

const addDays = (s, n) => { const d = new Date(s + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dayDiff = (a, b) => Math.round((new Date(b + "T00:00:00Z") - new Date(a + "T00:00:00Z")) / 86400000);
const ga4Date = (raw) => `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
const num = (v) => { const x = parseFloat(v); return isFinite(x) ? x : 0; };
const r2 = (x) => Math.round(x * 100) / 100;

async function refreshAccessToken(refresh_token) {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ refresh_token, client_id: GOOGLE_CLIENT_ID, client_secret: GOOGLE_CLIENT_SECRET, grant_type: "refresh_token" })
  });
  const data = await r.json();
  if (!r.ok) throw new Error("Google token: " + JSON.stringify(data).slice(0, 200));
  return data.access_token;
}

async function db(path) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: dbHeaders });
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error("Baza: " + JSON.stringify(d).slice(0, 200));
  return d;
}

// Čita sve redove upita u delovima od 1.000 (Supabase limit po odgovoru)
async function dbAll(path, max = MAX_META_ROWS) {
  const out = [];
  for (let offset = 0; offset < max; offset += PAGE) {
    const part = await db(`${path}&limit=${PAGE}&offset=${offset}`);
    if (!Array.isArray(part)) break;
    out.push(...part);
    if (part.length < PAGE) break;
  }
  return out;
}

function convert(amount, fromCur, toCur, rates) {
  if (!fromCur || fromCur === toCur) return amount;
  const rFrom = fromCur === "EUR" ? 1 : rates && rates[fromCur];
  const rTo = toCur === "EUR" ? 1 : rates && rates[toCur];
  if (!rFrom || !rTo) return null;
  return amount * (rTo / rFrom);
}

// Očišćen naziv za poređenje: "Performance+%7C+Montenegro" == "performance | montenegro"
export function normName(s) {
  if (s === null || s === undefined) return "";
  let t = String(s).replace(/\+/g, " ");
  try { t = decodeURIComponent(t); } catch (e) { /* nije ispravno kodiran – ostavi kako jeste */ }
  return t.toLowerCase().replace(/\s+/g, " ").trim();
}

// Grupa kampanje = prvi deo naziva pre | _ - : (npr. "Performance | …", "Marketing_…")
export function groupOf(name) {
  const first = String(name || "").split(/\s*[|_:–—-]\s*/)[0].trim();
  if (!first || first.length > 30) return "Other";
  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

// Organski Facebook/Instagram saobraćaj: GA4 ga označava kampanjom "(referral)"/"(organic)", ili nema nikakav UTM
// a medium je referral/organic. Takav red ne pripada oglasima – prikazuje se posebno.
const ORGANIC_CAMP = new Set(["(referral)", "(organic)", "(direct)"]);
const ORGANIC_MEDIUM = new Set(["referral", "organic", "(none)"]);
export function isOrganic(g) {
  if (g.campaign && ORGANIC_CAMP.has(String(g.campaign).toLowerCase())) return true;
  return !g.campaign && !g.term && !g.content && !g.utmId && ORGANIC_MEDIUM.has(String(g.medium || "").toLowerCase());
}

const EMPTY_GA4 = () => ({ ga4_sessions: 0, ga4_purchases: 0, ga4_revenue: 0 });
const EMPTY_META = () => ({ spend: 0, impressions: 0, clicks: 0, link_clicks: 0, meta_purchases: 0, meta_revenue: 0, view_content: 0, add_to_cart: 0, initiate_checkout: 0 });
function addMeta(t, r, fx) {
  t.spend += fx(num(r.spend));
  t.impressions += num(r.impressions);
  t.clicks += num(r.clicks);
  t.link_clicks += num(r.link_clicks);
  t.meta_purchases += num(r.purchases);
  t.meta_revenue += fx(num(r.revenue));
  t.view_content += num(r.view_content);
  t.add_to_cart += num(r.add_to_cart);
  t.initiate_checkout += num(r.initiate_checkout);
}
function addGa4(t, g) { t.ga4_sessions += g.sessions; t.ga4_purchases += g.purchases; t.ga4_revenue += g.revenue; }
function round(o) {
  for (const k of ["spend", "meta_revenue", "ga4_revenue"]) if (k in o) o[k] = r2(o[k]);
  for (const k of ["meta_purchases", "ga4_purchases"]) if (k in o) o[k] = r2(o[k]);
  return o;
}

// Glavni deo spajanja – izdvojen da bi mogao da se testira bez baze i GA4
export function buildReport({ metaRows, campRows, ga4Rows, modes, toEur, ga4ToEur }) {
  const allow = (m) => modes.has("auto") || modes.has(m);

  // ── Meta stablo: kampanja → ad set → oglas ──
  const camps = new Map();
  const adIndex = new Map();        // ad_id → { camp, adset, ad }
  const daily = new Map();
  const totals = { ...EMPTY_META(), ...EMPTY_GA4() };
  const getCamp = (r) => {
    const key = `${r.account_id}|${r.campaign_id || "?"}`;
    let c = camps.get(key);
    if (!c) {
      c = { campaign_id: r.campaign_id || null, campaign_name: r.campaign_name || null, account_id: r.account_id, group: groupOf(r.campaign_name), ...EMPTY_META(), ...EMPTY_GA4(), ga4_unassigned_revenue: 0, adsets: new Map(), _names: new Set(), _daily: new Map() };
      camps.set(key, c);
    }
    if (r.campaign_name) c._names.add(r.campaign_name);
    if (r.campaign_name && (!c._last || r.date >= c._last)) { c.campaign_name = r.campaign_name; c._last = r.date; c.group = groupOf(r.campaign_name); }
    return c;
  };
  const cday = (c, d) => { let x = c._daily.get(d); if (!x) { x = { date: d, spend: 0, meta_revenue: 0, ga4_revenue: 0 }; c._daily.set(d, x); } return x; };
  const day = (d) => { let x = daily.get(d); if (!x) { x = { date: d, spend: 0, meta_revenue: 0, ga4_revenue: 0 }; daily.set(d, x); } return x; };

  for (const r of metaRows) {
    const fx = (v) => toEur(v, r.currency);
    const c = getCamp(r);
    addMeta(c, r, fx);
    addMeta(totals, r, fx);
    const sid = r.adset_id || "?";
    let s = c.adsets.get(sid);
    if (!s) { s = { adset_id: r.adset_id || null, adset_name: r.adset_name || null, ...EMPTY_META(), ...EMPTY_GA4(), ads: new Map() }; c.adsets.set(sid, s); }
    if (r.adset_name) s.adset_name = r.adset_name;
    addMeta(s, r, fx);
    let a = s.ads.get(r.ad_id);
    if (!a) { a = { ad_id: r.ad_id, ad_name: r.ad_name || null, ...EMPTY_META(), ...EMPTY_GA4() }; s.ads.set(r.ad_id, a); }
    if (r.ad_name) a.ad_name = r.ad_name;
    addMeta(a, r, fx);
    adIndex.set(String(r.ad_id), { c, s, a });
    const dd = day(r.date); dd.spend += fx(num(r.spend)); dd.meta_revenue += fx(num(r.revenue));
    const cd = cday(c, r.date); cd.spend += fx(num(r.spend)); cd.meta_revenue += fx(num(r.revenue));
  }
  // Nalozi bez podataka po oglasu – samo po kampanji (npr. stariji uvoz)
  for (const r of campRows) {
    const fx = (v) => toEur(v, r.currency);
    const c = getCamp(r);
    addMeta(c, r, fx);
    addMeta(totals, r, fx);
    const dd = day(r.date); dd.spend += fx(num(r.spend)); dd.meta_revenue += fx(num(r.revenue));
    const cd = cday(c, r.date); cd.spend += fx(num(r.spend)); cd.meta_revenue += fx(num(r.revenue));
  }

  // Indeksi kampanja: po ID-ju i po očišćenom nazivu (svi nazivi viđeni u periodu)
  const campById = new Map();
  const campByName = new Map();     // naziv → kampanja, ili null ako je naziv dvosmislen (dve kampanje isto ime)
  for (const c of camps.values()) {
    if (c.campaign_id) campById.set(String(c.campaign_id), c);
    for (const n of c._names) {
      const k = normName(n);
      if (!k) continue;
      if (campByName.has(k) && campByName.get(k) !== c) campByName.set(k, null);
      else campByName.set(k, c);
    }
  }

  // ── GA4: svaki red Meta saobraćaja kroz lanac spajanja ──
  const unmatched = { ...EMPTY_GA4(), top: new Map() };
  const organic = EMPTY_GA4();        // link iz običnog posta / stranice (bez UTM-a) – nije oglas
  const how = { ad_id: 0, campaign_id: 0, campaign_name: 0 };
  let ambiguous = 0;
  let ga4MetaRevenue = 0;
  for (const g0 of ga4Rows || []) {
    const g = { ...g0, revenue: ga4ToEur(g0.revenue) };
    if (isOrganic(g)) { addGa4(organic, g); continue; }
    ga4MetaRevenue += g.revenue;
    addGa4(totals, g);
    day(g.date).ga4_revenue += g.revenue;

    let done = false;
    if (allow("ad_id")) {
      for (const v of [g.term, g.utmId, g.content]) {
        const hit = v && adIndex.get(String(v).trim());
        if (hit) { addGa4(hit.c, g); addGa4(hit.s, g); addGa4(hit.a, g); cday(hit.c, g.date).ga4_revenue += g.revenue; how.ad_id += g.revenue; done = true; break; }
      }
    }
    if (!done && allow("campaign_id")) {
      for (const v of [g.campaign, g.utmId]) {
        const c = v && campById.get(String(v).trim());
        if (c) { addGa4(c, g); c.ga4_unassigned_revenue += g.revenue; cday(c, g.date).ga4_revenue += g.revenue; how.campaign_id += g.revenue; done = true; break; }
      }
    }
    if (!done && allow("campaign_name")) {
      const k = normName(g.campaign);
      if (k && campByName.has(k)) {
        const c = campByName.get(k);
        if (c) { addGa4(c, g); c.ga4_unassigned_revenue += g.revenue; cday(c, g.date).ga4_revenue += g.revenue; how.campaign_name += g.revenue; done = true; }
        else ambiguous += g.revenue;
      }
    }
    if (!done) {
      addGa4(unmatched, g);
      const label = g.campaign || "(not set)";
      unmatched.top.set(label, (unmatched.top.get(label) || 0) + g.revenue);
    }
  }

  // ── Izlaz ──
  const campaigns = [...camps.values()].map((c) => {
    const adsets = [...c.adsets.values()].map((s) => {
      const ads = [...s.ads.values()].map((a) => round(a)).sort((x, y) => y.spend - x.spend);
      const { ads: _, ...rest } = s;
      return { ...round(rest), ads };
    }).sort((x, y) => y.spend - x.spend);
    const { adsets: _a, _names, _last, _daily, ...rest } = c;
    const daily = [..._daily.values()].sort((a, b) => (a.date < b.date ? -1 : 1)).map((d) => ({ date: d.date, spend: r2(d.spend), meta_revenue: r2(d.meta_revenue), ga4_revenue: r2(d.ga4_revenue) }));
    return { ...round(rest), ga4_unassigned_revenue: r2(c.ga4_unassigned_revenue), adsets, daily };
  }).sort((x, y) => y.spend - x.spend);

  const groupSpend = new Map();
  for (const c of campaigns) groupSpend.set(c.group, (groupSpend.get(c.group) || 0) + c.spend);
  const matchedRev = how.ad_id + how.campaign_id + how.campaign_name;

  return {
    totals: round(totals),
    groups: [...groupSpend.entries()].sort((a, b) => b[1] - a[1]).map(([g]) => g),
    campaigns,
    daily: [...daily.values()].sort((a, b) => (a.date < b.date ? -1 : 1)).map((d) => ({ date: d.date, spend: r2(d.spend), meta_revenue: r2(d.meta_revenue), ga4_revenue: r2(d.ga4_revenue) })),
    match: {
      ga4_meta_revenue: r2(ga4MetaRevenue),
      matched_revenue: r2(matchedRev),
      matched_share: ga4MetaRevenue > 0 ? Math.floor((matchedRev / ga4MetaRevenue) * 1000) / 10 : null, // u %, zaokruženo NADOLE (da "100%" znači zaista sve)
      by: { ad_id: r2(how.ad_id), campaign_id: r2(how.campaign_id), campaign_name: r2(how.campaign_name) },
      ambiguous_revenue: r2(ambiguous)
    },
    organic: { ga4_sessions: organic.ga4_sessions, ga4_purchases: r2(organic.ga4_purchases), ga4_revenue: r2(organic.ga4_revenue) },
    unmatched: {
      ga4_sessions: unmatched.ga4_sessions,
      ga4_purchases: r2(unmatched.ga4_purchases),
      ga4_revenue: r2(unmatched.ga4_revenue),
      top: [...unmatched.top.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([value, revenue]) => ({ value, revenue: r2(revenue) }))
    }
  };
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const ctx = await guard(req, res);
  if (!ctx) return;

  const { client_id, from, to, days } = req.query;
  if (!client_id || !/^\d{1,12}$/.test(String(client_id))) return res.status(400).json({ error: "Missing client_id" });
  if (!(await clientInWorkspace(client_id, ctx.membership.workspace_id))) return res.status(404).json({ error: "client_not_found" });

  // Period
  let S, E;
  const yesterday = addDays(new Date().toISOString().slice(0, 10), -1);
  if (from || to) {
    if (!DATE_OK.test(from || "") || !DATE_OK.test(to || "")) return res.status(400).json({ error: "Invalid period" });
    S = from; E = to;
  } else {
    const n = Math.min(Math.max(parseInt(days) || 7, 1), 400);
    E = yesterday; S = addDays(E, -(n - 1));
  }
  const len = dayDiff(S, E) + 1;
  if (!(len >= 1 && len <= 400)) return res.status(400).json({ error: "Period must be 1–400 days" });

  try {
    // Nalozi klijenta
    const accs = await db(`meta_accounts?client_id=eq.${client_id}&select=account_id,utm_match`);
    // Brza provera za ekran: da li klijent ima Meta nalog (prikaz prekidača Google Ads / Meta)
    if (req.query.check === "1") return res.status(200).json({ connected: Array.isArray(accs) && accs.length > 0 });
    if (!Array.isArray(accs) || !accs.length) return res.status(404).json({ error: "no_meta" });
    const ids = accs.map((a) => a.account_id).filter((x) => /^\d{1,30}$/.test(x));
    const inList = `in.(${ids.join(",")})`;
    const modes = new Set(accs.map((a) => a.utm_match || "auto"));
    modes.delete("none");

    // Meta podaci (po oglasu; za naloge bez toga – po kampanji)
    const cols = "account_id,date,campaign_id,campaign_name,currency,spend,impressions,clicks,link_clicks,purchases,revenue,view_content,add_to_cart,initiate_checkout";
    const metaRows = await dbAll(`meta_ad_daily?account_id=${inList}&date=gte.${S}&date=lte.${E}&select=${cols},ad_id,ad_name,adset_id,adset_name,account_name&order=date.asc,ad_id.asc`);
    const withAds = new Set(metaRows.map((r) => r.account_id));
    const campOnly = ids.filter((x) => !withAds.has(x));
    const campRows = campOnly.length
      ? await dbAll(`meta_daily?account_id=in.(${campOnly.join(",")})&date=gte.${S}&date=lte.${E}&select=${cols},account_name&order=date.asc,campaign_id.asc`)
      : [];

    // Kursevi (isti izvor kao ostali moduli) → sve u EUR
    let rates = null;
    try { const fx = await db("exchange_rates?id=eq.1&select=rates"); rates = fx && fx[0] ? fx[0].rates : null; } catch (e) { rates = null; }
    const fxMissing = new Set();
    const toEur = (v, cur) => { const x = convert(v, cur || "EUR", "EUR", rates); if (x === null) { fxMissing.add(cur); return v; } return x; };

    // GA4 (ako je povezan i spajanje nije isključeno)
    let ga4Rows = null, ga4Error = null, ga4Currency = null;
    if (modes.size) {
      const g = await db(`ga4_connections?client_id=eq.${client_id}&select=property_id,refresh_token,currency_code`);
      if (Array.isArray(g) && g.length) {
        ga4Currency = g[0].currency_code || "EUR";
        try {
          const token = await refreshAccessToken(g[0].refresh_token);
          const rep = await ga4FetchAll(g[0].property_id, token, {
            dateRanges: [{ startDate: S, endDate: E }],
            dimensions: ["date", "sessionCampaignName", "sessionManualTerm", "sessionManualAdContent", "sessionCampaignId", "sessionMedium"].map((name) => ({ name })),
            metrics: ["sessions", "transactions", "totalRevenue"].map((name) => ({ name })),
            dimensionFilter: { filter: { fieldName: "sessionSource", stringFilter: { matchType: "PARTIAL_REGEXP", value: META_SOURCE_RE, caseSensitive: false } } }
          }, { maxRows: 200000, limit: createLimiter(2) });
          ga4Rows = (rep.rows || []).map((row) => {
            const d = row.dimensionValues.map((x) => x.value);
            const m = row.metricValues.map((x) => x.value);
            const clean = (v) => (v && v !== "(not set)" && v !== "(none)" ? v : null);
            return { date: ga4Date(d[0]), campaign: clean(d[1]), term: clean(d[2]), content: clean(d[3]), utmId: clean(d[4]), medium: d[5] || null, sessions: num(m[0]), purchases: num(m[1]), revenue: num(m[2]) };
          });
        } catch (e) {
          ga4Error = String(e.message || e).slice(0, 200);
          console.error("[meta-report] GA4", ga4Error);
        }
      }
    }
    const ga4ToEur = (v) => toEur(v, ga4Currency || "EUR");

    const out = buildReport({ metaRows, campRows, ga4Rows: ga4Rows || [], modes, toEur, ga4ToEur });
    const accNames = new Map();
    for (const r of [...metaRows, ...campRows]) if (r.account_name) accNames.set(r.account_id, r.account_name);

    return res.status(200).json({
      period: { from: S, to: E, days: len },
      currency: "EUR",
      fx_missing: [...fxMissing].filter(Boolean),
      accounts: accs.map((a) => ({ account_id: a.account_id, account_name: accNames.get(a.account_id) || null, utm_match: a.utm_match })),
      ga4: ga4Rows ? "ok" : ga4Error ? "error" : modes.size ? "not_connected" : "off",
      ga4_error: ga4Error,
      level: metaRows.length ? (campRows.length ? "mixed" : "ad") : "campaign",
      ...out
    });
  } catch (e) {
    console.error("[meta-report]", e.message);
    if (/meta_accounts|meta_ad_daily|meta_daily/.test(e.message) && /does not exist|Could not find/i.test(e.message)) return res.status(503).json({ error: "setup_missing" });
    return res.status(500).json({ error: "server_error" });
  }
}
