# NTVSTREAM — clean local version

A no-ads, local reverse-engineering of [ntv.st/matches/raptor](https://ntv.st/matches/raptor) (NTVSTREAM live sports). Lists NFL ("American Football") and NBA ("Basketball") games with playable HLS streams and switchable sources. No klipy/ad SDKs, no tracking, no P2P.

## Run

Two processes (Node ≥ 18 for the main server, Bun for the discovery backend — `stream/db.js` imports `bun:sqlite`):

```powershell
# 1. stream-discovery backend (crawls iptv-org + live streams + reddit archives, ffmpeg transmux)
cd stream
bun server.js          # listens on :8787

# 2. main app server (serves UI, proxies ntv.st API + streams)
cd ..
node server.js          # listens on :4173
```

Open **http://localhost:4173/** in a browser.

## Architecture

| Piece | File | Role |
|---|---|---|
| Main server | `server.js` | Static UI + `/api/games` (ntv.st matches + discovery channels merged) + `/api/click` (start transmux) + `/api/resolve` (ntv embed → m3u8) + `/proxy?url=` (host allow-list + playlist rewrite) + `/live/{id}/...` (discovered stream proxy) |
| Stream discovery | `stream/server.js` | Crawls iptv-org playlist + live stream sources, stores in SQLite, exposes `/api/streams` (incl. `?crawler=1` filter for reddit-archive streams), runs ffmpeg transmux (`-c copy` → HLS segments), serves `/live/{id}/index.m3u8` + `.ts` segments |
| Reddit crawler | `stream/crawler/pullpush.js` | Polls 6 sports subreddits (NFLStreams, NHLStreams, nbastreams, soccerstreams, BoxingStreams, MMAStreams) every 10 min via Arctic Shift → PullPush → Reddit OAuth backend chain; extracts event names + stream links from posts/comments; stores backend-tagged sources in SQLite |
| Frontend | `index.html` + `css/nx-streams.css` + `js/nx-streams.js` | "Skinvelope Streams" UI: WebGL satin backdrop + film grain, sticky player, five bins (NFL / College Football / NBA / College Basketball / Channels) with thumbnails and latency/host labels, hls.js `<video>` playback inside the design's screen frame, auto-select first stream, same-stream warm-retry on cold transmux (502/503/504, 5× at 2.5s), auto-advance to next channel/source on fatal error; reddit-archive streams shown first as source chips with post-age badges (green <2h) and played inline (.m3u8 via hls.js/`/proxy`, .ts via discovery transmux, embed pages in an inline iframe under the player); sport filter bar above the bins browses all live streams by sport |
| Design assets | `assets/` | title-font.woff2, text-font.woff2, grain.png, satin.jpg (copied from the Skinvelope design; design folder itself is untouched) |
| Player lib | `vendor/hls.min.js` | Vendored hls.js 1.x (624 KB) |

## Data flow

1. **Games list**: main server fetches `https://ntv.st/api/get-matches?server=raptor&type=both`, filters to `American Football` + `Basketball` (NFL/NBA/CFB/CBB), and merges discovery channels from `:8787/api/streams` by tournament keyword (NFL games get NFL-named channels, NBA games get NBA/ESPN-named channels; 24/7 channel games get all ~300). Each source carries `name`, `resolution`, `latency`, `kind` (channel/embed), and `streamId` for channels. Reddit-archive crawler streams are fuzzy-matched to games by team tokens and prepended as `kind:"reddit"` sources with `ageSec`; unmatched rows are returned in a top-level `crawler` array. The frontend **also** fetches `/api/streams?crawler=1` directly (relative URL — Caddy routes it to discovery on the VPS) and re-runs the same matching client-side, so crawler streams appear even if the server-side merge is stale; unmatched rows are appended to the NFL/NBA/Channels bins. A sport filter bar (All / NFL / College Football / NBA / College Basketball / Hockey / Soccer / Boxing / MMA / Baseball / Channels) above the bins browses every live stream by sport.
2. **Playback (discovered stream)**: click source → `POST /api/click {streamId}` → stream backend starts ffmpeg transmux of the source m3u8 → returns `playUrl=/live/{id}/index.m3u8` → hls.js loads playlist → segments fetched via `/live/{id}/seg/seg_N.ts` (proxied from :8787).
3. **Playback (ntv embed)**: click source → `GET /api/resolve?slug=ppv-XXXXX-main` → fetches `https://streamer.st/embed/{slug}`, decodes klipy blob (base64 → JSON → `file` field = real m3u8) → returns `{m3u8}` → frontend loads `/proxy?url={m3u8}` → main server fetches playlist, rewrites segment/variant URLs back through `/proxy?url=`, enforces host allow-list.
4. **Playback (reddit stream)**: all inline, no new windows. `.ts` source → `POST /api/click {id}` → discovery transmux (`/live/{id}/index.m3u8`, warm-retry while ffmpeg spins up); `.m3u8` source → `GET /api/resolve?url=…` → plays via `/proxy?url=` if the host is on the allow-list, else direct; embed page (streamer.st/embed/…) → resolve for a static m3u8 first, otherwise the embed page loads in an inline iframe box under the player (klipy runtime shell has no static m3u8).

## Security

- **Host allow-list** on `/proxy`: only `ntv.st`, `streamer.st`, `wpnxiswpuyrfn.icu` allowed; everything else → 403. Discovered-stream hosts are reached only via the `:8787` discovery backend's own `/live/` serving.
- **HTTPS-only** for ntv.st API and streamer.st embeds.
- **No eval** of untrusted code; klipy blob decode is pure `JSON.parse` + base64.
- **No ads**: klipy ad SDK (zoneId 9785410, wpnxiswpuyrfn.icu), aclib.runPop, tracking pixels, P2P — all omitted.

## Sources

- **Discovered**: iptv-org GitHub playlist + live stream crawlers (~300 channels at time of build, e.g. NFL Network 1080p, ESPN/ESPN 2/ESPNU, NBA TV, SEC Network, ACC Network, Big Ten Network).
- **Reddit archives**: Arctic Shift (live data when up) → PullPush (stale, ~Oct 2026 cutoff) → Reddit OAuth (optional, needs `stream/.env` creds). Posts from NFLStreams, NHLStreams, nbastreams, soccerstreams, BoxingStreams, MMAStreams within the last 6h.
- **ntv.st embeds**: 247channel, nflnetwork-1 (per-game, from ntv.st API `sources[]`).

## VPS deploy

Target path: `/opt/ntvstream/`. Requirements: Node ≥ 18 (main server :4173), Bun (discovery :8787 — `stream/db.js` imports `bun:sqlite`), ffmpeg (transmux).

1. Upload everything except `skinvelope-design/`, root `skinvelope-streams-light.html`, `parse-out.txt`, `node_modules/`, and `stream/transmux/` contents (`streams.db*` optional — it rebuilds).
2. `cp .env.example stream/.env` and fill in `REDDIT_CLIENT_ID`/`REDDIT_CLIENT_SECRET` if you want the OAuth backend (optional; the crawler works without creds via Arctic Shift/PullPush).
3. Run both servers under pm2 (or systemd): `bun stream/server.js` (:8787) and `node server.js` (:4173). The crawler scheduler runs inside the :8787 process.
4. Update workflow: `git pull` + `pm2 restart all` — zero npm/bun dependencies, so pulls are pure code swaps.

## Notes

- Stream IDs on `:8787` shift when crawlers re-run; the main server refreshes its games cache from `/api/streams` every 60s in the background, so the UI always shows current IDs within a minute.
- `/api/games` never fetches upstream in the request path: a background timer (60s) refreshes an in-memory cache and the handler returns it instantly (<500ms, even on a cold start where it returns an empty-but-valid list; the frontend retries a few times while the cache warms). ntv.st aborts from the VPS IP on every request, so this is what keeps the endpoint fast there.
- ffmpeg transmux takes ~3-5s to start after first click; the frontend retries the same stream up to 5× at 2.5s intervals ("Warming …") on 502/503/504 before moving on, so a cold channel usually plays on the id you clicked.
- Channels are deduped by event name, keeping the lowest-latency live stream; if a channel's id goes stale, playback auto-advances to the next channel (up to 15 skips).
- ntv.st embed resolution (`/api/resolve`): the embed HTML is a klipy runtime shell — no static m3u8 in the page (verified: `found:[]` on `/embed/nfl-network`). The real stream URL is produced by the obfuscated klipy blob at runtime, so `/api/resolve` returns `m3u8:null` + the embed URL; primary playback path is discovered channels via ffmpeg transmux. As of Dec 23 the streamer.st embeds themselves are dead too (klipy shell loads, HLS manifest gone → `hls:networkError_manifestLoadError`), so crawler streams from `/api/streams` are the primary source and the embed iframe (rendered inside the player frame) is only a last resort; when every source is dead the player shows "No live source for this game".
- No live NFL/NBA game was airing at build time (Dec 22, 2026 evening); upcoming games (CFB asu-wash Dec 23, NFL hou-phi Dec 24) provide test targets before go-live.