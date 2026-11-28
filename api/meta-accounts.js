// api/meta-accounts.js — Meta oglasni nalozi klijenata (tabela meta_accounts).
//  • Ekran Clients (prijavljen korisnik):
//      GET    ?client_id=..                      → nalozi klijenta + do kog dana stižu podaci
//      POST   {client_id, account_id}            → poveži nalog (ID iz Ads Manager-a: act_123… ili 123…)
//      DELETE ?client_id=..&account_id=..        → otkači nalog (već preuzeti podaci ostaju u bazi)
//  • Make (svako jutro, sa tajnim ključem u zaglavlju "x-import-key"):
//      GET    (bez client_id)                    → spisak SVIH povezanih naloga koje treba povući
import crypto from "crypto";
import { guard, clientInWorkspace, dbHeaders, SUPABASE_URL } from "./_lib/auth.js";

const ACC_RE = /^\d{5,25}$/;

function keyOk(given) {
  const secret = process.env.META_IMPORT_SECRET || "";
  if (secret.length < 24 || typeof given !== "string") return false;
  const a = Buffer.from(given), b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function db(path, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { ...dbHeaders, "Content-Type": "application/json", ...(init.headers || {}) } });
  const txt = await r.text();
  let d = null;
  try { d = txt ? JSON.parse(txt) : null; } catch (e) { d = txt; }
  if (!r.ok) {
    const msg = typeof d === "object" && d ? d.message || JSON.stringify(d) : String(d);
    if (/meta_accounts/.test(msg) && /does not exist|Could not find/i.test(msg)) throw new Error("setup_missing");
    throw new Error(`Baza ${r.status}: ${String(msg).slice(0, 200)}`);
  }
  return d;
}

const cleanAcc = (v) => String(v || "").trim().replace(/^act_/i, "").replace(/\s/g, "");

export default async function handler(req, res) {
  if (req.method === "OPTIONS") return res.status(200).end();

  try {
    // ── Make: spisak svih naloga (samo sa tajnim ključem)
    if (req.method === "GET" && req.headers["x-import-key"] !== undefined) {
      if (!keyOk(req.headers["x-import-key"])) return res.status(401).json({ error: "unauthorized" });
      const rows = await db("meta_accounts?select=account_id&order=account_id.asc");
      const ids = [...new Set((rows || []).map((r) => r.account_id).filter((x) => ACC_RE.test(x)))];
      return res.status(200).json({ accounts: ids.map((id) => ({ account_id: id, act_id: `act_${id}` })) });
    }

    const ctx = await guard(req, res);
    if (!ctx) return;
    const ws = ctx.membership.workspace_id;
    const body = req.method === "POST" ? (typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {}) : {};
    const clientId = Number(req.method === "POST" ? body.client_id : req.query.client_id);
    if (!Number.isInteger(clientId) || clientId <= 0) return res.status(400).json({ error: "Missing client_id" });
    if (!(await clientInWorkspace(clientId, ws))) return res.status(404).json({ error: "client_not_found" });

    // ── GET: nalozi klijenta + poslednji dan sa podacima
    if (req.method === "GET") {
      const rows = await db(`meta_accounts?client_id=eq.${clientId}&select=account_id,utm_match,created_at&order=created_at.asc`);
      const out = [];
      for (const a of rows || []) {
        let last = null;
        if (ACC_RE.test(a.account_id)) {
          const l = await db(`meta_ad_daily?account_id=eq.${a.account_id}&select=date,account_name,currency&order=date.desc&limit=1`);
          last = l && l[0] ? l[0] : null;
        }
        out.push({ account_id: a.account_id, utm_match: a.utm_match, created_at: a.created_at, account_name: last ? last.account_name : null, currency: last ? last.currency : null, last_date: last ? String(last.date).slice(0, 10) : null });
      }
      return res.status(200).json({ accounts: out });
    }

    // ── POST: poveži nalog
    if (req.method === "POST") {
      const acc = cleanAcc(body.account_id);
      if (!ACC_RE.test(acc)) return res.status(400).json({ error: "invalid_account" });
      const existing = await db(`meta_accounts?account_id=eq.${acc}&select=client_id`);
      if (existing && existing.length) {
        if (Number(existing[0].client_id) === clientId) return res.status(200).json({ ok: true, account_id: acc, already: true });
        return res.status(409).json({ error: "taken" }); // nalog je već povezan sa drugim klijentom
      }
      await db("meta_accounts", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ account_id: acc, client_id: clientId, utm_match: "auto" }) });
      return res.status(200).json({ ok: true, account_id: acc });
    }

    // ── DELETE: otkači nalog
    if (req.method === "DELETE") {
      const acc = cleanAcc(req.query.account_id);
      if (!ACC_RE.test(acc)) return res.status(400).json({ error: "invalid_account" });
      await db(`meta_accounts?account_id=eq.${acc}&client_id=eq.${clientId}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: "Method not allowed" });
  } catch (e) {
    console.error("[meta-accounts]", e.message);
    if (e.message === "setup_missing") return res.status(503).json({ error: "setup_missing" });
    return res.status(500).json({ error: "server_error" });
  }
}
