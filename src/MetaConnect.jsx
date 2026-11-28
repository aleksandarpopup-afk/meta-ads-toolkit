// src/MetaConnect.jsx — Meta oglasni nalozi klijenta u modulu Clients (poseban fajl, učitava se tek kad zatreba).
// Korisnik upiše ID naloga iz Ads Manager-a; podatke svako jutro povlači Make (nalog ulazi u spisak automatski).
import { useState, useEffect } from "react";

const C = {
  sur: "rgba(255,255,255,0.04)", brd: "rgba(255,255,255,0.08)",
  txt: "#fff", mut: "rgba(255,255,255,0.4)", grn: "#34D399", yel: "#FBBF24", red: "#F87171", blu: "#60A5FA"
};
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (s, n) => { const [y, m, d] = s.split("-").map(Number); const x = new Date(y, m - 1, d); x.setDate(x.getDate() + n); return iso(x); };
const fmtDate = (s, sr) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString(sr ? "sr-RS" : "en-GB"); };

export default function MetaConnect({ clientId, sr }) {
  const [list, setList] = useState(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState(false);
  const [val, setVal] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  const load = () => {
    setErr("");
    fetch(`/api/meta-accounts?client_id=${clientId}`)
      .then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || "error"); return d; })
      .then((d) => setList(d.accounts || []))
      .catch((e) => { setList([]); setErr(e.message); });
  };
  useEffect(() => { setList(null); setOpen(false); setVal(""); setMsg(""); load(); }, [clientId]); // eslint-disable-line react-hooks/exhaustive-deps

  const clean = val.trim().replace(/^act_/i, "").replace(/\s/g, "");
  const valid = /^\d{5,25}$/.test(clean);

  const connect = async () => {
    if (!valid) return;
    setSaving(true); setMsg("");
    try {
      const r = await fetch("/api/meta-accounts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_id: clientId, account_id: clean }) });
      const d = await r.json().catch(() => ({}));
      if (r.status === 409) setMsg(sr ? "Ovaj Meta nalog je već povezan sa drugim klijentom." : "This Meta account is already connected to another client.");
      else if (!r.ok) setMsg(sr ? "Povezivanje nije uspelo. Proveri ID i pokušaj ponovo." : "Connecting failed. Check the ID and try again.");
      else { setVal(""); setOpen(false); load(); }
    } catch (e) { setMsg(sr ? "Povezivanje nije uspelo. Proveri internet vezu." : "Connecting failed. Check your connection."); }
    setSaving(false);
  };

  const remove = async (acc) => {
    if (!window.confirm(sr ? `Otkači Meta nalog ${acc} od ovog klijenta? Već preuzeti podaci ostaju, ali novi više neće stizati.` : `Disconnect Meta account ${acc} from this client? Data already collected stays, but no new data will arrive.`)) return;
    try { await fetch(`/api/meta-accounts?client_id=${clientId}&account_id=${acc}`, { method: "DELETE" }); } catch (e) {}
    load();
  };

  const today = iso(new Date());
  const yest = addDays(today, -1);
  const status = (a) => {
    if (!a.last_date) return { c: C.yel, t: sr ? "Čeka prve podatke – stižu sledećeg jutra posle 7h" : "Waiting for first data – arrives the next morning after 7:00" };
    if (a.last_date < addDays(yest, -1)) return { c: C.yel, t: sr ? `Podaci kasne (poslednji dan ${fmtDate(a.last_date, sr)}) – proveri jutarnji Make scenario i pristup nalogu.` : `Data is late (last day ${fmtDate(a.last_date, sr)}) – check the morning Make scenario and account access.` };
    return { c: C.grn, t: sr ? `Podaci stižu · zaključno sa ${fmtDate(a.last_date, sr)}` : `Data arriving · up to ${fmtDate(a.last_date, sr)}` };
  };

  const btn = (color, bg, border) => ({ background: bg, border: `1px solid ${border}`, borderRadius: 8, color, fontSize: 12, fontWeight: 700, padding: "8px 14px", cursor: "pointer", whiteSpace: "nowrap" });

  return <div style={{ background: C.sur, border: `1px solid ${C.brd}`, borderRadius: 12, padding: "14px 16px", marginBottom: 20 }}>
    {list === null && <div style={{ color: C.mut, fontSize: 12 }}>{sr ? "Proveravam Meta status..." : "Checking Meta status..."}</div>}
    {err === "setup_missing" && <div style={{ color: C.yel, fontSize: 12 }}>{sr ? "Meta tabele još nisu napravljene u bazi." : "Meta tables are not set up in the database yet."}</div>}

    {list && list.map((a) => { const s = status(a); return <div key={a.account_id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 10 }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ color: C.grn, fontWeight: 700, fontSize: 13 }}>✅ {sr ? "Meta povezana" : "Meta connected"}</div>
        <div style={{ color: C.mut, fontSize: 11, marginTop: 2 }}>{a.account_name ? `${a.account_name} · ` : ""}act_{a.account_id}{a.currency ? ` · ${a.currency}` : ""}</div>
        <div style={{ color: s.c, fontSize: 11, marginTop: 2 }}>{s.t}</div>
      </div>
      <button onClick={() => remove(a.account_id)} style={{ ...btn(C.red, "rgba(239,68,68,0.1)", "rgba(239,68,68,0.2)"), fontSize: 11, fontWeight: 600, padding: "6px 12px" }}>{sr ? "Otkači" : "Disconnect"}</button>
    </div>; })}

    {list && !open && <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
      <div style={{ color: C.mut, fontSize: 12 }}>{list.length ? (sr ? "Klijent ima još jedan Meta nalog?" : "Does the client have another Meta account?") : (sr ? "Meta nije povezana za ovog klijenta" : "Meta is not connected for this client")}</div>
      <button onClick={() => { setOpen(true); setMsg(""); }} style={btn(C.blu, "rgba(24,119,242,0.15)", "rgba(24,119,242,0.35)")}>🔗 {list.length ? (sr ? "Dodaj Meta nalog" : "Add Meta account") : (sr ? "Poveži Metu" : "Connect Meta")}</button>
    </div>}

    {list && open && <div>
      <div style={{ color: C.txt, fontWeight: 700, fontSize: 13, marginBottom: 8 }}>{sr ? "ID Meta oglasnog naloga" : "Meta ad account ID"}</div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input value={val} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => e.key === "Enter" && connect()} autoFocus placeholder="act_1234567890" inputMode="numeric" style={{ flex: 1, minWidth: 200, padding: "10px 14px", borderRadius: 10, border: `1px solid ${C.brd}`, background: "rgba(255,255,255,0.05)", color: C.txt, fontSize: 13 }} />
        <button onClick={connect} disabled={!valid || saving} style={{ ...btn("#fff", valid ? "linear-gradient(135deg,#6366F1,#4f46e5)" : "rgba(99,102,241,0.3)", "transparent"), cursor: valid && !saving ? "pointer" : "default" }}>{saving ? "..." : (sr ? "Poveži" : "Connect")}</button>
        <button onClick={() => { setOpen(false); setVal(""); setMsg(""); }} style={{ background: "none", border: "none", color: C.mut, cursor: "pointer", fontSize: 12 }}>{sr ? "Otkaži" : "Cancel"}</button>
      </div>
      {val.trim() && !valid && <div style={{ color: C.yel, fontSize: 11, marginTop: 6 }}>{sr ? "ID se sastoji samo od brojeva (sa ili bez act_ na početku)." : "The ID contains only digits (with or without act_ in front)."}</div>}
      {msg && <div style={{ color: C.red, fontSize: 12, marginTop: 6 }}>{msg}</div>}
      <div style={{ color: C.mut, fontSize: 11, marginTop: 8, lineHeight: 1.5 }}>{sr ? "Gde ga naći: otvori Ads Manager za taj nalog – u adresi pregledača piše act=… i brojevi. Prvi podaci stižu sledećeg jutra posle 7h." : "Where to find it: open Ads Manager for that account – the browser address contains act=… followed by digits. First data arrives the next morning after 7:00."}</div>
    </div>}
  </div>;
}
