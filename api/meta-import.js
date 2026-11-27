// api/meta-import.js — prijem Meta statistike iz Make-a (korak 1).
// Make svako jutro pošalje POST sa redovima "kampanja × dan" (iz modula Facebook Insights).
// Zaštita: tajni ključ u zaglavlju "x-import-key" mora da se poklapa sa META_IMPORT_SECRET u Vercel-u.
// Upis je "upsert": isti nalog + dan + kampanja se pregazi novim brojkama
// (Meta naknadno dopisuje konverzije, zato Make svaki dan šalje poslednjih 7 dana).
import crypto from "crypto";
import { dbHeaders, SUPABASE_URL } from "./_lib/auth.js";

const MAX_ROWS = 5000;
const CUR_RE = /^[A-Z]{3}$/;

// Tajni ključ – poređenje otporno na merenje vremena
function keyOk(given) {
  const secret = process.env.META_IMPORT_SECRET || "";
  if (secret.length < 24 || typeof given !== "string") return false;
  const a = Buffer.from(given), b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Make šalje datum kao UTC vreme (npr. "2026-11-19T23:00:00.000Z" za 20. novembar u Beogradu).
// Ako stigne čist datum "YYYY-MM-DD" – uzimamo ga takav kakav je.
// Ako stigne vreme – dodamo 12h i uzmemo UTC datum: tačno za sve vremenske zone od −12h do +12h.
function toDay(v) {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const t = Date.parse(s);
  if (!isFinite(t)) return null;
  return new Date(t + 12 * 3600 * 1000).toISOString().slice(0, 10);
}

const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };
const int = (v) => Math.max(0, Math.round(num(v)));
const str = (v, max) => (v === null || v === undefined ? null : String(v).slice(0, max));

// Iz liste akcija uzmi prvu postojeću vrstu (redosled = prioritet). Nikad ne sabiramo vrste – iste kupovine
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

// Prihvata: niz redova, {rows:[...]}, {data:[...]}, ili izvoz iz Make-a {"Bundle 1":{...}, ...}
function extractRows(body) {
  if (Array.isArray(body)) return body;
  if (body && Array.isArray(body.rows)) return body.rows;
  if (body && Array.isArray(body.data)) return body.data;
  if (body && typeof body === "object") {
    const vals = Object.values(body).filter((v) => v && typeof v === "object" && !Array.isArray(v) && "campaign_id" in v);
    if (vals.length) return vals;
  }
  return null;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "method" });
  if (!keyOk(req.headers["x-import-key"])) return res.status(401).json({ error: "unauthorized" });

  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body || "null"); } catch { return res.status(400).json({ error: "bad_json" }); } }
  const rows = extractRows(body);
  if (!rows || !rows.length) return res.status(400).json({ error: "no_rows" });
  if (rows.length > MAX_ROWS) return res.status(413).json({ error: "too_many_rows", max: MAX_ROWS });

  const out = new Map(); // ključ: nalog|dan|kampanja – ako isti red stigne dvaput, važi poslednji
  let skipped = 0;
  for (const r of rows) {
    const account_id = str(r && r.account_id, 40);
    const campaign_id = str(r && r.campaign_id, 40);
    const date = toDay(r && r.date_start);
    if (!account_id || !/^\d+$/.test(account_id.replace(/^act_/, "")) || !campaign_id || !/^\d+$/.test(campaign_id) || !date) { skipped++; continue; }
    const acc = account_id.replace(/^act_/, "");
    const cur = typeof r.account_currency === "string" && CUR_RE.test(r.account_currency) ? r.account_currency : null;
    out.set(`${acc}|${date}|${campaign_id}`, {
      account_id: acc,
      date,
      campaign_id,
      campaign_name: str(r.campaign_name, 300),
      account_name: str(r.account_name, 300),
      currency: cur,
      spend: num(r.spend),
      impressions: int(r.impressions),
      clicks: int(r.clicks),
      link_clicks: int(r.inline_link_clicks !== undefined ? r.inline_link_clicks : pick(r.actions, ["link_click"])),
      purchases: pick(r.actions, PURCHASE),
      revenue: pick(r.action_values, PURCHASE),
      view_content: pick(r.actions, VIEW),
      add_to_cart: pick(r.actions, CART),
      initiate_checkout: pick(r.actions, CHECKOUT),
      updated_at: new Date().toISOString()
    });
  }
  const list = [...out.values()];
  if (!list.length) return res.status(400).json({ error: "no_valid_rows", skipped });

  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/meta_daily?on_conflict=account_id,date,campaign_id`, {
      method: "POST",
      headers: { ...dbHeaders, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(list)
    });
    if (!r.ok) {
      const t = (await r.text()).slice(0, 300);
      if (/meta_daily/.test(t) && /does not exist|Could not find/i.test(t)) return res.status(503).json({ error: "setup_missing" });
      throw new Error(`Baza ${r.status}: ${t}`);
    }
    const dates = list.map((x) => x.date).sort();
    return res.status(200).json({
      ok: true,
      saved: list.length,
      skipped,
      accounts: [...new Set(list.map((x) => x.account_id))].length,
      from: dates[0],
      to: dates[dates.length - 1]
    });
  } catch (err) {
    console.error("[meta-import]", err.message);
    return res.status(500).json({ error: "db_error" });
  }
}
