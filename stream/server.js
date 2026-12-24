// Bun HTTP server: static frontend, JSON API, click tracking, transmuxed live proxy.
import { join } from 'node:path';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { db, getHeaders, recordMeter } from './db.js';
import { ensureTransmux, isRunning, playlistReady, segPath, stopAll } from './transmux.js';
import { startScheduler, stopScheduler } from './scheduler.js';
import { summary as meterSummary, fmt } from './meter.js';

const PORT = Number(process.env.PORT || 8787);
const PUBLIC = join(import.meta.dir, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.m3u8': 'application/vnd.apple.mpegurl', '.m4s': 'video/iso.segment', '.ts': 'video/mp2t',
  '.png': 'image/png', '.ico': 'image/x-icon',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

async function serveStatic(pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  // vendor passthrough
  if (rel.startsWith('/vendor/')) {
    const f = Bun.file(join(import.meta.dir, rel));
    if (await f.exists()) return new Response(f, { headers: { 'content-type': MIME['.js'] } });
  }
  const f = Bun.file(join(PUBLIC, rel));
  if (await f.exists()) {
    const ext = rel.slice(rel.lastIndexOf('.'));
    return new Response(f, { headers: { 'content-type': MIME[ext] || 'application/octet-stream' } });
  }
  return new Response('Not found', { status: 404 });
}

// ---- API ----
function apiEvents(url) {
  const sport = url.searchParams.get('sport');
  const live = url.searchParams.get('live');
  let q = `SELECT e.id, e.name, e.sport, e.live, e.start, e.end,
    (SELECT COUNT(*) FROM streams s WHERE s.event=e.name AND s.deleted=0) AS streams,
    (SELECT COUNT(*) FROM streams s WHERE s.event=e.name AND s.deleted=0 AND s.status='live') AS live_streams
    FROM events e`;
  const where = [];
  const params = [];
  if (sport) { where.push('e.sport=?'); params.push(sport); }
  if (live === '1') where.push('e.live=1');
  if (where.length) q += ' WHERE ' + where.join(' AND ');
  q += ' ORDER BY e.live DESC, e.name ASC LIMIT 500';
  return json({ events: db.query(q).all(...params) });
}

function apiStreams(url) {
  const event = url.searchParams.get('event');
  const sport = url.searchParams.get('sport');
  const live = url.searchParams.get('live');
  const crawler = url.searchParams.get('crawler');
  const limit = Math.min(Number(url.searchParams.get('limit')) || 300, 2000);
  let q = `SELECT id, url, type, event, sport, resolution, source, status, latency_ms, tier, last_checked, event_start, created_at
    FROM streams WHERE deleted=0`;
  const params = [];
  if (event) { q += ' AND event=?'; params.push(event); }
  if (sport) { q += ' AND sport=?'; params.push(sport); }
  if (live === '1') q += " AND status='live'";
  // crawler streams: drop the consistently-dead ones (health.js marks status='dead' after
  // repeated probe failures); 'unknown' rows are kept — they just haven't been probed yet
  if (crawler === '1') q += " AND (source LIKE 'reddit:%' OR source IN ('arctic-shift','pullpush','reddit-oauth')) AND NOT (status='dead' AND fails>=3)";
  q += " ORDER BY CASE WHEN status='live' THEN 0 ELSE 1 END, latency_ms ASC NULLS LAST LIMIT " + limit;
  return json({ streams: db.query(q).all(...params) });
}

async function apiClick(req) {
  const raw = await req.text().catch(() => '');
  let body = {};
  try { body = JSON.parse(raw); } catch {
    // tolerate unquoted-key JSON / form bodies
    const m = raw.match(/"?streamId"?\s*[:=]\s*"?(\d+)"?/);
    if (m) body = { streamId: m[1] };
  }
  const id = Number(body.streamId);
  const row = db.query('SELECT id, url, type FROM streams WHERE id=? AND deleted=0').get(id);
  if (!row) return json({ error: 'stream not found' }, 404);
  db.query('INSERT INTO clicks (stream_id, ts) VALUES (?,?)').run(id, Math.floor(Date.now() / 1000));
  const headers = getHeaders(id);
  ensureTransmux(id, row.url, row.type, headers);
  return json({ streamId: id, playUrl: `/live/${id}/index.m3u8`, transmuxed: true, source: row.url });
}

// ---- Live proxy ----
function rewritePlaylist(text, id) {
  return text.split('\n').map((line) => {
    const t = line.trim();
    if (!t || t.startsWith('#')) return line;
    // segment/variant line -> route through proxy
    return `/live/${id}/seg/${t.replace(/^\.\//, '')}`;
  }).join('\n');
}

async function livePlaylist(id) {
  if (!playlistReady(id)) {
    return new Response('transmux starting', { status: 503, headers: { 'retry-after': '2', 'access-control-allow-origin': '*' } });
  }
  const f = Bun.file(segPath(id, 'index.m3u8'));
  const text = await f.text();
  recordMeter('proxy', Buffer.byteLength(text), 0);
  return new Response(rewritePlaylist(text, id), {
    headers: { 'content-type': MIME['.m3u8'], 'access-control-allow-origin': '*', 'cache-control': 'no-cache' },
  });
}

async function liveSeg(id, name) {
  const safe = name.replace(/[^\w.\-]/g, '_');
  const f = segPath(id, safe);
  if (!existsSync(f)) return new Response('segment not found', { status: 404 });
  const stat = statSync(f);
  recordMeter('proxy', stat.size, 0);
  const ct = safe.endsWith('.ts') ? MIME['.ts'] : MIME['.m4s'];
  return new Response(Bun.file(f), { headers: { 'content-type': ct, 'access-control-allow-origin': '*', 'cache-control': 'no-cache' } });
}

// Raw source proxy (fallback / TS passthrough) with stored referrer+UA.
async function liveTrack(id) {
  const row = db.query('SELECT url, type FROM streams WHERE id=?').get(id);
  if (!row) return new Response('not found', { status: 404 });
  const headers = getHeaders(id);
  const h = { 'user-agent': headers.ua || 'Mozilla/5.0' };
  if (headers.referrer) h.referer = headers.referrer;
  const r = await fetch(row.url, { headers: h, redirect: 'follow' });
  const buf = await r.arrayBuffer();
  recordMeter('proxy', buf.byteLength, 0);
  return new Response(buf, { status: r.status, headers: { 'content-type': row.type === 'ts' ? MIME['.ts'] : MIME['.m3u8'], 'access-control-allow-origin': '*' } });
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    const p = url.pathname;
    try {
      if (req.method === 'POST' && p === '/api/click') return await apiClick(req);
      if (p === '/api/events') return apiEvents(url);
      if (p === '/api/streams') return apiStreams(url);
      if (p === '/api/meter') return json(meterSummary());
      if (p === '/api/health') return json({ ok: true, ts: Date.now() });

      const liveM = p.match(/^\/live\/(\d+)\/index\.m3u8$/);
      if (liveM) return await livePlaylist(liveM[1]);
      const segM = p.match(/^\/live\/(\d+)\/seg\/(.+)$/);
      if (segM) return await liveSeg(segM[1], segM[2]);
      const trackM = p.match(/^\/live\/(\d+)\/track$/);
      if (trackM) return await liveTrack(trackM[1]);

      return await serveStatic(p);
    } catch (e) {
      console.error('[server]', e);
      return json({ error: e.message }, 500);
    }
  },
});

startScheduler();
console.log(`[server] stream-discovery on http://localhost:${PORT}`);

process.on('SIGINT', () => { stopScheduler(); stopAll(); server.stop(); process.exit(0); });
process.on('SIGTERM', () => { stopScheduler(); stopAll(); server.stop(); process.exit(0); });