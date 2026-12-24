// iptv-org playlist crawler: conditional fetch (ETag/Last-Modified), daily, M3U parse -> DB.
import { db, upsertStream, upsertEvent, logScraper, recordMeter } from '../db.js';

// Playlists to pull. "all" = index.m3u; sports categories for tighter sport tagging.
const PLAYLISTS = [
  { key: 'iptv:all', url: 'https://iptv-org.github.io/iptv/index.m3u', sport: null },
  { key: 'iptv:sports', url: 'https://iptv-org.github.io/iptv/categories/sports.m3u', sport: 'Sports' },
];

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

// Parse an M3U playlist into stream descriptors.
function inferSport(name, group) {
  const s = (name + ' ' + group).toLowerCase();
  if (/\b(nba|basketball|hoops|courtside)\b/.test(s)) return 'basketball';
  if (/\b(nfl|football|touchdown|redzone)\b/.test(s)) return 'football';
  if (/\b(nhl|hockey|slapshot)\b/.test(s)) return 'hockey';
  if (/\b(mlb|baseball)\b/.test(s)) return 'baseball';
  if (/\b(soccer|epl|la liga|serie a|bundesliga|ligue 1|champions)\b/.test(s)) return 'soccer';
  if (/\b(boxing|fight|ppv)\b/.test(s)) return 'boxing';
  if (/\b(ufc|mma)\b/.test(s)) return 'mma';
  if (/sport/i.test(group)) return 'Sports';
  return group || 'Other';
}
export function parseM3U(text, defaultSport) {
  const lines = text.split(/\r?\n/);
  const out = [];
  let pending = null; // { name, group, referrer, ua }
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      // title is everything after the first comma that is NOT inside a quoted attr value
      let inQuote = false, commaIdx = -1;
      for (let i = 9; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') inQuote = !inQuote;
        else if (ch === ',' && !inQuote) { commaIdx = i; break; }
      }
      const attrPart = commaIdx >= 0 ? line.slice(0, commaIdx) : line;
      const name = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : '';
      const attrs = {};
      const attrRe = /([\w-]+)="([^"]*)"/g;
      let m;
      while ((m = attrRe.exec(attrPart))) attrs[m[1]] = m[2];
      pending = { name: name || attrs['tvg-id'] || 'Unknown', group: attrs['group-title'] || '', referrer: attrs['http-referrer'] || '', ua: attrs['http-user-agent'] || '' };
      continue;
    }
    if (line.startsWith('#EXTVLCOPT')) {
      const opt = line.slice('#EXTVLCOPT'.length).replace(/^:/, '');
      const eq = opt.indexOf('=');
      if (eq > 0 && pending) {
        const k = opt.slice(0, eq).trim().toLowerCase();
        const v = opt.slice(eq + 1).trim();
        if (k === 'http-referrer') pending.referrer = v;
        else if (k === 'http-user-agent') pending.ua = v;
      }
      continue;
    }
    if (line.startsWith('#')) continue; // other directives
    // a URL line
    if (!/^https?:\/\//i.test(line)) { pending = null; continue; }
    const url = line;
    const type = /\.ts(\?|$)/i.test(url) ? 'ts' : 'hls';
    const resMatch = (pending?.name || '').match(/\((\d{3,4}p)\)/i);
    const resolution = resMatch ? resMatch[1] : null;
    const sport = inferSport(pending?.name || '', pending?.group || '') || defaultSport || 'Other';
    out.push({ url, type, resolution, sport, name: pending?.name || 'Unknown', referrer: pending?.referrer || '', ua: pending?.ua || '' });
    pending = null;
  }
  return out;
}

function getCached(key) {
  return db.query('SELECT etag,last_modified FROM http_cache WHERE key=?').get(key);
}
function setCached(key, etag, lm) {
  db.query(`INSERT INTO http_cache (key,etag,last_modified,ts) VALUES (?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET etag=excluded.etag, last_modified=excluded.last_modified, ts=excluded.ts`)
    .run(key, etag || null, lm || null, Math.floor(Date.now() / 1000));
}

// Fetch one playlist with conditional headers; returns parsed descriptors or null on 304.
async function pullPlaylist(pl) {
  const headers = { 'user-agent': UA };
  const cached = getCached(pl.key);
  if (cached?.etag) headers['if-none-match'] = cached.etag;
  if (cached?.last_modified) headers['if-modified-since'] = cached.last_modified;
  const r = await fetch(pl.url, { headers });
  if (r.status === 304) return null;
  if (!r.ok) throw new Error(pl.key + ' -> HTTP ' + r.status);
  const text = await r.text();
  recordMeter('crawler', Buffer.byteLength(text), 0);
  setCached(pl.key, r.headers.get('etag'), r.headers.get('last-modified'));
  return parseM3U(text, pl.sport);
}

export async function runIptv() {
  let found = 0, nw = 0;
  for (const pl of PLAYLISTS) {
    let items;
    try { items = await pullPlaylist(pl); } catch (e) { console.error('[iptv]', e.message); continue; }
    if (!items) { console.log('[iptv]', pl.key, 'unchanged (304)'); continue; }
    found += items.length;
    for (const it of items) {
      const event = it.name;
      upsertEvent({ name: event, sport: it.sport });
      const { isNew } = upsertStream({
        url: it.url, type: it.type, event, sport: it.sport, resolution: it.resolution,
        source: 'iptv-org', referrer: it.referrer, ua: it.ua,
      });
      if (isNew) nw++;
    }
    console.log('[iptv]', pl.key, 'parsed', items.length);
  }
  logScraper('iptv-org', found, nw, 0, PLAYLISTS.map((p) => p.key).join(','));
  return { found, nw };
}