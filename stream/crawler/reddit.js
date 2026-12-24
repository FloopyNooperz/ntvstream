// Reddit stream-link crawler.
// Primary: OAuth client-credentials (set REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET / REDDIT_USER).
// Fallback: scrape old.reddit.com/r/{sub}/new HTML (works without creds, links + titles).
import { db, upsertStream, upsertEvent, logScraper, recordMeter } from '../db.js';
import { parseRes } from './pullpush.js';

const SUBS = [
  { sub: 'NHLStreams', sport: 'hockey' },
  { sub: 'nbastreams', sport: 'basketball' },
  { sub: 'nflstreams', sport: 'football' },
  { sub: 'soccerstreams', sport: 'soccer' },
  { sub: 'boxing', sport: 'boxing' },
  { sub: 'MMAStreams', sport: 'mma' },
];
const UA = process.env.REDDIT_USER
  ? `linux:streamdiscovery:v1.0 (by /u/${process.env.REDDIT_USER})`
  : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const SIX_H = 6 * 3600;
const COMMENT_TTL = 10 * 60;

const LINK_RE = /https?:\/\/[^\s)\]"'<>]+/gi;
const STREAM_RE = /\.(m3u8|ts)(\?|$)|\/stream\/|\/watch\/|\/embed\/|live/i;
const isStreamLink = (u) => STREAM_RE.test(u) && !/\.(png|jpg|jpeg|gif|css|js|svg|ico)$/i.test(u);

function cleanTitle(t) {
  return t.replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ')
    .replace(/\b(LIVE|HD|SD|4K|FHD|ENG)\b/gi, ' ').replace(/\s+/g, ' ').trim();
}
function extractEvent(title) {
  const vs = title.match(/([A-Za-z][\w .'-]+?)\s+(?:vs\.?|v\.|at|@|-)\s+([A-Za-z][\w .'-]+?)(?:\s*[|\[]|$)/i);
  if (vs) return (vs[1].trim() + ' vs ' + vs[2].trim()).slice(0, 80);
  const cleaned = cleanTitle(title);
  const parts = cleaned.split('|').map((s) => s.trim()).filter(Boolean);
  return (parts.length > 1 ? parts.slice(1).join(' | ') : cleaned).slice(0, 80) || 'Unknown';
}

function cacheGet(key) { return db.query('SELECT etag,last_modified,detail,ts FROM http_cache WHERE key=?').get(key); }
function cacheSet(key, { etag, lm, detail }) {
  db.query(`INSERT INTO http_cache (key,etag,last_modified,detail,ts) VALUES (?,?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET etag=excluded.etag, last_modified=excluded.last_modified, detail=excluded.detail, ts=excluded.ts`)
    .run(key, etag || null, lm || null, detail || null, Math.floor(Date.now() / 1000));
}

// OAuth token (client credentials), cached ~50 min.
let tokenCache = { token: null, exp: 0 };
async function getToken() {
  const id = process.env.REDDIT_CLIENT_ID, secret = process.env.REDDIT_CLIENT_SECRET;
  if (!id || !secret) return null;
  if (tokenCache.token && Date.now() < tokenCache.exp) return tokenCache.token;
  const basic = Buffer.from(`${id}:${secret}`).toString('base64');
  const r = await fetch('https://www.reddit.com/api/v1/access_token', {
    method: 'POST',
    headers: { 'user-agent': UA, authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!r.ok) throw new Error('reddit token HTTP ' + r.status);
  const j = await r.json();
  tokenCache = { token: j.access_token, exp: Date.now() + (j.expires_in - 120) * 1000 };
  return tokenCache.token;
}

async function fetchPostsOAuth(sub) {
  const token = await getToken();
  const r = await fetch(`https://oauth.reddit.com/r/${sub}/new?limit=25&raw_json=1`, { headers: { 'user-agent': UA, authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error('oauth posts HTTP ' + r.status);
  const j = await r.json();
  return (j?.data?.children || []).map((c) => c.data).map((p) => ({ id: p.id, title: p.title, selftext: p.selftext || '', created_utc: p.created_utc }));
}

async function fetchPostsScrape(sub) {
  // Try several JSON endpoints; reddit blocks some per-IP, so rotate.
  const endpoints = [
    `https://www.reddit.com/r/${sub}/new.json?limit=25&raw_json=1`,
    `https://old.reddit.com/r/${sub}/new/.json?limit=25&raw_json=1`,
    `https://api.reddit.com/r/${sub}/new?limit=25&raw_json=1`,
  ];
  for (const url of endpoints) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' } });
      if (!r.ok) continue;
      const text = await r.text();
      recordMeter('crawler', Buffer.byteLength(text), 0);
      let j;
      try { j = JSON.parse(text); } catch { continue; } // HTML welcome wall — try next
      const posts = (j?.data?.children || []).map((c) => c.data).map((p) => ({ id: p.id, title: p.title, selftext: p.selftext || '', created_utc: p.created_utc }));
      if (posts.length) return posts;
    } catch { /* try next */ }
  }
  // Last resort: parse old.reddit.com HTML listing (titles + ids; no comment links).
  try {
    const r = await fetch(`https://old.reddit.com/r/${sub}/new/`, { headers: { 'user-agent': UA, accept: 'text/html' } });
    const html = await r.text();
    recordMeter('crawler', Buffer.byteLength(html), 0);
    const posts = [];
    const re = /<a[^>]*class="[^"]*title[^"]*"[^>]*href="(\/r\/[^"]*\/comments\/([a-z0-9]+)\/[^"]*)"[^>]*>([^<]+)<\/a>/gi;
    let m;
    while ((m = re.exec(html)) && posts.length < 25) {
      posts.push({ id: m[2], title: m[3].trim(), selftext: '', created_utc: Math.floor(Date.now() / 1000) });
    }
    if (posts.length) return posts;
  } catch { /* give up */ }
  throw new Error('reddit blocked on all endpoints — set REDDIT_CLIENT_ID/REDDIT_CLIENT_SECRET for OAuth');
}

async function topCommentLinks(postId) {
  if (!postId) return [];
  const key = 'reddit:cl:' + postId;
  const cached = cacheGet(key);
  if (cached && Math.floor(Date.now() / 1000) - cached.ts < COMMENT_TTL && cached.detail) {
    try { return JSON.parse(cached.detail); } catch {}
  }
  try {
    const token = await getToken();
    const url = token
      ? `https://oauth.reddit.com/comments/${postId}?limit=10&sort=top&raw_json=1`
      : `https://old.reddit.com/comments/${postId}/.json?limit=10&sort=top&raw_json=1`;
    const headers = { 'user-agent': UA };
    if (token) headers.authorization = `Bearer ${token}`;
    const r = await fetch(url, { headers });
    if (!r.ok) return [];
    const j = await r.json();
    const links = [];
    const walk = (node) => {
      const d = node?.data; if (!d) return;
      if (d.body) links.push(...(d.body.match(LINK_RE) || []).filter(isStreamLink));
      if (d.replies?.data?.children) d.replies.data.children.forEach(walk);
      if (d.children) d.children.forEach(walk);
    };
    (j?.[0]?.data?.children || []).forEach(walk);
    const uniq = [...new Set(links)];
    cacheSet(key, { detail: JSON.stringify(uniq) });
    return uniq;
  } catch { return []; }
}

export async function runReddit() {
  let found = 0, nw = 0;
  const nowS = Math.floor(Date.now() / 1000);
  const useOAuth = !!(process.env.REDDIT_CLIENT_ID && process.env.REDDIT_CLIENT_SECRET);
  console.log('[reddit] mode:', useOAuth ? 'oauth' : 'scrape-fallback');
  for (const { sub, sport } of SUBS) {
    let posts;
    try { posts = useOAuth ? await fetchPostsOAuth(sub) : await fetchPostsScrape(sub); }
    catch (e) { console.error('[reddit]', sub, e.message); continue; }
    for (const p of posts) {
      const age = nowS - (p.created_utc || 0);
      if (age > SIX_H) continue;
      const event = extractEvent(p.title || sub);
      upsertEvent({ name: event, sport });
      const links = new Set((p.selftext || '').match(LINK_RE)?.filter(isStreamLink) || []);
      (await topCommentLinks(p.id)).forEach((l) => links.add(l));
      found += links.size;
      for (const url of links) {
        const type = /\.ts(\?|$)/i.test(url) ? 'ts' : 'hls';
        const { isNew } = upsertStream({ url, type, event, sport, resolution: parseRes(url) || parseRes(p.title), source: 'reddit:' + sub });
        if (isNew) nw++;
      }
    }
    console.log('[reddit]', sub, 'posts', posts.length);
  }
  logScraper('reddit', found, nw, 0, SUBS.map((s) => s.sub).join(','));
  return { found, nw };
}