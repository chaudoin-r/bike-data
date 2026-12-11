// Pulls new bike rides from Strava, matches each GPS track to California state
// routes, and records the 0.1-mile stretches ridden in data/rides.json.
// Resumable: anything not finished (Strava rate limits) stays queued in data/state.json.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const ROOT = new URL('..', import.meta.url).pathname;
const API = process.env.STRAVA_API || 'https://www.strava.com/api/v3';
const OAUTH = process.env.STRAVA_OAUTH || 'https://www.strava.com/oauth/token';
const MAX_MIN = +(process.env.MAX_MINUTES || 300);
const BIKE = new Set(['Ride', 'MountainBikeRide', 'GravelRide', 'EBikeRide', 'EMountainBikeRide', 'Velomobile', 'Handcycle']);
const CA = { w: -124.6, e: -113.9, s: 32.4, n: 42.1 };
const TOL = 40, CELL = 0.01;
const deadline = Date.now() + MAX_MIN * 60e3;

const read = (p, d) => { try { return JSON.parse(fs.readFileSync(ROOT + p, 'utf8')); } catch { return d; } };
const write = (p, o, pretty) => fs.writeFileSync(ROOT + p, JSON.stringify(o, null, pretty ? 1 : 0) + '\n');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------- route geometry ----------
const R = read('routes.json').routes.filter(r => r.s).map(o => {
  const segs = o.s.map(a => { let x = 0, y = 0; const f = new Float64Array(a.length);
    for (let i = 0; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; f[i] = x / 1e5; f[i + 1] = y / 1e5; } return f; });
  return { n: o.n, segs, sl: o.sls, cov: new Uint8Array(segs.length) };
});
const byN = new Map(R.map(r => [r.n, r]));
const grid = new Map();
R.forEach((r, ri) => r.segs.forEach((s, si) => {
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (let i = 0; i < s.length; i += 2) { x0 = Math.min(x0, s[i]); x1 = Math.max(x1, s[i]); y0 = Math.min(y0, s[i + 1]); y1 = Math.max(y1, s[i + 1]); }
  const p = 0.0006, code = ri * 65536 + si;
  for (let cx = Math.floor((x0 - p) / CELL); cx <= Math.floor((x1 + p) / CELL); cx++)
    for (let cy = Math.floor((y0 - p) / CELL); cy <= Math.floor((y1 + p) / CELL); cy++) {
      const k = cx * 100000 + cy; let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(code); }
}));

export const toRanges = idx => { idx = [...idx].sort((a, b) => a - b); const out = []; let a = null, b = null;
  for (const i of idx) { if (a === null) { a = b = i; } else if (i === b + 1) b = i; else { out.push(a === b ? `${a}` : `${a}-${b}`); a = b = i; } }
  if (a !== null) out.push(a === b ? `${a}` : `${a}-${b}`); return out.join(','); };
const fromRanges = s => { const o = []; for (const p of (s || '').split(',')) { if (!p) continue; const [a, b] = p.split('-').map(Number); for (let i = a; i <= (b ?? a); i++) o.push(i); } return o; };

const dm = (a, b) => Math.hypot((b[0] - a[0]) * Math.cos(a[1] * Math.PI / 180) * 111320, (b[1] - a[1]) * 110574);
function densify(pts) { const o = []; for (let i = 0; i < pts.length; i++) { const p = pts[i];
  if (i) { const q = pts[i - 1], d = dm(q, p); if (d > 25 && d < 3000) { const k = Math.ceil(d / 20); for (let j = 1; j < k; j++) o.push([q[0] + (p[0] - q[0]) * j / k, q[1] + (p[1] - q[1]) * j / k]); } }
  o.push(p); } return o; }
function match(pts) {
  const hit = new Map();
  for (const [lon, lat] of pts) {
    const a = grid.get(Math.floor(lon / CELL) * 100000 + Math.floor(lat / CELL)); if (!a) continue;
    const kx = Math.cos(lat * Math.PI / 180) * 111320, ky = 110574;
    for (const code of a) {
      const s = R[Math.floor(code / 65536)].segs[code % 65536]; let acc = 0, best = 1e9, ba = 0;
      for (let i = 0; i + 3 < s.length; i += 2) {
        const ax = (s[i] - lon) * kx, ay = (s[i + 1] - lat) * ky, dx = (s[i + 2] - s[i]) * kx, dy = (s[i + 3] - s[i + 1]) * ky, L2 = dx * dx + dy * dy, el = Math.sqrt(L2);
        let t = L2 ? -(ax * dx + ay * dy) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const d = Math.hypot(ax + t * dx, ay + t * dy); if (d < best) { best = d; ba = acc + t * el; } acc += el;
      }
      if (best < TOL) { const h = hit.get(code); if (h) { if (ba < h[0]) h[0] = ba; if (ba > h[1]) h[1] = ba; } else hit.set(code, [ba, ba, acc]); }
    }
  }
  const out = new Map();
  for (const [code, [a, b, len]] of hit) if (b - a >= 0.5 * len) { const ri = Math.floor(code / 65536); if (!out.has(ri)) out.set(ri, new Set()); out.get(ri).add(code % 65536); }
  for (const set of out.values()) for (const i of [...set]) if (set.has(i + 2) && !set.has(i + 1)) set.add(i + 1);
  return out;
}

// ---------- Strava ----------
let token, stop = false;
async function auth() {
  const body = new URLSearchParams({ client_id: process.env.STRAVA_CLIENT_ID, client_secret: process.env.STRAVA_CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: process.env.STRAVA_REFRESH_TOKEN });
  const r = await fetch(OAUTH, { method: 'POST', body });
  if (!r.ok) throw new Error(`Strava sign-in failed (${r.status}). Check the STRAVA_* secrets. ${await r.text()}`);
  const j = await r.json(); token = j.access_token;
  if (j.refresh_token && j.refresh_token !== process.env.STRAVA_REFRESH_TOKEN) {
    if (process.env.GH_PAT && process.env.GITHUB_REPOSITORY) {
      execFileSync('gh', ['secret', 'set', 'STRAVA_REFRESH_TOKEN', '--repo', process.env.GITHUB_REPOSITORY, '--body', j.refresh_token], { env: { ...process.env, GH_TOKEN: process.env.GH_PAT } });
      log('Strava issued a new refresh token; saved it to the repo secret.');
    } else log('WARNING: Strava issued a new refresh token but GH_PAT is not set, so it could not be saved. Update STRAVA_REFRESH_TOKEN by hand.');
  }
}
function usage(h) {
  const pick = k => (h.get(`x-readratelimit-${k}`) || h.get(`x-ratelimit-${k}`) || '').split(',').map(Number);
  const [u15, uDay] = pick('usage'), [l15, lDay] = pick('limit'); return { u15, uDay, l15, lDay };
}
async function waitWindow() {
  const now = new Date(), next = new Date(now); next.setUTCMinutes(Math.floor(now.getUTCMinutes() / 15) * 15 + 15, 10, 0);
  const ms = next - now; if (Date.now() + ms > deadline) { stop = true; return; }
  log(`Rate limit window full; waiting ${Math.round(ms / 60e3)} min`); await sleep(ms);
}
async function api(path) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (stop) return null;
    const r = await fetch(API + path, { headers: { Authorization: `Bearer ${token}` } });
    const u = usage(r.headers);
    if (r.status === 429) { if (u.lDay && u.uDay >= u.lDay - 1) { stop = true; log('Daily Strava limit reached.'); return null; } await waitWindow(); continue; }
    if (r.status === 404) return { notFound: true };
    if (!r.ok) throw new Error(`Strava ${r.status} on ${path}: ${await r.text()}`);
    const j = await r.json();
    if (u.lDay && u.uDay >= u.lDay - 5) { stop = true; log('Daily Strava limit nearly used; stopping for today.'); }
    else if (u.l15 && u.u15 >= u.l15 - 2) await waitWindow();
    return j;
  }
  return null;
}
const isBike = a => BIKE.has(a.sport_type || a.type) && !a.trainer && !a.manual;
const inCA = a => [a.start_latlng, a.end_latlng].some(p => p && p.length === 2 && p[0] > CA.s && p[0] < CA.n && p[1] > CA.w && p[1] < CA.e);

// ---------- run ----------
const state = read('data/state.json', {});
state.pending ||= []; state.listedAfter ||= 0;
const ridesDoc = read('data/rides.json', { rides: [] });
const have = new Set(ridesDoc.rides.map(r => String(r.id)));
for (const ride of ridesDoc.rides) for (const k in ride.hits || {}) { const r = byN.get(+k); if (r) for (const i of fromRanges(ride.hits[k])) r.cov[i] = 1; }
const save = () => { ridesDoc.rides.sort((a, b) => (b.date || '').localeCompare(a.date || '')); write('data/rides.json', ridesDoc); write('data/state.json', state, true); };

await auth();
// 1. list new activities since the last listing
let page = 1, maxStart = state.listedAfter, listed = 0, queued = 0;
const pendingIds = new Set(state.pending.map(p => String(p.id)));
while (!stop) {
  const acts = await api(`/athlete/activities?after=${state.listedAfter}&per_page=200&page=${page}`);
  if (!acts || acts.notFound) break;
  for (const a of acts) {
    listed++; maxStart = Math.max(maxStart, Math.floor(Date.parse(a.start_date) / 1000));
    const id = String(a.id);
    if (!isBike(a) || !inCA(a) || have.has(id) || pendingIds.has(id)) continue;
    state.pending.push({ id, name: a.name, date: (a.start_date_local || a.start_date).slice(0, 10), mi: +(a.distance / 1609.344).toFixed(2), type: a.sport_type || a.type });
    pendingIds.add(id); queued++;
  }
  if (acts.length < 200) { if (!stop) state.listedAfter = maxStart; break; }
  page++;
}
log(`Listed ${listed} activities, queued ${queued} new California bike rides; ${state.pending.length} waiting.`);

// 2. fetch GPS tracks and match
let done = 0;
while (state.pending.length && !stop && Date.now() < deadline) {
  const a = state.pending[0];
  const s = await api(`/activities/${a.id}/streams?keys=latlng&key_by_type=true`);
  if (!s) break;
  const pts = (s.latlng?.data || []).map(([la, lo]) => [lo, la]);
  const m = pts.length > 1 ? match(densify(pts)) : new Map();
  const hits = {}, routes = []; let newMi = 0;
  for (const [ri, set] of m) { const r = R[ri]; for (const i of set) if (!r.cov[i]) { newMi += r.sl[i]; r.cov[i] = 1; } hits[r.n] = toRanges(set); routes.push(r.n); }
  routes.sort((x, y) => x - y);
  ridesDoc.rides.push({ ...a, routes, hits, newMi: +newMi.toFixed(2) });
  have.add(String(a.id)); state.pending.shift(); done++;
  if (routes.length) log(`${a.date} ${a.name}: SR ${routes.join(', ')} (+${newMi.toFixed(1)} mi)`);
  if (done % 25 === 0) save();
}
state.lastSync = new Date().toISOString();
state.note = state.pending.length ? `${state.pending.length} rides still queued (Strava rate limit). Press Refresh again later to continue.` : '';
save();
log(`Matched ${done} rides. ${state.note || 'All caught up.'}`);
