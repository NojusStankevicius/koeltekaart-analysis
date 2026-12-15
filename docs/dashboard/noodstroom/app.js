/* Emergency power points page. Where should Amsterdam put its noodstroompunten, if they go in
   buurthuizen? There are none today, so the network starts empty and a site is worth the residents
   within walking distance that no point in the plan reaches yet (decision 33).
   D is dashboard.json, DA is ac_grant.json (for the buurthuis list and the OSM community centres). */
const T = D.totals, G = D.grid, N = G.x.length, BU = D.buurten, VEN = D.venues;

function packed(R){
  const b = s => Uint8Array.from(atob(s), ch => ch.charCodeAt(0));
  const cb = b(R.cell);
  return {cell: new Uint16Array(cb.buffer, 0, cb.length / 2), d10: b(R.d10)};
}
function unpack(R, k, P){
  const a = R.off[k], z = R.off[k+1], d = new Uint16Array(z - a);
  for(let j = 0; j < d.length; j++) d[j] = P.d10[a + j] * 10;
  return {cells: P.cell.subarray(a, z), d};
}
const PO = packed(D.orgs), PR = packed(D.reach);

/* Frailty-weighted residents: each square scaled by its buurt's frail-health rate against the city. */
const FW = new Float64Array(N);
let TOT = 0, TOT_ELD = 0;
for(let i = 0; i < N; i++){ const f = BU[G.bu[i]] && BU[G.bu[i]].frail; FW[i] = G.pop[i] * (f == null ? 1 : f / T.city_frail);
  TOT += G.pop[i]; TOT_ELD += G.eld[i]; }
/* The national working assumption: one noodsteunpunt per 10,000 residents. */
const TARGET = Math.round(TOT / 10000);

/* ---- language: English or Dutch, from ?lang=, else the last choice in this browser ------------ */
const LANG_KEY = "noodstroom-lang";
let LANG = (() => { const q = new URLSearchParams(location.search).get("lang");
  if(q === "nl" || q === "en") return q;
  try { return localStorage.getItem(LANG_KEY) === "nl" ? "nl" : "en"; } catch(e) { return "en"; } })();
const t = (en, nl) => LANG === "nl" ? nl : en;
const LOC = () => t("en-GB", "nl-NL");

/* ---- the candidates: the koeltekaart's buurthuizen, then OSM community centres --------------- */
const SITES = [], seenSite = new Set();
D.orgs.site.forEach((site, k) => { const o = DA.orgs[k];
  if(o.type !== "community_center" || seenSite.has(site)) return; seenSite.add(site);
  SITES.push({id: "n" + k, name: o.name, pool: "network", x: VEN[site].x, y: VEN[site].y, ...unpack(D.orgs, k, PO)}); });
DA.osm_cc.forEach(k => { const c = D.candidates[k];
  SITES.push({id: "c" + k, name: c.name, pool: "osm", x: c.x, y: c.y, ...unpack(D.reach, k, PR)}); });
const SITE = new Map(SITES.map(s => [s.id, s]));
const subOf = s => s.pool === "network" ? "Buurthuis" : t("Community centre", "Buurtcentrum");

const fmt = n => Math.round(n).toLocaleString(LOC());
const dec1 = v => v.toLocaleString(LOC(), {minimumFractionDigits: 1, maximumFractionDigits: 1});
const pct = v => dec1(v * 100) + "%";
const esc = s => String(s).replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const km = m => m >= 1000 ? (m/1000).toLocaleString(LOC()) + " km" : m + " m";
/* The walk-averaged value: area under value-against-distance, divided by the span (trapezoidal,
   because the distances are uneven), as in the coverage dashboard. */
const ROBUST_T = [300, 500, 750, 1000, 1500];
const trapz = v => { let a = 0;
  for(let i = 0; i < ROBUST_T.length - 1; i++) a += (v[i] + v[i+1]) / 2 * (ROBUST_T[i+1] - ROBUST_T[i]);
  return a / (ROBUST_T[ROBUST_T.length-1] - ROBUST_T[0]); };

/* ---- state, remembered in this browser ----------------------------------------------------- */
const STORE = "noodstroom-v1";
const METRICS = ["people", "eld", "frail"];
const state = {thr: 1000, metric: "people", sort: "at", plan: [], autoN: TARGET,
  tab: "cands", sel: null, hover: null, excl: new Set(), osm: true};
try { const s = JSON.parse(localStorage.getItem(STORE) || "null");
  if(s){ Object.assign(state, {excl: new Set(s.excl || []), osm: s.osm !== false,
    plan: (s.plan || []).filter(id => SITE.has(id)), autoN: s.autoN || TARGET,
    sort: s.sort === "avg" ? "avg" : "at", metric: METRICS.includes(s.metric) ? s.metric : "people",
    thr: s.thr >= 200 && s.thr <= 1500 ? s.thr : 1000}); } } catch(e) {}
function save(){ try { localStorage.setItem(STORE, JSON.stringify({excl: [...state.excl], osm: state.osm,
  plan: state.plan, autoN: state.autoN, sort: state.sort, metric: state.metric, thr: state.thr})); } catch(e) {} }

const inPool = s => s.pool !== "osm" || state.osm;
const isCandidate = s => inPool(s) && !state.excl.has(s.id);
const inPlan = id => state.plan.includes(id);
const prunePlan = () => { state.plan = state.plan.filter(id => isCandidate(SITE.get(id))); };
const nCands = () => SITES.filter(isCandidate).length;

/* ---- the model ----------------------------------------------------------------------------- */
const memo = new Map();
const statusKey = () => JSON.stringify([[...state.excl].sort(), state.osm]);
const ZERO = new Uint8Array(N);
function coverAt(t, plan = state.plan){
  if(!plan.length) return ZERO;
  const k = "cover|" + t + "|" + plan.join(",");
  if(memo.has(k)) return memo.get(k);
  const c = new Uint8Array(N);
  for(const id of plan){ const s = SITE.get(id); for(let j = 0; j < s.cells.length; j++) if(s.d[j] <= t) c[s.cells[j]] = 1; }
  memo.set(k, c); return c;
}
function gainOf(s, t, got){
  let people = 0, eld = 0, frail = 0;
  for(let j = 0; j < s.cells.length; j++){
    if(s.d[j] > t) continue;
    const i = s.cells[j]; if(got[i]) continue;
    people += G.pop[i]; eld += G.eld[i]; frail += FW[i];
  }
  return {people, eld, frail};
}
const val = (g, m = state.metric) => m === "people" ? g.people : m === "eld" ? g.eld : g.frail;

/* Every candidate outside the plan, valued against the plan as it stands. */
function rows(plan = state.plan){
  const k = "rows|" + state.thr + "|" + state.metric + "|" + state.sort + "|" + statusKey() + "|" + plan.join(",");
  if(memo.has(k)) return memo.get(k);
  const cover = coverAt(state.thr, plan);
  const r = SITES.filter(s => isCandidate(s) && !plan.includes(s.id)).map(s => {
    const at = gainOf(s, state.thr, cover);
    const per = state.sort === "avg" ? ROBUST_T.map(t => val(gainOf(s, t, coverAt(t, plan)))) : null;
    return {s, at, per, avg: per ? trapz(per) : 0, alone: gainOf(s, state.thr, ZERO)};
  });
  r.forEach(x => x.v = state.sort === "avg" ? x.avg : val(x.at));
  r.sort((a, b) => b.v - a.v || b.at.people - a.at.people);
  memo.set(k, r); return r;
}
/* The plan in the order it was built: what each site added when it was added. */
function planStats(){
  const k = "plan|" + state.thr + "|" + state.plan.join(",");
  if(memo.has(k)) return memo.get(k);
  const got = new Uint8Array(N), steps = [];
  for(const id of state.plan){ const s = SITE.get(id); steps.push({s, gain: gainOf(s, state.thr, got)});
    for(let j = 0; j < s.cells.length; j++) if(s.d[j] <= state.thr) got[s.cells[j]] = 1; }
  let after = 0, eld = 0;
  for(let i = 0; i < N; i++) if(got[i]){ after += G.pop[i]; eld += G.eld[i]; }
  const v = {steps, after, eld, got};
  memo.set(k, v); return v;
}
/* Fill the plan greedily, by the active ranking, up to n sites. Keeps what is already planned. */
function autoPick(n){
  const plan = [...state.plan];
  while(plan.length < n){ const r = rows(plan); if(!r.length || r[0].v <= 0) break; plan.push(r[0].s.id); }
  state.plan = plan;
  for(const k of [...memo.keys()]) if(k.startsWith("rows|") || k.startsWith("cover|")) memo.delete(k);
}
/* Residents for whom this planned point is the nearest one in the plan: the load it would carry. */
function loads(){
  const k = "load|" + state.thr + "|" + state.plan.join(",");
  if(memo.has(k)) return memo.get(k);
  const best = new Uint16Array(N).fill(65535), who = new Int16Array(N).fill(-1);
  state.plan.forEach((id, p) => { const s = SITE.get(id);
    for(let j = 0; j < s.cells.length; j++){ const i = s.cells[j];
      if(s.d[j] <= state.thr && s.d[j] < best[i]){ best[i] = s.d[j]; who[i] = p; } } });
  const load = new Float64Array(state.plan.length);
  for(let i = 0; i < N; i++) if(who[i] >= 0) load[who[i]] += G.pop[i];
  memo.set(k, load); return load;
}
function overlapWithPlan(s){
  let best = null;
  for(const id of state.plan){ const f = SITE.get(id), set = new Set();
    for(let j = 0; j < f.cells.length; j++) if(f.d[j] <= state.thr) set.add(f.cells[j]);
    let p = 0; for(let j = 0; j < s.cells.length; j++){ const i = s.cells[j]; if(s.d[j] <= state.thr && set.has(i)) p += G.pop[i]; }
    if(p > 0 && (!best || p > best.p)) best = {name: f.name, p}; }
  return best;
}
/* One line on why a site is where it is. */
function reason(s, r){
  if(state.excl.has(s.id)) return t("Excluded", "Uitgesloten");
  if(!r) return "";
  if(r.alone.people === 0) return t(`No Amsterdam residents within ${km(state.thr)}`, `Geen Amsterdamse inwoners binnen ${km(state.thr)}`);
  if(r.at.people === 0) return t("Already reached by the plan", "Al bereikt door het plan");
  const ov = overlapWithPlan(s);
  if(ov && r.at.people < 0.8 * r.alone.people) return t(`Overlaps ${ov.name}`, `Overlapt met ${ov.name}`);
  return "";
}

/* ---- palette ------------------------------------------------------------------------------- */
const TOKENS = ["--ground","--panel","--sunk","--ink","--ink-2","--ink-3","--line","--line-2","--blue","--orange","--mute","--grid-base","--plan"];
let P = {};
const hex = c => { c = c.replace("#",""); if(c.length === 3) c = c.split("").map(x => x+x).join("");
  return [parseInt(c.slice(0,2),16), parseInt(c.slice(2,4),16), parseInt(c.slice(4,6),16)]; };
const mix = (a,b,t) => "#" + hex(a).map((v,i) => Math.round(v + (hex(b)[i]-v)*t).toString(16).padStart(2,"0")).join("");
function palette(){ const cs = getComputedStyle(document.documentElement); P = {}; for(const t of TOKENS) P[t] = cs.getPropertyValue(t).trim(); }

/* ---- map ----------------------------------------------------------------------------------- */
const cv = document.getElementById("cv"), ov = document.getElementById("ov"), ctx = cv.getContext("2d"), tip = document.getElementById("tip");
const PAD = 250, ZMAX = 8;
let W = 900, H = 600, sc = 1, ox = 0, oy = 0, base = {sc:1, ox:0, oy:0};
const view = {z:1, cx:null, cy:null};
const FIT = matchMedia("(min-width:1101px) and (min-height:640px)");
function fit(){
  const box = document.getElementById("mapbox").getBoundingClientRect();
  W = Math.max(320, Math.round(box.width));
  const [x0,y0,x1,y1] = D.bbox, w = (x1-x0) + PAD*2, h = (y1-y0) + PAD*2;
  if(FIT.matches){ H = Math.max(240, Math.round(box.height)); const s0 = Math.min(W/w, H/h);
    base = {sc:s0, ox:x0 - PAD - (W/s0 - w)/2, oy:y1 + PAD + (H/s0 - h)/2}; }
  else { H = Math.round(W * h / w); base = {sc:W/w, ox:x0 - PAD, oy:y1 + PAD}; }
  applyView();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = W*dpr; cv.height = H*dpr; cv.style.height = H + "px";
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ov.setAttribute("viewBox", `0 0 ${W} ${H}`); ov.style.height = H + "px";
}
function applyView(){
  view.z = Math.min(ZMAX, Math.max(1, view.z)); sc = base.sc * view.z;
  const fx0 = base.ox, fx1 = base.ox + W/base.sc, fy1 = base.oy, fy0 = base.oy - H/base.sc, hw = W/2/sc, hh = H/2/sc;
  const cx = view.cx ?? (fx0+fx1)/2, cy = view.cy ?? (fy0+fy1)/2;
  view.cx = Math.min(fx1 - hw, Math.max(fx0 + hw, cx)); view.cy = Math.min(fy1 - hh, Math.max(fy0 + hh, cy));
  if(view.z === 1){ view.cx = (fx0+fx1)/2; view.cy = (fy0+fy1)/2; }
  ox = view.cx - hw; oy = view.cy + hh;
  ov.style.overflow = view.z > 1 ? "hidden" : "visible";
  document.getElementById("zin").disabled = view.z >= ZMAX;
  document.getElementById("zout").disabled = document.getElementById("zfit").disabled = view.z <= 1;
}
const px = x => (x - ox) * sc, py = y => (oy - y) * sc;

function drawGrid(){
  ctx.clearRect(0,0,W,H);
  const s = Math.max(1.15, 100*sc), cover = coverAt(state.thr);
  const ground = mix(P["--grid-base"], P["--ground"], .35);
  const focus = state.hover || state.sel, f = focus ? SITE.get(focus) : null;
  const sq = i => ctx.fillRect(px(G.x[i]) - s/2, py(G.y[i]) - s/2, s, s);
  ctx.fillStyle = ground;
  for(let i = 0; i < N; i++) if(G.pop[i]) sq(i);
  ctx.fillStyle = P["--plan"]; ctx.globalAlpha = f ? .35 : .8;
  for(let i = 0; i < N; i++) if(G.pop[i] && cover[i]) sq(i);
  ctx.globalAlpha = 1;
  if(f){
    const on = inPlan(f.id);
    ctx.fillStyle = on ? P["--plan"] : P["--orange"];
    for(let j = 0; j < f.cells.length; j++){ const i = f.cells[j]; if(f.d[j] <= state.thr && G.pop[i] && (on || !cover[i])) sq(i); }
  }
}
const svgPath = rings => rings.map(r => "M" + r.map(p => px(p[0]).toFixed(1)+" "+py(p[1]).toFixed(1)).join("L") + "Z").join(" ");
function drawOverlay(){
  const parts = [`<path d="${svgPath(D.city)}" fill="none" stroke="${P["--line"]}" stroke-width="1"/>`];
  const R = rows(), byId = new Map(R.map(r => [r.s.id, r]));
  for(const r of R){
    const s = r.s, hot = state.hover === s.id || state.sel === s.id, zero = r.v <= 0;
    const x = px(s.x).toFixed(1), y = py(s.y).toFixed(1);
    parts.push(`<circle class="site" data-s="${s.id}" cx="${x}" cy="${y}" r="${hot ? 6 : s.pool === "osm" ? 3 : 4.2}" fill="${P["--panel"]}"
      stroke="${zero ? P["--mute"] : P["--orange"]}" stroke-width="${hot ? 2.4 : s.pool === "osm" ? 1.2 : 1.8}"/>`);
  }
  state.plan.forEach((id, i) => { const s = SITE.get(id), hot = state.hover === id || state.sel === id;
    const x = px(s.x).toFixed(1), y = py(s.y).toFixed(1), big = state.plan.length < 40 || hot;
    parts.push(`<circle class="site" data-s="${id}" cx="${x}" cy="${y}" r="${hot ? 9 : big ? 7.5 : 4}" fill="${P["--plan"]}"
      stroke="${hot ? P["--ink"] : P["--panel"]}" stroke-width="${hot ? 2 : 1.2}"/>` + (big ? `<text x="${x}" y="${(+y + 3).toFixed(1)}" text-anchor="middle" fill="#fff">${i + 1}</text>` : "")); });
  ov.innerHTML = parts.join("");
  ov.querySelectorAll("[data-s]").forEach(el => { const id = el.dataset.s;
    el.onclick = () => select(id);
    el.onmouseenter = () => { state.hover = id; drawGrid(); };
    el.onmousemove = e => { const s = SITE.get(id), r = byId.get(id), st = planStats().steps.find(x => x.s.id === id);
      showTip(`<div class="t">${esc(s.name)}</div>` + (st ? trow(t("In plan, adds", "In plan, voegt toe"), fmt(val(st.gain)))
        : r ? trow(state.sort === "avg" ? t("Adds, walk average", "Voegt toe, loopgemiddelde") : t(`Adds within ${km(state.thr)}`, `Voegt toe binnen ${km(state.thr)}`), fmt(r.v)) : ""), e); };
    el.onmouseleave = () => { state.hover = null; tip.style.opacity = 0; drawGrid(); }; });
}
const trow = (k, v) => `<div class="r"><span>${k}</span><b>${v}</b></div>`;
function showTip(html, e){
  const b = cv.getBoundingClientRect(), cx = e.clientX - b.left, cy = e.clientY - b.top;
  tip.innerHTML = html; tip.style.opacity = 1;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = Math.min(W-w-6, Math.max(6, cx+14)) + "px";
  tip.style.top = (cy-h-10 < 6 ? cy+16 : cy-h-10) + "px";
}
function legend(){
  const sw = (st, l, c = "") => `<span class="lg"><span class="sw${c}" style="${st}"></span>${l}</span>`;
  document.getElementById("legend").innerHTML = `<div class="keys">
    ${sw(`background:${mix(P["--plan"], P["--panel"], .2)}`, t("Reached by the plan", "Bereikt door het plan"))}
    ${sw(`background:${mix(P["--grid-base"], P["--ground"], .35)}`, t("Not reached", "Niet bereikt"))}
    ${sw(`background:${P["--plan"]}`, t("Point in plan", "Punt in plan"), " dot")}
    ${sw(`border-color:${P["--orange"]}`, t("Candidate", "Kandidaat"), " ring")}</div>`;
}

/* ---- summary ------------------------------------------------------------------------------- */
function kpis(){
  const p = planStats(), n = state.plan.length, L = loads();
  const tile = (l, v, s) => `<div class="kpi"><div class="kl">${l}</div><div class="kv">${v}</div>${s ? `<div class="ks">${s}</div>` : ""}</div>`;
  const maxLoad = n ? Math.max(...L) : 0;
  document.getElementById("kpis").innerHTML = [
    tile(t(`Point within ${km(state.thr)}`, `Punt binnen ${km(state.thr)}`), pct(p.after / TOT), t(`${fmt(p.after)} of ${fmt(TOT)} residents`, `${fmt(p.after)} van ${fmt(TOT)} inwoners`)),
    tile(t("Aged 65+ reached", "65-plussers bereikt"), pct(p.eld / TOT_ELD), t(`${fmt(TOT_ELD - p.eld)} not reached`, `${fmt(TOT_ELD - p.eld)} niet bereikt`)),
    tile(t("Residents per point", "Inwoners per punt"), n ? fmt(p.after / n) : "—", n ? t(`busiest ${fmt(maxLoad)}`, `drukste ${fmt(maxLoad)}`) : ""),
    `<button type="button" class="kpi" id="kpiplan"><div class="kl">Plan</div><div class="kv">${n} / ${TARGET}</div><div class="ks">${t("1 per 10,000 residents", "1 per 10.000 inwoners")}</div></button>`
  ].join("");
  document.getElementById("kpiplan").onclick = () => { state.tab = "plan"; state.sel = null; render(); };
}

/* ---- side panel ---------------------------------------------------------------------------- */
const ICON = {
  plus:`<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.5v9M1.5 6h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
  check:`<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6.3l2.6 2.6L10 3.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  moon:`<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 9.6A5.6 5.6 0 0 1 6.4 2.5a5.6 5.6 0 1 0 7.1 7.1z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`,
  sun:`<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 1v1.6M8 13.4V15M1 8h1.6M13.4 8H15M3 3l1.1 1.1M11.9 11.9L13 13M3 13l1.1-1.1M11.9 4.1L13 3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`
};
const addBtn = id => { const on = inPlan(id);
  return `<button type="button" class="addbtn${on ? " on" : ""}" data-add="${id}" aria-pressed="${on}" title="${on ? t("Remove from plan", "Uit plan halen") : t("Add to plan", "Aan plan toevoegen")}">${on ? ICON.check : ICON.plus}</button>`; };
const TABS = [["cands", () => t("Candidates", "Kandidaten")], ["plan", () => "Plan"], ["status", () => t("Sites", "Locaties")]];
function inspector(){
  const el = document.getElementById("inspector");
  el.style.setProperty("--accent", P["--plan"]);
  el.innerHTML = `<div class="tabs" role="tablist">${TABS.map(([k, l]) => `<button type="button" role="tab" data-tab="${k}" aria-selected="${state.tab === k}">${l()}${
      k === "plan" && state.plan.length ? `<span class="badge">${state.plan.length}</span>` : ""}</button>`).join("")}</div>`
    + (state.sel ? detailHTML() : state.tab === "cands" ? candHTML() : state.tab === "plan" ? planHTML() : statusHTML());
  bindPanel(el);
}
const avgLabel = () => t(`Walk average, 300 m–${km(1500)}`, `Loopgemiddelde, 300 m–${km(1500)}`);
const sortLabel = () => state.sort === "avg" ? avgLabel() : t(`Within ${km(state.thr)}`, `Binnen ${km(state.thr)}`);
const metricLabel = m => ({people: t("Residents", "Inwoners"), eld: t("Aged 65+", "65-plussers"), frail: t("Frailty-weighted", "Kwetsbaarheidsgewogen")})[m];
function candHTML(){
  const R = rows(), top = Math.max(1, ...R.map(r => r.v));
  return `<div class="listhead"><span>${R.length} ${t("candidates", "kandidaten")}</span>
      <label class="sortby"><select id="metric" aria-label="${t("Count", "Tel")}">${METRICS.map(m => `<option value="${m}"${state.metric === m ? " selected" : ""}>${metricLabel(m)}</option>`).join("")}</select>
        <select id="sort" aria-label="${t("Rank by", "Rangschik op")}">
        <option value="at"${state.sort === "at" ? " selected" : ""}>${t("Within", "Binnen")} ${km(state.thr)}</option>
        <option value="avg"${state.sort === "avg" ? " selected" : ""}>${avgLabel()}</option></select></label></div>
    <div class="scroll">${R.length ? R.map(r => { const why = reason(r.s, r);
      return `<div class="row${r.v > 0 ? "" : " nogain"}" data-s="${r.s.id}" tabindex="0" role="button">${addBtn(r.s.id)}
        <div><div class="rn">${esc(r.s.name)}</div><div class="rm">${esc(why || subOf(r.s))}</div></div>
        <div><div class="rv">${r.v > 0 ? fmt(r.v) : "—"}</div><div class="rb"><i style="width:${(Math.max(0, r.v) / top * 100).toFixed(1)}%"></i></div></div></div>`; }).join("")
      : `<p class="empty">${t("No candidates left.", "Geen kandidaten meer.")}</p>`}</div>`;
}
function planHTML(){
  const p = planStats(), L = loads(), kv = (k, v, c = "") => `<tr${c ? ` class="${c}"` : ""}><td>${k}</td><td>${v}</td></tr>`;
  return `<div class="plansum"><table class="kvt"><tbody>
      ${kv(t(`Point within ${km(state.thr)}`, `Punt binnen ${km(state.thr)}`), `${pct(p.after / TOT)}`, "strong")}
      ${kv(t("Residents reached", "Inwoners bereikt"), fmt(p.after))}${kv(t("Aged 65+", "65-plussers"), fmt(p.eld))}
      ${kv(t("Not reached", "Niet bereikt"), fmt(TOT - p.after))}</tbody></table>
      <div class="autopick"><span>${t("Auto-pick up to", "Automatisch tot")}</span>
        <button type="button" class="textbtn" id="nminus" aria-label="${t("Fewer", "Minder")}">−</button><b>${state.autoN}</b>
        <button type="button" class="textbtn" id="nplus" aria-label="${t("More", "Meer")}">+</button>
        <span class="muted">${metricLabel(state.metric).toLowerCase()}, ${sortLabel().toLowerCase()}</span><button type="button" class="btn" id="auto">${t("Pick", "Kies")}</button></div></div>
    <div class="planhead"><span>${t(`In order added · adds · nearest for`, `Op volgorde · erbij · dichtstbij voor`)}</span><span>
      ${state.plan.length ? `<button type="button" class="textbtn" id="copy">${t("Copy summary", "Kopiëren")}</button><button type="button" class="textbtn" id="clear">${t("Clear", "Wissen")}</button>` : ""}
      <span id="copied" class="muted"></span></span></div>
    <div class="scroll">${p.steps.length ? p.steps.map((x, i) => `<div class="row in-plan" data-s="${x.s.id}" tabindex="0" role="button">
        <span class="rk">${i + 1}</span><div><div class="rn">${esc(x.s.name)}</div><div class="rm">${esc(subOf(x.s))} · ${t("nearest for", "dichtstbij voor")} ${fmt(L[i])}</div></div>
        <div class="rv">+${fmt(val(x.gain))}</div></div>`).join("")
      : `<p class="empty">${t("Add sites from Candidates, or auto-pick.", "Voeg locaties toe uit Kandidaten, of kies automatisch.")}</p>`}</div>`;
}
function detailHTML(){
  const s = SITE.get(state.sel), r = rows().find(x => x.s.id === s.id), st = planStats().steps.find(x => x.s.id === s.id);
  const kv = (k, v, c = "") => `<tr${c ? ` class="${c}"` : ""}><td>${k}</td><td>${v}</td></tr>`;
  const alone = gainOf(s, state.thr, ZERO);
  const back = TABS.find(x => x[0] === state.tab)[1](), why = reason(s, r), ok = isCandidate(s);
  const per = ROBUST_T.map(t => val(gainOf(s, t, inPlan(s.id) ? coverAt(t, state.plan.filter(id => id !== s.id)) : coverAt(t))));
  const mx = Math.max(1, ...per);
  const li = state.plan.indexOf(s.id);
  return `<button class="back" type="button" id="back">← ${back}</button><div class="scroll"><div class="detail">
    <h2>${esc(s.name)}</h2><div class="meta">${esc(subOf(s))}${why ? ` · ${esc(why)}` : ""}</div>
    ${ok ? `<button type="button" class="primary${inPlan(s.id) ? " on" : ""}" data-add="${s.id}">${inPlan(s.id) ? t("Remove from plan", "Uit plan halen") : t("Add to plan", "Aan plan toevoegen")}</button>` : ""}
    <div class="sec"><h3>${t("Within", "Binnen")} ${km(state.thr)}</h3><table class="kvt"><tbody>
      ${kv(t("Residents in reach", "Inwoners binnen bereik"), fmt(alone.people), "strong")}${kv(t("Aged 65+", "65-plussers"), fmt(alone.eld), "sub")}${kv(t("Frailty-weighted", "Kwetsbaarheidsgewogen"), fmt(alone.frail), "sub")}
      ${ok ? kv(st ? t("Added to the plan", "Toegevoegd aan het plan") : t("Adds to the current plan", "Voegt toe aan het huidige plan"), fmt(val(st ? st.gain : r.at))) : ""}
      ${li >= 0 ? kv(t("Nearest point for", "Dichtstbijzijnde punt voor"), fmt(loads()[li])) : ""}</tbody></table></div>
    ${ok ? `<div class="sec"><h3>${inPlan(s.id) ? t("Lost if removed, by walking distance", "Verlies bij verwijderen, per loopafstand") : t("Adds, by walking distance", "Voegt toe, per loopafstand")}</h3><table class="curve"><tbody>${ROBUST_T.map((t, i) =>
      `<tr${t === state.thr ? ' class="now"' : ""}><th scope="row">${km(t)}</th><td class="b"><i style="width:${(per[i] / mx * 100).toFixed(1)}%"></i></td><td class="n">${fmt(per[i])}</td></tr>`).join("")}
      <tr class="avg"><th scope="row" colspan="2">${t("Average", "Gemiddelde")}</th><td class="n">${fmt(trapz(per))}</td></tr></tbody></table></div>` : ""}
    <div class="sec"><h3>${t("Status", "Status")}</h3><div class="toggles">
      <label class="toggle"><input type="checkbox" data-ex="${s.id}"${state.excl.has(s.id) ? " checked" : ""}> ${t("Exclude", "Uitsluiten")}</label></div></div>
  </div></div>`;
}
function statusHTML(){
  const row = s => `<div class="statusrow${state.excl.has(s.id) ? " changed" : ""}"><div class="rn" data-open="${s.id}">${esc(s.name)}</div><span></span>
    <label><input type="checkbox" data-ex="${s.id}"${state.excl.has(s.id) ? " checked" : ""}> ${t("Exclude", "Uitsluiten")}</label></div>`;
  const grp = (h, l) => `<div class="grouphead">${h} (${l.length})</div>` + l.sort((a, b) => a.name.localeCompare(b.name)).map(row).join("");
  const n = state.excl.size;
  return `<div class="listhead"><label class="toggle"><input type="checkbox" id="osm"${state.osm ? " checked" : ""}> ${t("OSM community centres", "OSM-buurtcentra")} (${DA.osm_cc.length})</label>
      ${n ? `<button type="button" class="textbtn" id="reset">${t("Reset", "Herstel")} ${n}</button>` : ""}</div>
    <div class="scroll">${grp(t("Buurthuizen on the koeltekaart", "Buurthuizen op de koeltekaart"), SITES.filter(s => s.pool === "network"))}
      ${state.osm ? grp(t("OSM community centres", "OSM-buurtcentra"), SITES.filter(s => s.pool === "osm")) : ""}</div>`;
}

/* The plan as Markdown, for a proposal. */
function summaryMarkdown(){
  const p = planStats(), L = loads(), thr = km(state.thr);
  return [t(`## Emergency power points: ${p.steps.length} sites`, `## Noodstroompunten: ${p.steps.length} locaties`), ``,
    t(`${fmt(p.after)} residents (${pct(p.after / TOT)}), ${fmt(p.eld)} of them aged 65+, are within ${thr} on foot of a point. ${fmt(TOT - p.after)} are not.`,
      `${fmt(p.after)} inwoners (${pct(p.after / TOT)}), van wie ${fmt(p.eld)} 65-plussers, wonen binnen ${thr} lopen van een punt. ${fmt(TOT - p.after)} niet.`), ``,
    t(`National working assumption: 1 point per 10,000 residents, ${TARGET} for Amsterdam.`, `Landelijk uitgangspunt: 1 punt per 10.000 inwoners, ${TARGET} voor Amsterdam.`), ``,
    t(`| # | Site | Type | Adds | Nearest for |`, `| # | Locatie | Type | Erbij | Dichtstbij voor |`), `|---:|---|---|---:|---:|`,
    ...p.steps.map((x, i) => `| ${i + 1} | ${x.s.name} | ${subOf(x.s)} | ${fmt(x.gain.people)} | ${fmt(L[i])} |`), ``,
    t(`Walking distance over the street network. Candidates: buurthuizen on the koeltekaart and community centres in OpenStreetMap; none has been checked for a generator or a grid connection.`,
      `Loopafstand over het stratennet. Kandidaten: buurthuizen op de koeltekaart en buurtcentra uit OpenStreetMap; geen enkele is gecontroleerd op een aggregaat of aansluiting.`)].join("\n");
}

function bindPanel(el){
  el.querySelectorAll("[data-tab]").forEach(b => b.onclick = () => { state.tab = b.dataset.tab; state.sel = null; render(); });
  const on = (sel, f) => { const x = el.querySelector(sel); if(x) x.onclick = f; };
  on("#back", () => { state.sel = null; render(); });
  el.querySelectorAll(".row[data-s]").forEach(rw => {
    rw.onclick = e => { if(!e.target.closest("[data-add]")) select(rw.dataset.s); };
    rw.onkeydown = e => { if(e.key === "Enter"){ e.preventDefault(); select(rw.dataset.s); } };
    rw.onmouseenter = () => { state.hover = rw.dataset.s; drawGrid(); drawOverlay(); };
    rw.onmouseleave = () => { state.hover = null; drawGrid(); drawOverlay(); };
  });
  el.querySelectorAll("[data-add]").forEach(b => b.onclick = e => { e.stopPropagation(); const id = b.dataset.add;
    state.plan = inPlan(id) ? state.plan.filter(x => x !== id) : [...state.plan, id]; state.hover = null; save(); render(); });
  el.querySelectorAll("[data-open]").forEach(b => b.onclick = () => select(b.dataset.open));
  el.querySelectorAll("[data-ex]").forEach(cb => cb.onchange = () => {
    cb.checked ? state.excl.add(cb.dataset.ex) : state.excl.delete(cb.dataset.ex); prunePlan(); save(); render(); });
  const osm = el.querySelector("#osm"); if(osm) osm.onchange = () => { state.osm = osm.checked; prunePlan(); save(); render(); };
  const sort = el.querySelector("#sort"); if(sort) sort.onchange = () => { state.sort = sort.value; save(); render(); };
  const met = el.querySelector("#metric"); if(met) met.onchange = () => { state.metric = met.value; save(); render(); };
  on("#reset", () => { state.excl.clear(); prunePlan(); save(); render(); });
  const step = e => e.shiftKey ? 10 : 1;
  on("#nminus", e => { state.autoN = Math.max(1, state.autoN - step(e)); save(); render(); });
  on("#nplus", e => { state.autoN = Math.min(nCands(), state.autoN + step(e)); save(); render(); });
  on("#auto", () => { autoPick(state.autoN); save(); render(); });
  on("#clear", () => { state.plan = []; save(); render(); });
  on("#copy", async () => { const txt = summaryMarkdown(), m = el.querySelector("#copied");
    try { await navigator.clipboard.writeText(txt); m.textContent = t("Copied", "Gekopieerd"); }
    catch(e) { const ta = document.createElement("textarea"); ta.value = txt; document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); m.textContent = t("Copied", "Gekopieerd"); } catch(_) { m.textContent = t("Copy failed", "Kopiëren mislukt"); } ta.remove(); } });
}
function select(id){ state.sel = id; state.hover = null; tip.style.opacity = 0; render(); }

/* ---- header -------------------------------------------------------------------------------- */
const THR_MARKS = [300, 500, 750, 1000, 1500];
function toolbar(){
  document.getElementById("thrv").textContent = km(state.thr);
  const el = document.getElementById("ticks");
  el.innerHTML = THR_MARKS.map(v => `<button type="button" data-t="${v}" style="left:${((v-200)/1300*100).toFixed(2)}%"
    aria-current="${state.thr === v}" aria-label="${km(v)}">${v >= 1000 ? (v/1000).toLocaleString(LOC()) + "k" : v}</button>`).join("");
  el.querySelectorAll("button").forEach(b => b.onclick = () => setThr(+b.dataset.t));
  staticText();
}
/* The text that lives in markup.html, set here so it follows the language. */
function staticText(){
  const $ = q => document.querySelector(q), set = (q, v) => { const e = $(q); if(e) e.textContent = v; };
  const lab = (q, v) => { const e = $(q); if(e){ e.setAttribute("aria-label", v); e.title = v; } };
  document.documentElement.lang = LANG;
  set(".top h1", t("Emergency power points", "Noodstroompunten"));
  $(".top p").innerHTML = t("Buurthuizen by walking distance", "Buurthuizen op loopafstand")
    + ` · <a href="../">${t("Coverage", "Dekking")}</a>`;
  set('label[for="thr"]', t("Walking distance", "Loopafstand"));
  $("#kpis").setAttribute("aria-label", t("Summary", "Samenvatting"));
  $(".zoomctl").setAttribute("aria-label", t("Map zoom", "Kaartzoom"));
  lab("#zin", t("Zoom in", "Inzoomen")); lab("#zout", t("Zoom out", "Uitzoomen")); lab("#zfit", t("Show the whole city", "Hele stad tonen"));
  const lb = $("#lang"); lb.textContent = t("NL", "EN"); lab("#lang", t("Nederlands", "English"));
  document.getElementById("foot").innerHTML = `<p>${t(
    "Residents: CBS 100 m grid, 2025 · Buurthuizen: koeltekaartamsterdam.nl · Community centres: © OpenStreetMap contributors · Frail health: Klimaateffectatlas (CC BY 4.0)",
    "Inwoners: CBS 100m-raster, 2025 · Buurthuizen: koeltekaartamsterdam.nl · Buurtcentra: © OpenStreetMap-bijdragers · Kwetsbare gezondheid: Klimaateffectatlas (CC BY 4.0)")}</p>`;
}
function setThr(v){ state.thr = v; document.getElementById("thr").value = v; save(); render(); }
function render(){ palette(); drawGrid(); drawOverlay(); legend(); kpis(); inspector(); toolbar(); }

/* ---- wiring -------------------------------------------------------------------------------- */
const thrIn = document.getElementById("thr");
thrIn.value = state.thr; thrIn.addEventListener("input", () => setThr(+thrIn.value));
addEventListener("keydown", e => { if(e.key === "Escape" && state.sel){ state.sel = null; render(); } });

let zf = 0;
function redrawMap(){ if(zf) return; zf = requestAnimationFrame(() => { zf = 0; applyView(); drawGrid(); drawOverlay(); }); }
function zoomAt(f, mx = W/2, my = H/2){
  const wx = ox + mx/sc, wy = oy - my/sc;
  view.z = Math.min(ZMAX, Math.max(1, view.z * f));
  const s1 = base.sc * view.z;
  view.cx = wx - mx/s1 + W/2/s1; view.cy = wy + my/s1 - H/2/s1;
  tip.style.opacity = 0; redrawMap();
}
const mapbox = document.getElementById("mapbox");
mapbox.addEventListener("wheel", e => {
  if(e.target.closest(".maplegend,.zoomctl")) return;
  if(!FIT.matches && !e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  const b = cv.getBoundingClientRect();
  zoomAt(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.04 : 0.0015)), e.clientX - b.left, e.clientY - b.top);
}, {passive:false});
let drag = null;
cv.addEventListener("pointerdown", e => { if(e.button !== 0 || view.z <= 1) return;
  drag = {x:e.clientX, y:e.clientY, cx:view.cx, cy:view.cy, id:e.pointerId}; cv.setPointerCapture(e.pointerId); cv.style.cursor = "grabbing"; });
addEventListener("pointermove", e => { if(!drag || e.pointerId !== drag.id) return;
  view.cx = drag.cx - (e.clientX - drag.x)/sc; view.cy = drag.cy + (e.clientY - drag.y)/sc; redrawMap(); });
const endDrag = () => { if(drag){ drag = null; cv.style.cursor = ""; } };
addEventListener("pointerup", endDrag); addEventListener("pointercancel", endDrag);
document.getElementById("zin").onclick = () => zoomAt(2);
document.getElementById("zout").onclick = () => zoomAt(.5);
document.getElementById("zfit").onclick = () => { view.z = 1; view.cx = view.cy = null; redrawMap(); };

const themeBtn = document.getElementById("theme");
const isDark = () => { const m = document.documentElement.getAttribute("data-theme");
  return m ? m === "dark" : matchMedia("(prefers-color-scheme: dark)").matches; };
function applyTheme(mode){
  if(mode) document.documentElement.setAttribute("data-theme", mode); else document.documentElement.removeAttribute("data-theme");
  themeBtn.innerHTML = isDark() ? ICON.sun : ICON.moon;
  themeBtn.setAttribute("aria-label", isDark() ? t("Switch to light theme", "Naar licht thema") : t("Switch to dark theme", "Naar donker thema"));
  render();
}
themeBtn.onclick = () => applyTheme(isDark() ? "light" : "dark");
document.getElementById("lang").onclick = () => {
  LANG = LANG === "nl" ? "en" : "nl";
  try { localStorage.setItem(LANG_KEY, LANG); } catch(e) {}
  try { const u = new URL(location.href); u.searchParams.set("lang", LANG); history.replaceState(null, "", u); } catch(e) {}
  applyTheme(document.documentElement.getAttribute("data-theme"));
};

prunePlan();
state.autoN = Math.min(state.autoN, nCands());
fit(); applyTheme(null);
requestAnimationFrame(() => { fit(); render(); });
let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { fit(); render(); }, 120); });
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if(!document.documentElement.getAttribute("data-theme")) applyTheme(null); });
