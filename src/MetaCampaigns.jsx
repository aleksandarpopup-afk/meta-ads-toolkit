// src/MetaCampaigns.jsx — Meta prikaz u Campaign Intelligence (poseban fajl, App.jsx ga učitava tek kad zatreba).
// Podaci: /api/meta-report (Meta brojke iz baze + GA4 prihod spojen po oglasu / kampanji).
// Načelo: GA4 prihod i Meta prihod se uvek prikazuju ODVOJENO, nikad sabrano.
import { useState, useEffect, useMemo, useRef, Fragment } from "react";

const C = {
  sur: "rgba(255,255,255,0.04)", brd: "rgba(255,255,255,0.08)",
  txt: "#fff", mut: "rgba(255,255,255,0.4)", dim: "rgba(255,255,255,0.2)",
  acl: "#A5B4FC", grn: "#34D399", yel: "#FBBF24", red: "#F87171", blu: "#60A5FA"
};

const money = (v) => {
  try { return new Intl.NumberFormat("sr-RS", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(v || 0); }
  catch (e) { return `${Math.round(v || 0)} EUR`; }
};
const money2 = (v) => {
  try { return new Intl.NumberFormat("sr-RS", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v || 0); }
  catch (e) { return `${(v || 0).toFixed(2)} EUR`; }
};
const roas = (rev, spend) => (spend > 0 ? rev / spend : null);
const fmtRoas = (x) => (x === null ? "—" : x.toFixed(2) + "x");
const pct = (a, b, sr) => (b > 0 ? ((a / b) * 100).toFixed(2).replace(".", sr ? "," : ".") + "%" : "—");

const ckey = (c) => `${c.account_id}:${c.campaign_id}`;

// Izabrane kampanje (prazno = sve), pa pretraga: kampanja koja se poklapa ostaje cela;
// inače ostaju samo ad setovi / oglasi koji se poklapaju
function filterTree(campaigns, q, sel) {
  const list = sel.size ? campaigns.filter((c) => sel.has(ckey(c))) : campaigns;
  if (!q) return list;
  const has = (s) => String(s || "").toLowerCase().includes(q);
  const out = [];
  for (const c of list) {
    if (has(c.campaign_name) || has(c.campaign_id)) { out.push(c); continue; }
    const adsets = [];
    for (const s of c.adsets || []) {
      if (has(s.adset_name) || has(s.adset_id)) { adsets.push(s); continue; }
      const ads = (s.ads || []).filter((a) => has(a.ad_name) || has(a.ad_id));
      if (ads.length) adsets.push({ ...s, ads, _partial: true });
    }
    if (adsets.length) out.push({ ...c, adsets, _partial: true });
  }
  return out;
}

function Chart({ daily, sr }) {
  if (!daily || daily.length < 2) return null;
  const W = 1000, H = 150, n = daily.length, bw = W / n;
  const maxRev = Math.max(1, ...daily.map((d) => Math.max(d.ga4_revenue, d.meta_revenue)));
  const maxSp = Math.max(1, ...daily.map((d) => d.spend));
  const y = (v) => H - (v / maxRev) * H * 0.92;
  const pts = (k) => daily.map((d, i) => `${(i * bw + bw / 2).toFixed(1)},${y(d[k]).toFixed(1)}`).join(" ");
  const showGa4 = daily.some((d) => d.ga4_revenue > 0);
  const lab = (d) => { const [, m, dd] = d.split("-"); return `${+dd}.${+m}.`; };
  const step = Math.max(1, Math.ceil(n / 10));
  return <div className="pm-in" style={{ background: C.sur, border: `1px solid ${C.brd}`, borderRadius: 12, padding: "14px 16px", marginBottom: 16, animationDelay: "100ms" }}>
    <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
      <div style={{ fontSize: 13, fontWeight: 700 }}>{sr ? "Po danima" : "Day by day"}</div>
      <div style={{ display: "flex", gap: 14, color: C.mut, fontSize: 11, flexWrap: "wrap" }}>
        <span><i style={{ display: "inline-block", width: 10, height: 9, background: "#3b3f63", borderRadius: 2, marginRight: 5 }} />{sr ? "Potrošnja" : "Spend"}</span>
        {showGa4 && <span><i style={{ display: "inline-block", width: 12, height: 3, background: C.grn, marginRight: 5, verticalAlign: 3 }} />{sr ? "Prihod po GA4" : "Revenue (GA4)"}</span>}
        <span><i style={{ display: "inline-block", width: 12, height: 3, background: C.blu, marginRight: 5, verticalAlign: 3 }} />{sr ? "Prihod po Meta" : "Revenue (Meta)"}</span>
      </div>
    </div>
    <svg viewBox={`0 0 ${W} ${H + 18}`} style={{ width: "100%", height: "auto", display: "block" }} role="img" aria-label={sr ? "Potrošnja i prihod po danima" : "Spend and revenue by day"}>
      {daily.map((d, i) => { const h = (d.spend / maxSp) * H * 0.45; return <rect key={d.date} x={i * bw + bw * 0.15} y={H - h} width={bw * 0.7} height={h} rx={2} fill="#3b3f63"><title>{`${lab(d.date)} · ${money(d.spend)}`}</title></rect>; })}
      {showGa4 && <polyline points={pts("ga4_revenue")} fill="none" stroke={C.grn} strokeWidth={2.5} strokeLinejoin="round" />}
      <polyline points={pts("meta_revenue")} fill="none" stroke={C.blu} strokeWidth={2.5} strokeDasharray="6 4" strokeLinejoin="round" />
      {daily.map((d, i) => (i % step === 0 ? <text key={d.date} x={i * bw + bw / 2} y={H + 14} fill="rgba(255,255,255,0.35)" fontSize="11" textAnchor="middle">{lab(d.date)}</text> : null))}
    </svg>
  </div>;
}

export default function MetaCampaigns({ clientId, sr, qs, mob }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState([]);          // izabrane kampanje (ključevi); prazno = sve
  const [pickOpen, setPickOpen] = useState(false);
  const [pickQ, setPickQ] = useState("");
  const pickRef = useRef(null);
  useEffect(() => {
    if (!pickOpen) return;
    const h = (e) => { if (pickRef.current && !pickRef.current.contains(e.target)) setPickOpen(false); };
    const k = (e) => { if (e.key === "Escape") setPickOpen(false); };
    document.addEventListener("mousedown", h); document.addEventListener("keydown", k);
    return () => { document.removeEventListener("mousedown", h); document.removeEventListener("keydown", k); };
  }, [pickOpen]);
  const [open, setOpen] = useState({}); // otvorene kampanje / ad setovi
  const [showUnmatched, setShowUnmatched] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true); setErr(""); setData(null); setOpen({});
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60000);
    fetch(`/api/meta-report?client_id=${clientId}&${qs || "days=7"}`, { signal: ctrl.signal })
      .then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || "error"); return d; })
      .then((d) => { if (alive) { setData(d); const keys = new Set((d.campaigns || []).map(ckey)); setSel((p) => p.filter((k) => keys.has(k))); } })
      .catch((e) => { if (alive) setErr(e.name === "AbortError" ? "timeout" : e.message); })
      .finally(() => { clearTimeout(timer); if (alive) setLoading(false); });
    return () => { alive = false; ctrl.abort(); clearTimeout(timer); };
  }, [clientId, qs]); // eslint-disable-line react-hooks/exhaustive-deps

  const query = q.trim().toLowerCase();
  const selSet = useMemo(() => new Set(sel), [sel]);
  const rows = useMemo(() => (data ? filterTree(data.campaigns || [], query, selSet) : []), [data, query, selSet]);
  // Zbir za ono što je prikazano (izabrana grupa ili pretraga); bez filtera – ukupno sa servera.
  // Kad pretraga zadrži samo deo kampanje, sabiraju se samo prikazani ad setovi / oglasi.
  const shown = useMemo(() => {
    if (!data) return null;
    if (!query && !sel.length) return data.totals;
    const K = ["spend", "impressions", "link_clicks", "meta_revenue", "meta_purchases", "ga4_revenue", "ga4_purchases"];
    const t = Object.fromEntries(K.map((k) => [k, 0]));
    const add = (n) => { for (const k of K) t[k] += n[k] || 0; };
    for (const c of rows) {
      if (!c._partial) { add(c); continue; }
      for (const a of c.adsets) { if (!a._partial) add(a); else a.ads.forEach(add); }
    }
    return t;
  }, [data, rows, query, sel.length]);
  // Grafikon za izabrane kampanje: zbir njihovih dnevnih podataka
  const daily = useMemo(() => {
    if (!data) return [];
    if (!sel.length) return data.daily;
    const m = new Map();
    for (const c of data.campaigns || []) {
      if (!selSet.has(ckey(c))) continue;
      for (const d of c.daily || []) {
        const x = m.get(d.date) || { date: d.date, spend: 0, meta_revenue: 0, ga4_revenue: 0 };
        x.spend += d.spend; x.meta_revenue += d.meta_revenue; x.ga4_revenue += d.ga4_revenue; m.set(d.date, x);
      }
    }
    return [...m.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  }, [data, sel, selSet]);

  const toggle = (key) => setOpen((o) => ({ ...o, [key]: !o[key] }));

  const box = (color, bg, children) => <div style={{ background: bg, border: `1px solid ${color}`, borderRadius: 12, padding: "14px 16px", color: C.txt, fontSize: 13, marginBottom: 16 }}>{children}</div>;

  if (loading) return <div aria-busy="true" aria-label={sr ? "Učitavam Meta podatke" : "Loading Meta data"}>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 10, marginBottom: 16 }}>
      {[0, 1, 2, 3, 4].map((i) => <div key={i} className="pm-sk" style={{ height: 78, borderRadius: 12 }} />)}
    </div>
    <div className="pm-sk" style={{ height: 170, borderRadius: 12, marginBottom: 16 }} />
    {[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="pm-sk" style={{ height: 16, borderRadius: 6, marginBottom: 12 }} />)}
  </div>;

  if (err === "no_meta") return box("rgba(0,212,255,0.2)", "rgba(0,212,255,0.08)", <>🔗 {sr ? "Meta nalog nije povezan za ovog klijenta." : "No Meta ad account is connected for this client."}</>);
  if (err === "setup_missing") return box("rgba(239,68,68,0.3)", "rgba(239,68,68,0.1)", <>⚠️ {sr ? "Meta tabele još nisu napravljene u bazi (SQL)." : "Meta tables are not set up in the database yet (SQL)."}</>);
  if (err) return box("rgba(239,68,68,0.3)", "rgba(239,68,68,0.1)", <>⚠️ {err === "timeout" ? (sr ? "Učitavanje traje predugo. Pokušaj sa kraćim periodom." : "Loading is taking too long. Try a shorter period.") : (sr ? "Meta podaci trenutno ne mogu da se učitaju. Pokušaj ponovo." : "Meta data can't be loaded right now. Please try again.")}</>);
  if (!data) return null;

  const T = shown;
  const ga4ok = data.ga4 === "ok";
  const byAd = data.level !== "campaign";
  const groups = (data.groups || []).filter((g) => g !== "Other");
  const showGroups = groups.length >= 2;
  const hasAny = (data.campaigns || []).length > 0;

  const card = (label, value, sub, color, delay) => <div className="pm-in pm-lift" style={{ background: C.sur, border: `1px solid ${C.brd}`, borderRadius: 12, padding: "14px", animationDelay: `${delay}ms` }}>
    <div style={{ color: C.mut, fontSize: 11, marginBottom: 4 }}>{label}</div>
    <div style={{ color: color || C.txt, fontSize: 18, fontWeight: 800 }}>{value}</div>
    {sub && <div style={{ color: C.mut, fontSize: 11, marginTop: 3 }}>{sub}</div>}
  </div>;

  const ga4Cell = (r) => (ga4ok && (r.ga4_revenue > 0 || r.ga4_sessions > 0) ? money(r.ga4_revenue) : "—");
  const ga4Roas = (r) => (ga4ok && (r.ga4_revenue > 0 || r.ga4_sessions > 0) ? roas(r.ga4_revenue, r.spend) : null);
  const roasColor = (x) => (x === null ? C.dim : x >= 1 ? C.grn : C.red);
  const td = { padding: "8px 6px", textAlign: "right", whiteSpace: "nowrap" };
  const th = { padding: "6px 6px", fontWeight: 600, textAlign: "right", whiteSpace: "nowrap" };

  // Poziva se kao funkcija (ne kao <Row/>), da React ne pravi red iznova pri svakom osvežavanju
  const row = ({ r, level, name, id, tag, k, canOpen, isOpen }) => {
    const gr = ga4Roas(r);
    return <tr onClick={canOpen ? () => toggle(k) : undefined} style={{ borderTop: `1px solid ${C.brd}`, cursor: canOpen ? "pointer" : "default", background: level === 1 ? "rgba(255,255,255,0.015)" : level === 2 ? "rgba(255,255,255,0.03)" : "transparent" }}>
      <td style={{ padding: "8px 6px", paddingLeft: 6 + level * 22, color: level === 0 ? C.acl : level === 1 ? C.txt : "rgba(255,255,255,0.75)", whiteSpace: "nowrap" }}>
        <span style={{ display: "inline-block", width: 14, color: C.mut }}>{canOpen ? (isOpen ? "▾" : "▸") : ""}</span>
        <span title={id ? `ID ${id}` : undefined} style={{ textDecoration: level === 0 ? "underline" : "none" }}>{name || (sr ? "(bez naziva)" : "(no name)")}</span>
        {tag && <span style={{ marginLeft: 8, fontSize: 10, border: "1px solid rgba(165,180,252,0.3)", color: C.acl, borderRadius: 5, padding: "1px 6px" }}>{tag}</span>}
      </td>
      <td style={{ ...td, color: C.txt }}>{money(r.spend)}</td>
      <td style={{ ...td, color: C.mut }}>{Math.round(r.impressions).toLocaleString(sr ? "sr-RS" : "en-GB")}</td>
      <td style={{ ...td, color: C.mut }}>{Math.round(r.link_clicks).toLocaleString(sr ? "sr-RS" : "en-GB")}</td>
      <td style={{ ...td, color: C.mut }}>{pct(r.link_clicks, r.impressions, sr)}</td>
      <td style={{ ...td, color: ga4Cell(r) === "—" ? C.dim : C.grn }}>{ga4Cell(r)}</td>
      <td style={{ ...td, fontWeight: 700, color: roasColor(gr) }}>{fmtRoas(gr)}</td>
      <td style={{ ...td, color: C.blu }}>{money(r.meta_revenue)}</td>
      <td style={{ ...td, color: "rgba(255,255,255,0.7)" }}>{fmtRoas(roas(r.meta_revenue, r.spend))}</td>
      <td style={{ ...td, color: C.mut }}>{ga4ok ? Math.round(r.ga4_purchases).toLocaleString(sr ? "sr-RS" : "en-GB") : "—"}</td>
    </tr>;
  };

  const m = data.match || {};
  return <div>
    {data.fx_missing && data.fx_missing.length > 0 && box("rgba(248,113,113,0.3)", "rgba(248,113,113,0.08)", <span style={{ color: C.red, fontSize: 12 }}>⚠️ {sr ? "Kurs za konverziju u EUR trenutno nije dostupan. Deo iznosa je u originalnoj valuti, pa zbirovi i ROAS mogu biti netačni." : "The EUR exchange rate is currently unavailable. Some amounts are in the original currency, so totals and ROAS may be inaccurate."}</span>)}
    {!ga4ok && box("rgba(245,158,11,0.25)", "rgba(245,158,11,0.08)", <span style={{ color: C.yel, fontSize: 12 }}>ℹ️ {data.ga4 === "error" ? (sr ? "GA4 trenutno ne odgovara – prikazan je samo prihod po Meta. Pokušaj ponovo za par minuta." : "GA4 is not responding right now – only Meta-reported revenue is shown. Try again in a few minutes.") : (sr ? "GA4 nije povezan – prikazan je samo prihod po Meta." : "GA4 is not connected – only Meta-reported revenue is shown.")}</span>)}

    {/* Ključne brojke */}
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 10, marginBottom: 16 }}>
      {card(sr ? "Potrošnja" : "Spend", money(T.spend), null, C.txt, 0)}
      {ga4ok && card(sr ? "Prihod po GA4" : "Revenue (GA4)", money(T.ga4_revenue), <>ROAS {sr ? "po GA4" : "(GA4)"} <b style={{ color: C.grn }}>{fmtRoas(roas(T.ga4_revenue, T.spend))}</b></>, C.grn, 40)}
      {card(sr ? "Prihod po Meta" : "Revenue (Meta)", money(T.meta_revenue), <>ROAS {sr ? "po Meta" : "(Meta)"} <b style={{ color: C.blu }}>{fmtRoas(roas(T.meta_revenue, T.spend))}</b></>, C.blu, 80)}
      {card(sr ? "Kupovine" : "Purchases", ga4ok ? <>{Math.round(T.ga4_purchases).toLocaleString(sr ? "sr-RS" : "en-GB")} <span style={{ fontSize: 11, color: C.mut, fontWeight: 600 }}>GA4</span></> : Math.round(T.meta_purchases).toLocaleString(sr ? "sr-RS" : "en-GB"),
        ga4ok ? `${Math.round(T.meta_purchases).toLocaleString(sr ? "sr-RS" : "en-GB")} ${sr ? "po Meta" : "per Meta"}${T.ga4_purchases > 0 ? ` · CPA ${money2(T.spend / T.ga4_purchases)}` : ""}` : (sr ? "po Meta" : "per Meta"), C.txt, 120)}
      {card(sr ? "Klikovi na link" : "Link clicks", Math.round(T.link_clicks).toLocaleString(sr ? "sr-RS" : "en-GB"), `CTR ${pct(T.link_clicks, T.impressions, sr)}${T.link_clicks > 0 ? ` · CPC ${money2(T.spend / T.link_clicks)}` : ""}`, C.txt, 160)}
    </div>

    {!query && <Chart daily={daily} sr={sr} />}

    {!hasAny && <div style={{ color: C.mut, fontSize: 13, textAlign: "center", padding: "20px 0" }}>{sr ? "Nema Meta kampanja sa potrošnjom u ovom periodu." : "No Meta campaigns with spend in this period."}</div>}

    {hasAny && <div style={{ display: "flex", gap: 10, marginBottom: 10, flexWrap: "wrap" }}>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={byAd ? (sr ? "🔍 Pretraži kampanju, ad set ili oglas..." : "🔍 Search campaign, ad set or ad...") : (sr ? "🔍 Pretraži kampanju..." : "🔍 Search campaign...")} style={{ flex: 1, minWidth: 200, padding: "9px 12px", borderRadius: 10, border: `1px solid ${C.brd}`, background: "rgba(255,255,255,0.03)", color: C.txt, fontSize: 13, boxSizing: "border-box" }} />
      <div ref={pickRef} style={{ position: "relative" }}>
        <button onClick={() => setPickOpen((v) => !v)} aria-expanded={pickOpen} aria-haspopup="listbox" style={{ padding: "9px 12px", borderRadius: 10, border: `1px solid ${sel.length ? "rgba(99,102,241,0.6)" : C.brd}`, background: sel.length ? "rgba(99,102,241,0.15)" : "#12131c", color: C.txt, fontSize: 13, minWidth: 220, display: "flex", justifyContent: "space-between", gap: 10, cursor: "pointer" }}>
          <span>{sel.length ? (sr ? `Izabrano: ${sel.length} od ${data.campaigns.length}` : `Selected: ${sel.length} of ${data.campaigns.length}`) : (sr ? `Sve kampanje (${data.campaigns.length})` : `All campaigns (${data.campaigns.length})`)}</span><span style={{ color: C.mut }}>▾</span>
        </button>
        {pickOpen && <div role="listbox" aria-multiselectable="true" style={{ position: "absolute", right: 0, top: "calc(100% + 6px)", zIndex: 30, width: mob ? "min(92vw, 360px)" : 420, background: "#12131c", border: `1px solid ${C.brd}`, borderRadius: 12, boxShadow: "0 12px 32px rgba(0,0,0,0.5)", padding: 10 }}>
          <input autoFocus value={pickQ} onChange={(e) => setPickQ(e.target.value)} placeholder={sr ? "Traži kampanju..." : "Find campaign..."} style={{ width: "100%", boxSizing: "border-box", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.brd}`, background: "rgba(255,255,255,0.04)", color: C.txt, fontSize: 13, marginBottom: 8 }} />
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
            {(() => {
              const pq = pickQ.trim().toLowerCase();
              const vis = data.campaigns.filter((c) => !pq || String(c.campaign_name || "").toLowerCase().includes(pq));
              const chip = (label, on) => <button key={label} onClick={on} style={{ padding: "4px 10px", borderRadius: 7, border: `1px solid ${C.brd}`, background: "transparent", color: C.acl, fontSize: 12, cursor: "pointer" }}>{label}</button>;
              return [
                pq ? chip(sr ? `Izaberi prikazane (${vis.length})` : `Select shown (${vis.length})`, () => setSel((p) => [...new Set([...p, ...vis.map(ckey)])])) : null,
                chip(sr ? "Sve kampanje" : "All campaigns", () => setSel([])),
                ...(showGroups ? groups.map((g) => chip(sr ? `Samo ${g}` : `Only ${g}`, () => setSel(data.campaigns.filter((c) => c.group === g).map(ckey)))) : [])
              ];
            })()}
          </div>
          <div style={{ maxHeight: 300, overflowY: "auto" }}>
            {data.campaigns.filter((c) => { const pq = pickQ.trim().toLowerCase(); return !pq || String(c.campaign_name || "").toLowerCase().includes(pq); }).map((c) => {
              const k = ckey(c), on = selSet.has(k);
              return <label key={k} role="option" aria-selected={on} style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 6px", borderRadius: 7, cursor: "pointer", background: on ? "rgba(99,102,241,0.12)" : "transparent", fontSize: 12.5 }}>
                <input type="checkbox" checked={on} onChange={() => setSel((p) => (on ? p.filter((x) => x !== k) : [...p, k]))} style={{ accentColor: "#6366F1", width: 15, height: 15, flexShrink: 0 }} />
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: C.txt }} title={c.campaign_name}>{c.campaign_name}</span>
                <span style={{ color: C.mut, whiteSpace: "nowrap" }}>{money(c.spend)}</span>
              </label>;
            })}
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 8, paddingTop: 8, borderTop: `1px solid ${C.brd}` }}>
            <span style={{ color: C.mut, fontSize: 12 }}>{sel.length ? (sr ? `${sel.length} izabrano` : `${sel.length} selected`) : (sr ? "Ništa nije izabrano = sve kampanje" : "None selected = all campaigns")}</span>
            <button onClick={() => setPickOpen(false)} style={{ padding: "6px 14px", borderRadius: 8, border: "none", background: "linear-gradient(135deg,#6366F1,#4f46e5)", color: "#fff", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>{sr ? "Gotovo" : "Done"}</button>
          </div>
        </div>}
      </div>
    </div>}

    {hasAny && <div className="pm-in" style={{ overflowX: "auto", marginBottom: 12, animationDelay: "160ms" }}>
      <table style={{ width: "100%", fontSize: 12, borderCollapse: "collapse" }}>
        <thead>
          <tr style={{ color: C.mut }}>
            <th style={{ ...th, textAlign: "left" }}>{sr ? "Kampanja" : "Campaign"}{byAd ? (sr ? " → ad set → oglas" : " → ad set → ad") : ""}</th>
            <th style={th}>{sr ? "Potrošnja" : "Spend"}</th>
            <th style={th}>{sr ? "Prikazi" : "Impressions"}</th>
            <th style={th}>{sr ? "Klikovi na link" : "Link clicks"}</th>
            <th style={th}>CTR</th>
            <th style={th}>{sr ? "Prihod GA4" : "Revenue GA4"}</th>
            <th style={th}>ROAS GA4</th>
            <th style={th}>{sr ? "Prihod Meta" : "Revenue Meta"}</th>
            <th style={th}>ROAS Meta</th>
            <th style={th}>{sr ? "Kupovine GA4" : "Purchases GA4"}</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={10} style={{ padding: "16px 6px", color: C.mut, textAlign: "center" }}>{sr ? "Ništa ne odgovara pretrazi." : "Nothing matches your search."}</td></tr>}
          {rows.map((c) => {
            const ck = `c:${c.account_id}:${c.campaign_id}`;
            const cOpen = !!query || !!open[ck];
            const canOpen = byAd && (c.adsets || []).length > 0;
            return <Fragment key={ck}>
              {row({ r: c, level: 0, name: c.campaign_name, id: c.campaign_id, tag: showGroups ? c.group : null, k: ck, canOpen, isOpen: cOpen })}
              {canOpen && cOpen && c.ga4_unassigned_revenue > 0 && <tr><td colSpan={10} style={{ padding: "4px 6px 6px 34px", color: C.mut, fontSize: 11 }}>
                {sr ? `Od toga ${money(c.ga4_unassigned_revenue)} GA4 prihoda je spojeno samo sa kampanjom (po nazivu ili ID-ju kampanje), bez podatka o oglasu.` : `${money(c.ga4_unassigned_revenue)} of this GA4 revenue is matched to the campaign only (by campaign name or ID), without ad information.`}
              </td></tr>}
              {canOpen && cOpen && c.adsets.map((s) => {
                const sk = `${ck}:s:${s.adset_id}`;
                const sOpen = !!query || !!open[sk];
                return <Fragment key={sk}>
                  {row({ r: s, level: 1, name: s.adset_name, k: sk, canOpen: (s.ads || []).length > 0, isOpen: sOpen })}
                  {sOpen && (s.ads || []).map((a) => <Fragment key={`${sk}:a:${a.ad_id}`}>{row({ r: a, level: 2, name: a.ad_name, id: a.ad_id, k: a.ad_id, canOpen: false })}</Fragment>)}
                </Fragment>;
              })}
            </Fragment>;
          })}
        </tbody>
      </table>
    </div>}
    {hasAny && byAd && <div style={{ color: C.mut, fontSize: 11, marginBottom: 14 }}>{sr ? "Klikni kampanju da vidiš ad setove, pa ad set da vidiš oglase." : "Click a campaign to see its ad sets, then an ad set to see its ads."}</div>}

    {/* Spajanje sa GA4 i organski saobraćaj */}
    {ga4ok && m.ga4_meta_revenue > 0 && <div style={{ background: C.sur, border: `1px solid ${C.brd}`, borderRadius: 12, padding: "12px 16px", fontSize: 12, color: "rgba(255,255,255,0.7)", marginBottom: 10 }}>
      🔗 <b style={{ color: C.txt }}>{sr ? `Spojeno sa GA4: ${String(m.matched_share).replace(".", ",")}% prihoda` : `Matched with GA4: ${m.matched_share}% of revenue`}</b>
      {" — "}{(() => {
        const by = m.by || {};
        const parts = [];
        if (by.ad_id > 0) parts.push(sr ? "po ID-ju oglasa" : "by ad ID");
        if (by.campaign_id > 0) parts.push(sr ? "po ID-ju kampanje" : "by campaign ID");
        if (by.campaign_name > 0) parts.push(sr ? "po nazivu kampanje" : "by campaign name");
        return parts.length ? parts.join(", ") : (sr ? "nije pronađeno poklapanje" : "no matches found");
      })()}.
      {data.unmatched && data.unmatched.ga4_revenue > 0 && <> {sr ? "Nespojeno:" : "Unmatched:"} {money(data.unmatched.ga4_revenue)} · <button onClick={() => setShowUnmatched((v) => !v)} style={{ background: "none", border: "none", color: C.acl, cursor: "pointer", padding: 0, fontSize: 12, textDecoration: "underline" }}>{showUnmatched ? (sr ? "sakrij" : "hide") : (sr ? "detalji" : "details")}</button></>}
      {showUnmatched && data.unmatched && <div style={{ marginTop: 8 }}>
        <div style={{ color: C.mut, marginBottom: 6 }}>{sr ? "Vrednosti utm_campaign iz Meta saobraćaja koje nisu mogle da se povežu sa Meta kampanjom:" : "utm_campaign values from Meta traffic that couldn't be linked to a Meta campaign:"}</div>
        {(data.unmatched.top || []).filter((x) => x.revenue > 0).map((x, i) => <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "3px 0", borderTop: i ? `1px solid ${C.brd}` : "none" }}>
          <span style={{ wordBreak: "break-all" }}>{x.value}</span><span style={{ color: C.grn, whiteSpace: "nowrap" }}>{money(x.revenue)}</span>
        </div>)}
        {(data.unmatched.top || []).some((x) => /\{\{.+\}\}/.test(x.value)) && <div style={{ color: C.yel, marginTop: 6 }}>{sr ? "Vrednost sa {{…}} znači da Meta nije zamenila parametar u UTM-u tog oglasa – proveri podešavanje URL parametara." : "A value with {{…}} means Meta didn't replace the parameter in that ad's UTM – check its URL parameters."}</div>}
      </div>}
    </div>}
    {ga4ok && data.organic && data.organic.ga4_sessions > 0 && <div style={{ background: C.sur, border: `1px solid ${C.brd}`, borderRadius: 12, padding: "12px 16px", fontSize: 12, color: "rgba(255,255,255,0.6)" }}>
      ℹ️ {sr ? "Organski Facebook/Instagram (linkovi iz postova, ne iz oglasa):" : "Organic Facebook/Instagram (links from posts, not ads):"} <b style={{ color: C.txt }}>{money(data.organic.ga4_revenue)}</b> · {Math.round(data.organic.ga4_sessions).toLocaleString(sr ? "sr-RS" : "en-GB")} {sr ? "sesija — nije uračunato u oglase." : "sessions — not counted as ads."}
    </div>}
  </div>;
}
