// Reddit archive crawler — pulls fresh stream posts from Reddit archives.
// Backend chain (first one that answers wins):
//   1. Arctic Shift  — live data, intermittently 500s ("Technical difficulties")
//   2. PullPush      — chronic 503/timeouts, data can lag weeks behind
//   3. Reddit OAuth  — only if REDDIT_CLIENT_ID/REDDIT_CLIENT_SECRET are set
// Failed backends get a 15-minute cooldown so one dead API doesn't stall the run.
import { db, upsertStream, upsertEvent, logScraper, recordMeter } from '../db.js';

const SUBS = [
  { sub: 'NFLStreams', sport: 'football' },
  { sub: 'NHLStreams', sport: 'hockey' },
  { sub: 'nbastreams', sport: 'basketball' },
  { sub: 'soccerstreams', sport: 'soccer' },
  { sub: 'BoxingStreams', sport: 'boxing' },
  { sub: 'MMAStreams', sport: 'mma' },
];
const UA = process.env.REDDIT_USER
  ? `linux:streamdiscovery:v1.0 (by /u/${process.env.REDDIT_USER})`
  : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const SIX_H = 6 * 3600;          // only keep posts newer than this
const COMMENT_TTL = 10 * 60;     // comment cache, seconds (shared key with reddit.js)
const BACKEND_COOLDOWN = 15 * 60 * 1000;

const LINK_RE = /https?:\/\/[^\s)\]"'<>]+/gi;
const STREAM_RE = /\.(m3u8|ts)(\?|$)|\/stream\/|\/watch\/|\/embed\/|live/i;
const isStreamLink = (u) => STREAM_RE.test(u) && !/\.(png|jpg|jpeg|gif|css|js|svg|ico)$/i.test(u);

function cleanTitle(t) {
  return t.replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ')
    .replace(/\b(LIVE|HD|SD|4K|FHD|ENG)\b/gi, ' ').replace(/\s+/g, ' ').trim();
}
// Quality tag from a post title or stream URL: "1080p", "_fhd", "720p", "4K", "SD"…
export function parseRes(text) {
  if (!text) return null;
  const t = String(text);
  const m = t.match(/(\d{3,4})p(?!\d)/i);
  if (m) { const n = +m[1]; return n >= 2160 ? '4K' : n >= 1080 ? '1080p' : n >= 720 ? '720p' : n + 'p'; }
  if (/4k/i.test(t)) return '4K';
  if (/\bfhd\b/i.test(t) || /_fhd/i.test(t)) return '1080p';
  if (/\buhd\b/i.test(t) || /_uhd/i.test(t)) return '4K';
  if (/\bhd\b/i.test(t) || /_hd\b/i.test(t)) return '720p';
  if (/\bsd\b/i.test(t) || /_sd\b/i.test(t)) return 'SD';
  return null;
}
function extractEvent(title) {
  const clean = (s) => s.replace(/\b(LIVE|HD|SD|4K|FHD|ENG)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  const vs = title.match(/([A-Za-z][\w .'-]+?)\s+(?:vs\.?|v\.\s?|at|@|-)\s+([A-Za-z][\w .'-]+?)(?:\s*[|\[]|$)/i);
  if (vs) return (clean(vs[1]) + ' vs ' + clean(vs[2])).slice(0, 80);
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

// ---- backend health: name -> cooldown-until timestamp ----
const down = {};
const backendUp = (name) => !(down[name] > Date.now());
function backendDown(name) {
  down[name] = Date.now() + BACKEND_COOLDOWN;
  console.warn('[pullpush]', name, 'failed — cooling down 15m');
}

async function getJson(url, headers = {}, timeoutMs = 20000) {
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json', ...headers }, signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const text = await r.text();
  recordMeter('crawler', Buffer.byteLength(text), 0);
  return JSON.parse(text);
}

// ---- Arctic Shift (primary — has live data when it's up) ----
async function arcticPosts(sub) {
  const j = await getJson(`https://arctic-shift.photon-reddit.com/api/posts/search?subreddit=${encodeURIComponent(sub)}&limit=50&sort=desc`);
  return (j.data || []).map((p) => ({ id: p.id, title: p.title, selftext: p.selftext || '', created_utc: p.created_utc, num_comments: p.num_comments }));
}
async function arcticComments(postId) {
  const j = await getJson(`https://arctic-shift.photon-reddit.com/api/comments/search?link_id=${postId}&limit=100`);
  return (j.data || []).map((c) => ({ body: c.body || '' }));
}

// ---- PullPush (fallback — chronically flaky, data can lag) ----
async function ppPosts(sub) {
  const j = await getJson(`https://api.pullpush.io/reddit/search/submission/?subreddit=${encodeURIComponent(sub)}&size=50&sort=desc`);
  return (j.data || []).map((p) => ({ id: p.id, title: p.title, selftext: p.selftext || '', created_utc: p.created_utc, num_comments: p.num_comments }));
}
async function ppComments(postId) {
  const j = await getJson(`https://api.pullpush.io/reddit/search/comment/?link_id=${postId}&size=100`);
  return (j.data || []).map((c) => ({ body: c.body || '' }));
}

// ---- Reddit OAuth (last resort, needs creds) ----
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
async function oauthPosts(sub) {
  const token = await getToken();
  const j = await getJson(`https://oauth.reddit.com/r/${sub}/new?limit=25&raw_json=1`, { authorization: `Bearer ${token}` });
  return (j?.data?.children || []).map((c) => c.data).map((p) => ({ id: p.id, title: p.title, selftext: p.selftext || '', created_utc: p.created_utc, num_comments: p.num_comments }));
}
async function oauthComments(postId) {
  const token = await getToken();
  const j = await getJson(`https://oauth.reddit.com/comments/${postId}?limit=20&sort=top&raw_json=1`, { authorization: `Bearer ${token}` });
  const links = [];
  const walk = (node) => {
    const d = node?.data; if (!d) return;
    if (d.body) links.push(...(d.body.match(LINK_RE) || []).filter(isStreamLink));
    if (d.replies?.data?.children) d.replies.data.children.forEach(walk);
    if (d.children) d.children.forEach(walk);
  };
  (j?.[1]?.data?.children || []).forEach(walk);
  return [...new Set(links)];
}

const hasOAuth = () => !!(process.env.REDDIT_CLIENT_ID && process.env.REDDIT_CLIENT_SECRET);

// Try each backend in order; skip ones in cooldown. Returns { posts, backend }.
async function fetchPosts(sub) {
  const chain = [['arctic-shift', arcticPosts], ['pullpush', ppPosts]];
  if (hasOAuth()) chain.push(['reddit-oauth', oauthPosts]);
  for (const [name, fn] of chain) {
    if (!backendUp(name)) continue;
    try { return { posts: await fn(sub), backend: name }; }
    catch (e) { console.error('[pullpush]', name, sub, e.message); backendDown(name); }
  }
  return { posts: [], backend: null };
}

// Comment links for a post, cached 10 min under the same key reddit.js uses.
async function topCommentLinks(postId) {
  if (!postId) return [];
  const key = 'reddit:cl:' + postId;
  const cached = cacheGet(key);
  if (cached && Math.floor(Date.now() / 1000) - cached.ts < COMMENT_TTL && cached.detail) {
    try { return JSON.parse(cached.detail); } catch {}
  }
  const chain = [];
  if (backendUp('arctic-shift')) chain.push(['arctic-shift', async () => arcticComments(postId)]);
  if (backendUp('pullpush')) chain.push(['pullpush', async () => ppComments(postId)]);
  if (hasOAuth() && backendUp('reddit-oauth')) chain.push(['reddit-oauth', oauthComments]);
  for (const [, fn] of chain) {
    try {
      const comments = await fn();
      const links = [];
      for (const c of comments) links.push(...(c.body.match(LINK_RE) || []).filter(isStreamLink));
      const uniq = [...new Set(links)];
      cacheSet(key, { detail: JSON.stringify(uniq) });
      return uniq;
    } catch (e) { console.error('[pullpush] comments', postId, e.message); }
  }
  return [];
}

export async function runPullpush() {
  let found = 0, nw = 0;
  const nowS = Math.floor(Date.now() / 1000);
  const used = new Set();
  console.log('[pullpush] mode: arctic-shift -> pullpush' + (hasOAuth() ? ' -> reddit-oauth' : ''));
  for (const { sub, sport } of SUBS) {
    const { posts, backend } = await fetchPosts(sub);
    if (!posts.length) { console.log('[pullpush]', sub, 'no posts (all backends down?)'); continue; }
    used.add(backend);
    let fresh = 0;
    for (const p of posts) {
      const age = nowS - (p.created_utc || 0);
      if (age > SIX_H) continue;
      fresh++;
      const event = extractEvent(p.title || sub);
      const start = p.created_utc || nowS;
      upsertEvent({ name: event, sport, start, end: start + 3 * 3600 });
      const links = new Set((p.selftext || '').match(LINK_RE)?.filter(isStreamLink) || []);
      (await topCommentLinks(p.id)).forEach((l) => links.add(l));
      found += links.size;
      for (const url of links) {
        const type = /\.ts(\?|$)/i.test(url) ? 'ts' : 'hls';
        const { isNew } = upsertStream({ url, type, event, sport, resolution: parseRes(url) || parseRes(p.title), source: backend, event_start: start, event_end: start + 3 * 3600 });
        if (isNew) nw++;
      }
    }
    console.log('[pullpush]', sub, 'posts', posts.length, 'fresh(<6h)', fresh, 'via', backend);
  }
  logScraper('pullpush', found, nw, 0, [...used].join(',') || 'all-backends-down');
  return { found, nw, backends: [...used] };
}