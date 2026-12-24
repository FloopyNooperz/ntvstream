// Health checker: HTTP probe streams, record latency/status, exponential backoff, tier by liveness.
import { db, getHeaders, recordMeter } from './db.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const TIMEOUT = 8000;
const CONCURRENCY = 20;

// Probe one stream. Returns { ok, latencyMs, status, detail }.
export async function probe(url, type, headers = {}) {
  const h = { 'user-agent': headers.ua || UA };
  if (headers.referrer) h.referer = headers.referrer;
  const t0 = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const r = await fetch(url, { headers: h, signal: ctrl.signal, redirect: 'follow' });
    const latencyMs = Math.round(performance.now() - t0);
    if (!r.ok) return { ok: false, latencyMs, status: r.status, detail: 'HTTP ' + r.status };
    if (type === 'ts') {
      // read first ~2 TS packets, expect sync byte 0x47
      const reader = r.body.getReader();
      const { value } = await reader.read();
      try { reader.cancel(); } catch {}
      const buf = value ? new Uint8Array(value.buffer, value.byteOffset, Math.min(value.length, 564)) : null;
      if (!buf || buf.length < 188 || buf[0] !== 0x47) return { ok: false, latencyMs, status: r.status, detail: 'not MPEG-TS' };
      recordMeter('probe', buf.length, latencyMs);
      return { ok: true, latencyMs, status: r.status, detail: 'ts' };
    }
    // hls: read body, expect #EXTM3U
    const text = (await r.text()).slice(0, 2048);
    recordMeter('probe', Buffer.byteLength(text), latencyMs);
    if (!/#EXTM3U/.test(text)) return { ok: false, latencyMs, status: r.status, detail: 'no #EXTM3U' };
    return { ok: true, latencyMs, status: r.status, detail: 'hls' };
  } catch (e) {
    const latencyMs = Math.round(performance.now() - t0);
    const detail = e.name === 'AbortError' ? 'timeout' : e.message;
    return { ok: false, latencyMs, status: 0, detail };
  } finally {
    clearTimeout(timer);
  }
}

function nextCheck(fails) {
  const s = Math.floor(Date.now() / 1000);
  if (fails <= 2) return s + 30;
  if (fails <= 5) return s + 300;
  return s + 1800;
}
function backoffLevel(fails) {
  if (fails <= 2) return 0;
  if (fails <= 5) return 1;
  return 2;
}

// Probe a batch of due streams. Returns counts.
export async function runHealth(limit = 200) {
  const now = Math.floor(Date.now() / 1000);
  // live-tier first, then by next_check
  const rows = db.query(`SELECT id,url,type FROM streams
    WHERE deleted=0 AND next_check<=?
    ORDER BY CASE WHEN status='live' THEN 0 ELSE 1 END, next_check ASC
    LIMIT ?`).all(now, limit);

  let live = 0, dead = 0;
  const queue = [...rows];
  async function worker() {
    while (queue.length) {
      const row = queue.shift();
      const headers = getHeaders(row.id);
      const res = await probe(row.url, row.type, headers);
      const fails = res.ok ? 0 : (db.query('SELECT fails FROM streams WHERE id=?').get(row.id)?.fails || 0) + 1;
      const status = res.ok ? 'live' : 'dead';
      db.query(`UPDATE streams SET status=?, last_checked=?, latency_ms=?, checks=checks+1, fails=?,
        backoff_level=?, next_check=?, last_error=? WHERE id=?`)
        .run(status, now, res.ok ? res.latencyMs : null, fails, backoffLevel(fails), nextCheck(fails), res.ok ? null : res.detail, row.id);
      if (res.ok) live++; else dead++;
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, rows.length) }, worker));

  // refresh event liveness: event is live if any non-deleted stream is live
  db.query(`UPDATE events SET live=0`).run();
  db.query(`UPDATE events SET live=1 WHERE id IN (
    SELECT DISTINCT e.id FROM events e JOIN streams s ON s.event=e.name AND s.deleted=0 WHERE s.status='live')`).run();

  return { checked: rows.length, live, dead };
}