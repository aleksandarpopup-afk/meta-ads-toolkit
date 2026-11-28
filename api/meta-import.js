// api/meta-import.js — prijem Meta statistike iz Make-a (korak 2: po kampanji ILI po oglasu).
// Make svako jutro pošalje POST sa redovima "kampanja × dan" ili "oglas × dan" (modul Facebook Insights).
//  • red sa ad_id      → tabela meta_ad_daily (po oglasu)
//  • red bez ad_id     → tabela meta_daily    (po kampanji)
// Zaštita: tajni ključ u zaglavlju "x-import-key" mora da se poklapa sa META_IMPORT_SECRET u Vercel-u.
// Upis je "upsert": isti nalog + dan + kampanja/oglas se pregazi novim brojkama
// (Meta naknadno dopisuje konverzije, zato Make svaki dan šalje poslednjih 7 dana).
// Brojke za kupovine/korpu… mogu da stignu na dva načina:
//  • "ravno" (purchases, revenue, view_content, add_to_cart, initiate_checkout, inline_link_clicks) – izdvojeno već u Make-u (manji paket)
//  • kao Meta liste "actions" / "action_values" – izdvajamo ovde
import crypto from "crypto";
import { dbHeaders, SUPABASE_URL } from "./_lib/auth.js";

const MAX_ROWS = 5000;
const CUR_RE = /^[A-Z]{3}$/;
const ID_RE = /^\d{1,30}$/;

// Tajni ključ – poređenje otporno na merenje vremena
function keyOk(given) {
  const secret = process.env.META_IMPORT_SECRET || "";
  if (secret.length < 24 || typeof given !== "string") return false;
  const a = Buffer.from(given), b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Make šalje datum kao UTC vreme (npr. "2026-11-19T23:00:00.000Z" za 20. novembar u Beogradu).
// Čist datum "YYYY-MM-DD" uzimamo kakav jeste; za vreme dodamo 12h i uzmemo UTC datum
// (tačno za sve vremenske zone od −12h do +12h).
function toDay(v) {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const t = Date.parse(s);
  if (!isFinite(t)) return null;
  return new Date(t + 12 * 3600 * 1000).toISOString().slice(0, 10);
}

const has = (v) => v !== undefined && v !== null && v !== "";
const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };
const int = (v) => Math.max(0, Math.round(num(v)));
const str = (v, max) => (has(v) ? String(v).slice(0, max) : null);
const id = (v) => { const s = has(v) ? String(v).trim().replace(/^act_/, "") : ""; return ID_RE.test(s) ? s : null; };

// Iz Meta liste akcija uzmi prvu postojeću vrstu (redosled = prioritet). Nikad ne sabiramo vrste – iste kupovine
// Meta prikazuje na više načina (purchase, omni_purchase, pixel…).
function pick(list, types) {
  if (!Array.isArray(list)) return 0;
  for (const t of types) {
    const a = list.find((x) => x && x.action_type === t);
    if (a) return num(a.value);
  }
  return 0;
}
const PURCHASE = ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase"];
const VIEW = ["omni_view_content", "view_content", "offsite_conversion.fb_pixel_view_content"];
const CART = ["omni_add_to_cart", "add_to_cart", "offsite_conversion.fb_pixel_add_to_cart"];
const CHECKOUT = ["omni_initiated_checkout", "initiate_checkout", "offsite_conversion.fb_pixel_initiate_checkout"];
// "Ravno" polje ako je stiglo, inače iz Meta liste
const metric = (r, flat, list, types) => (has(r[flat]) ? num(r[flat]) : pick(r[list], types));

// Prihvata: niz redova, {rows:[...]}, {data:[...]}, ili izvoz iz Make-a {"Bundle 1":{...}, ...}
function extractRows(body) {
  if (Array.isArray(body)) return body;
  if (body && Array.isArray(body.rows)) return body.rows;
  if (body && Array.isArray(body.data)) return body.data;
  if (body && typeof body === "object") {
    const vals = Object.values(body).filter((v) => v && typeof v === "object" && !Array.isArray(v) && ("campaign_id" in v || "ad_id" in v));
    if (vals.length) return vals;
  }
  return null;
}

async function upsert(table, conflict, list) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}?on_conflict=${conflict}`, {
    method: "POST",
    headers: { ...dbHeaders, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(list)
  });
  if (!r.ok) {
    const t = (await r.text()).slice(0, 300);
    if (new RegExp(table).test(t) && /does not exist|Could not find/i.test(t)) throw new Error("setup_missing");
    throw new Error(`Baza ${r.status}: ${t}`);
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "method" });
  if (!keyOk(req.headers["x-import-key"])) return res.status(401).json({ error: "unauthorized" });

  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body || "null"); } catch { return res.status(400).json({ error: "bad_json" }); } }
  const rows = extractRows(body);
  if (!rows || !rows.length) return res.status(400).json({ error: "no_rows" });
  if (rows.length > MAX_ROWS) return res.status(413).json({ error: "too_many_rows", max: MAX_ROWS });

  const ads = new Map();   // nalog|dan|oglas   – ako isti red stigne dvaput, važi poslednji
  const camps = new Map(); // nalog|dan|kampanja
  let skipped = 0;
  const now = new Date().toISOString();

  for (const r of rows) {
    if (!r || typeof r !== "object") { skipped++; continue; }
    const account_id = id(r.account_id);
    const date = toDay(r.date_start);
    const campaign_id = id(r.campaign_id);
    const ad_id = id(r.ad_id);
    if (!account_id || !date || (!ad_id && !campaign_id)) { skipped++; continue; }

    const m = {
      account_id,
      date,
      campaign_id,
      campaign_name: str(r.campaign_name, 300),
      account_name: str(r.account_name, 300),
      currency: typeof r.account_currency === "string" && CUR_RE.test(r.account_currency) ? r.account_currency : null,
      spend: num(r.spend),
      impressions: int(r.impressions),
      clicks: int(r.clicks),
      link_clicks: int(has(r.inline_link_clicks) ? r.inline_link_clicks : pick(r.actions, ["link_click"])),
      purchases: metric(r, "purchases", "actions", PURCHASE),
      revenue: metric(r, "revenue", "action_values", PURCHASE),
      view_content: metric(r, "view_content", "actions", VIEW),
      add_to_cart: metric(r, "add_to_cart", "actions", CART),
      initiate_checkout: metric(r, "initiate_checkout", "actions", CHECKOUT),
      updated_at: now
    };

    if (ad_id) {
      ads.set(`${account_id}|${date}|${ad_id}`, {
        ...m,
        ad_id,
        ad_name: str(r.ad_name, 300),
        adset_id: id(r.adset_id),
        adset_name: str(r.adset_name, 300)
      });
    } else {
      camps.set(`${account_id}|${date}|${campaign_id}`, m);
    }
  }

  const adList = [...ads.values()];
  const campList = [...camps.values()];
  if (!adList.length && !campList.length) return res.status(400).json({ error: "no_valid_rows", skipped });

  try {
    if (adList.length) await upsert("meta_ad_daily", "account_id,date,ad_id", adList);
    if (campList.length) await upsert("meta_daily", "account_id,date,campaign_id", campList);
    const all = [...adList, ...campList];
    const dates = all.map((x) => x.date).sort();
    return res.status(200).json({
      ok: true,
      level: adList.length && campList.length ? "mixed" : adList.length ? "ad" : "campaign",
      saved: all.length,
      skipped,
      accounts: [...new Set(all.map((x) => x.account_id))].length,
      from: dates[0],
      to: dates[dates.length - 1]
    });
  } catch (err) {
    console.error("[meta-import]", err.message);
    if (err.message === "setup_missing") return res.status(503).json({ error: "setup_missing" });
    return res.status(500).json({ error: "db_error" });
  }
}
