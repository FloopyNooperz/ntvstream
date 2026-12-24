// NTVStream local — server.js
// Static frontend + ntv.st API proxy + iptv-org discovery merge + m3u8 resolve/proxy.
// Run: node server.js   (port 4173; needs stream-discovery bun app on :8787 for channels)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4173);
const NTV_API = process.env.NTV_API || "https://ntv.st/api/get-matches?server=raptor&type=both";
// discovery app: :8787 locally, :8788 on the VPS (set DISCOVERY=http://localhost:8788 there)
const DISCOVERY = process.env.DISCOVERY || "http://localhost:8787";
const ALLOWED_HOSTS = new Set(["streamer.st", "ntv.st", "wpnxiswpuyrfn.icu"]);
const LEAGUES = new Set(["American Football", "Basketball"]);
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

// tournament -> channel-name keywords for matching discovered iptv-org streams
const CHANNEL_KEYWORDS = {
  "NFL": ["nfl network", "nfl redzone", "cbs", "fox", "nbc", "abc", "espn", "tudn", "univision", "fox sports"],
  "College Football": ["espn", "fs1", "fox", "cbs", "sec network", "big ten", "acc network", "espnu", "abc", "tnt", "trutv", "fox sports", "cowboy channel"],
  "NBA": ["nba tv", "tnt", "espn", "abc", "league pass"],
  "College Basketball": ["espn", "fs1", "fox", "cbs", "btn", "big ten", "sec network", "acc", "espnu", "cbs sports"],
  "NBL": ["espn"],
  "24/7 channel": null, // null = match everything live
};

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json",
  ".m3u8": "application/vnd.apple.mpegurl", ".ts": "video/mp2t", ".m4s": "video/iso.segment",
  ".wasm": "application/wasm", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
};

function json(res, data, status = 200) {
  const body = JSON.stringify(data);
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(body);
}

async function fetchText(url, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { headers: { "user-agent": UA, referer: "https://ntv.st/" }, signal: ctrl.signal, redirect: "follow" });
    return { status: r.status, text: await r.text(), headers: r.headers };
  } finally { clearTimeout(t); }
}

function allowed(u) {
  try { return ALLOWED_HOSTS.has(new URL(u).hostname); } catch { return false; }
}

// ---- ntv.st matches, merged with discovery channels + reddit-archive crawler streams ----
// ntv.st aborts from the VPS IP on every request, so the request path NEVER touches it:
// a background timer refreshes gamesCache every 60s and /api/games serves the cache
// instantly (<500ms, even on a cold start where it returns an empty-but-valid list).
let gamesCache = null;
let refreshTimer = null;
let refreshing = false;

// 8s timeout, retry once; logs the URL on every failure so we can see which dependency is flaky.
async function fetchNtvText() {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const { status, text } = await fetchText(NTV_API, 8000);
      if (status === 200) return text;
      console.error(`[games] ${NTV_API} → status ${status} (attempt ${attempt}/2)`);
    } catch (e) {
      console.error(`[games] ${NTV_API} → ${e.name}: ${e.message} (attempt ${attempt}/2)`);
    }
  }
  return null;
}

// Background refresh: ntv.st (own 8s timeout, retry once) + discovery (3s max each).
// Updates gamesCache in memory; never blocks an HTTP request.
async function refreshGames() {
  if (refreshing) return;
  refreshing = true;
  try {
    const text = await fetchNtvText();
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch { console.error(`[games] ${NTV_API} → bad JSON`); } }
    if (!data) {
      // ntv unreachable: keep serving the last good payload, flagged degraded.
      if (gamesCache) gamesCache = { ...gamesCache, degraded: true, fetchedAt: Date.now() };
      else gamesCache = { games: [], channels: [], channelCount: 0, crawler: [], degraded: true, note: "ntv api unreachable, no cached games yet", fetchedAt: Date.now() };
      return;
    }
  const all = [...(data.live || []), ...(data.all || []), ...(data.nonLive || [])];
  const seen = new Set();
  const games = all.filter((m) => {
    if (!LEAGUES.has(m.category) || seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });

  // Discovery is optional: channels + crawler streams merge in when :8787/:8788 responds;
  // games render from the ntv list regardless. Both fetches run in parallel with a 3s
  // timeout max, so a hanging discovery app can't stack latency into the refresh.
  let channels = [], crawler = [];
  const [liveRes, crawlerRes] = await Promise.allSettled([
    fetch(DISCOVERY + "/api/streams?live=1", { signal: AbortSignal.timeout(3000) }).then((r) => r.ok ? r.json() : null),
    fetch(DISCOVERY + "/api/streams?crawler=1", { signal: AbortSignal.timeout(3000) }).then((r) => r.ok ? r.json() : null),
  ]);
  if (liveRes.status === "fulfilled") channels = liveRes.value?.streams || [];
  else console.error(`[games] ${DISCOVERY}/api/streams?live=1 → ${liveRes.reason?.name}: ${liveRes.reason?.message}`);
  if (crawlerRes.status === "fulfilled") crawler = crawlerRes.value?.streams || [];
  else console.error(`[games] ${DISCOVERY}/api/streams?crawler=1 → ${crawlerRes.reason?.name}: ${crawlerRes.reason?.message}`);

  const norm = (s) => String(s || "").toLowerCase().replace(/\s*\(\d+p?\)\s*/g, " ").replace(/\s*\[(?:geo-blocked|not 24\/7)\]\s*/gi, " ").trim();
  const STOP = new Set(["vs", "the", "game", "live", "hd", "sd", "4k", "stream", "watch", "nba", "nfl", "cfb", "mls", "ufc", "wwe", "fc", "tv"]);
  const toks = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));
  // fuzzy match: event "X vs Y" needs ≥1 shared significant token from each side of the matchup
  function matchCrawler(c, g) {
    const gt = new Set(toks(g.title));
    const halves = String(c.event || "").split(/\s+(?:vs\.?|v\.|at|@|-)\s+/i);
    if (halves.length < 2) return toks(c.event).some((t) => gt.has(t));
    return halves.every((h) => toks(h).some((t) => gt.has(t)));
  }
  const nowS = Math.floor(Date.now() / 1000);
  const usedUrls = new Set();
  const crawlerFor = (g) => crawler.filter((c) => {
    if (usedUrls.has(c.url)) return false;
    if (!matchCrawler(c, g)) return false;
    usedUrls.add(c.url);
    return true;
  }).map((c) => ({
    kind: "reddit", name: c.source + " · " + (() => { try { return new URL(c.url).host; } catch { return c.url; } })(),
    url: c.url, source: c.source, event: c.event, resolution: c.resolution || null,
    ageSec: c.event_start ? nowS - c.event_start : (c.created_at ? nowS - c.created_at : null),
  }));

  const out = games.map((m) => {
    const kws = CHANNEL_KEYWORDS[m.tournament] === undefined ? null : CHANNEL_KEYWORDS[m.tournament];
    const matched = kws === null ? channels : channels.filter((s) => {
      const ev = norm(s.event);
      return kws.some((k) => ev.includes(k));
    });
    matched.sort((a, b) => (a.latency_ms ?? 1e9) - (b.latency_ms ?? 1e9));
    const sources = [
      ...crawlerFor(m),  // reddit-archive streams first — these are the actual games
      ...matched.map((s) => ({
        kind: "channel", name: s.event, streamId: s.id,
        resolution: s.resolution, latency: s.latency_ms, source: "iptv-org",
      })),
      ...(m.sources || []).map((s) => ({
        kind: "embed", name: s.source, embedId: s.id, url: s.url, source: "ntv",
      })),
    ];
    return { id: m.id, title: m.title, category: m.category, tournament: m.tournament, date: m.date, ends: m.ends, live: m.live, status: m.status, sources };
  });
  out.sort((a, b) => (b.live ? 1 : 0) - (a.live ? 1 : 0) || (a.date || 0) - (b.date || 0));
  const unmatched = crawler.filter((c) => !usedUrls.has(c.url));
  gamesCache = { games: out, channels, channelCount: channels.length, crawler: unmatched, degraded: false, fetchedAt: Date.now() };
  console.error(`[games] refreshed: ${out.length} games, ${channels.length} channels, ${unmatched.length} unmatched crawler streams`);
  } finally { refreshing = false; }
}

// Request handler: returns the cache IMMEDIATELY — never fetches ntv.st or discovery here.
// Cold start (cache not populated yet) returns an empty-but-valid games list instantly;
// the frontend retries a few times while the background refresh warms up.
function apiGames() {
  if (!gamesCache) return { games: [], channels: [], channelCount: 0, crawler: [], degraded: true, note: "cache warming — retry in a few seconds", fetchedAt: Date.now() };
  return gamesCache;
}

// First refresh runs immediately at startup, then every 60s.
refreshGames();
refreshTimer = setInterval(refreshGames, 60000);

// ---- static m3u8 probe of a streamer.st/ntv.st embed ----
// Fresh AbortSignal.timeout(10000) per attempt, retry once, full body read (r.text()).
// On total failure: {resolved:false, embed:<url>} at HTTP 200 so the frontend iframes the
// embed directly — never a 500.
async function apiResolve(query) {
  const u = query.get("url");
  if (!u || !allowed(u)) return { error: "url not allowed" };
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await fetch(u, {
        headers: { "user-agent": UA, referer: "https://streamer.st/" },
        redirect: "follow",
        signal: AbortSignal.timeout(10000),
      });
      const text = await r.text(); // full body — the embed page is ~269KB
      const unescaped = text.replace(/\\\//g, "/");
      const m = unescaped.match(/https?:[^"'\s<>\\]+?\.m3u8[^"'\s<>\\]*/i);
      if (m) return { m3u8: m[0], resolved: true, embedUrl: u, status: r.status };
      return { m3u8: null, resolved: false, embed: u, embedUrl: u, status: r.status, note: "no static m3u8 in embed page (klipy runtime shell) — iframe the embed directly" };
    } catch (e) {
      console.error(`[resolve] ${u} → ${e.name}: ${e.message} (attempt ${attempt}/2)`);
    }
  }
  return { m3u8: null, resolved: false, embed: u, embedUrl: u, status: null, note: "resolve failed after 2 attempts — iframe the embed directly" };
}
// ---- proxy: raw passthrough + m3u8 playlist rewriting ----
// Ad/popup hosts that show up inside these streams' playlists and embeds: strip their
// segment lines so hls.js never fetches them (no pre/mid/post-roll, no popunder pixels).
const AD_LINE = /(adserver|adservice|adsystem|doubleclick|googlesyndication|popcash|popunder|popup|exoclick|vpaid|preroll|midroll|postroll|pubmatic|openx|criteo|taboola|outbrain|adnxs|rubicon|servedby|tracking|track\.[a-z0-9-]+\.|pixel\.[a-z0-9-]+\.|banner|coinhive|cryptoloot|coin-have)|\/ads?\//i;
async function proxyFetch(res, target) {
  if (!allowed(target)) { res.writeHead(403); return res.end("host not allowed"); }
  let r;
  try {
    r = await fetch(target, { headers: { "user-agent": UA, referer: "https://streamer.st/" }, redirect: "follow", signal: AbortSignal.timeout(20000) });
  } catch (e) { res.writeHead(502); return res.end("upstream error: " + e.message); }
  const ct = (r.headers.get("content-type") || "").toLowerCase();
  const buf = Buffer.from(await r.arrayBuffer());
  const isPlaylist = ct.includes("mpegurl") || buf.subarray(0, 64).toString().includes("#EXTM3U");
  if (isPlaylist) {
    const base = new URL(target);
    const rewritten = buf.toString("utf8").split("\n").map((line) => {
      const t = line.trim();
      if (!t || t.startsWith("#")) return line;
      if (AD_LINE.test(t)) return "";            // ad segment/pixel: drop the line entirely
      const abs = new URL(t, base).href;
      return "/proxy?url=" + encodeURIComponent(abs);
    }).join("\n");
    res.writeHead(200, { "content-type": MIME[".m3u8"], "access-control-allow-origin": "*", "cache-control": "no-cache" });
    return res.end(rewritten);
  }
  res.writeHead(r.status, {
    "content-type": ct || "application/octet-stream",
    "access-control-allow-origin": "*", "cache-control": "no-cache",
  });
  res.end(buf);
}

// ---- passthrough to discovery app (:8787) ----
async function discoveryPass(res, req, p) {
  const opts = { method: req.method, headers: { "user-agent": UA, "content-type": req.headers["content-type"] || "application/json" }, redirect: "follow" };
  if (req.method === "POST") opts.body = await new Promise((resolve) => { let d = ""; req.on("data", (c) => d += c); req.on("end", () => resolve(d)); });
  let r;
  try { r = await fetch(DISCOVERY + p, opts); } catch { res.writeHead(502); return res.end("discovery app offline (start stream/ on :8787)"); }
  const buf = Buffer.from(await r.arrayBuffer());
  const ct = r.headers.get("content-type") || "application/octet-stream";
  res.writeHead(r.status, { "content-type": ct, "access-control-allow-origin": "*", "cache-control": "no-cache" });
  res.end(buf);
}

// ---- static files ----
function serveStatic(res, pathname) {
  let rel = pathname === "/" ? "/index.html" : decodeURIComponent(pathname);
  const f = path.join(ROOT, rel);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end("not found"); }
  const ext = path.extname(f).toLowerCase();
  res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream", "cache-control": "no-store" });
  fs.createReadStream(f).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const p = url.pathname;
  try {
    if (p === "/api/games") {
      return json(res, apiGames());   // instant: cache only, no upstream fetch in the request path
    }
    if (p === "/api/resolve") {
      const data = await apiResolve(url.searchParams);
      return json(res, data);
    }
    if (p === "/proxy") return await proxyFetch(res, url.searchParams.get("url") || "");
    if (p === "/api/streams" || p === "/api/click" || p.startsWith("/live/")) return await discoveryPass(res, req, p + url.search);
    return serveStatic(res, p);
  } catch (e) {
    console.error("[server]", e);
    return json(res, { error: e.message }, 500);
  }
});

server.listen(PORT, () => console.log(`[ntvstream] http://localhost:${PORT}`));