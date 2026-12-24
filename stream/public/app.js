// Frontend logic: events grid, source list, hls.js playback through the proxy.
const SPORTS = [
  { id: '', label: 'All' },
  { id: 'football', label: 'Football' },
  { id: 'basketball', label: 'Basketball' },
  { id: 'hockey', label: 'Hockey' },
  { id: 'soccer', label: 'Soccer' },
  { id: 'boxing', label: 'Boxing' },
  { id: 'mma', label: 'MMA' },
];

let hls = null;
let currentSport = '';

const $ = (s) => document.querySelector(s);
const eventsEl = $('#events');
const emptyEl = $('#empty');
const modal = $('#modal');
const video = $('#player');
const statusEl = $('#status');
const sourcesEl = $('#sources');

function buildTabs() {
  const el = $('#sports');
  el.innerHTML = '';
  for (const s of SPORTS) {
    const b = document.createElement('button');
    b.textContent = s.label;
    b.className = 'tab' + (s.id === currentSport ? ' active' : '');
    b.onclick = () => { currentSport = s.id; buildTabs(); loadEvents(); };
    el.appendChild(b);
  }
}

async function loadEvents() {
  const live = $('#liveOnly').checked ? '1' : '';
  const q = new URLSearchParams();
  if (currentSport) q.set('sport', currentSport);
  if (live) q.set('live', live);
  const r = await fetch('/api/events?' + q);
  const { events } = await r.json();
  renderEvents(events);
}

function renderEvents(events) {
  eventsEl.innerHTML = '';
  emptyEl.hidden = events.length > 0;
  for (const e of events) {
    const card = document.createElement('div');
    card.className = 'card' + (e.live ? ' live' : '');
    card.innerHTML = `
      <div class="card-title">${esc(e.name)}</div>
      <div class="card-meta">
        <span class="sport">${esc(e.sport || '?')}</span>
        <span class="counts">${e.live_streams || 0}/${e.streams} live</span>
        ${e.live ? '<span class="badge">LIVE</span>' : ''}
      </div>`;
    card.onclick = () => openEvent(e);
    eventsEl.appendChild(card);
  }
}

async function openEvent(e) {
  $('#modal-title').textContent = e.name;
  modal.hidden = false;
  statusEl.textContent = 'Loading sources…';
  sourcesEl.innerHTML = '';
  destroyPlayer();
  const q = new URLSearchParams({ event: e.name });
  const r = await fetch('/api/streams?' + q);
  const { streams } = await r.json();
  renderSources(streams);
  // auto-play first live source
  const first = streams.find((s) => s.status === 'live') || streams[0];
  if (first) playStream(first);
}

function renderSources(streams) {
  sourcesEl.innerHTML = '';
  if (!streams.length) { statusEl.textContent = 'No sources for this event.'; return; }
  statusEl.textContent = '';
  for (const s of streams) {
    const b = document.createElement('button');
    b.className = 'src' + (s.status === 'live' ? ' live' : '');
    const lat = s.latency_ms != null ? ` · ${s.latency_ms}ms` : '';
    b.innerHTML = `<span class="dot ${s.status}"></span> ${esc(s.source || s.type || 'source')}
      <span class="sub">${esc(s.status)}${lat}</span>`;
    b.onclick = () => playStream(s);
    sourcesEl.appendChild(b);
  }
}

async function playStream(s) {
  destroyPlayer();
  statusEl.textContent = 'Starting stream…';
  const r = await fetch('/api/click', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ streamId: s.id }),
  });
  const data = await r.json();
  if (data.error) { statusEl.textContent = data.error; return; }
  if (!window.Hls || !Hls.isSupported()) { video.src = data.playUrl; video.play(); return; }
  hls = new Hls({ lowLatencyMode: true, fragLoadingMaxRetry: 6, manifestLoadingMaxRetry: 8 });
  hls.loadSource(data.playUrl);
  hls.attachMedia(video);
  hls.on(Hls.Events.MANIFEST_PARSED, () => { statusEl.textContent = 'Playing · ' + (s.source || ''); video.play().catch(() => {}); });
  hls.on(Hls.Events.ERROR, (_ev, d) => {
    if (d.fatal) {
      // transmux may still be warming up; retry once after a delay
      statusEl.textContent = 'Stream warming up, retrying…';
      setTimeout(() => { if (hls) { hls.loadSource(data.playUrl); } }, 2500);
    }
  });
}

function destroyPlayer() {
  if (hls) { try { hls.destroy(); } catch {} hls = null; }
  video.removeAttribute('src'); video.load();
}

function esc(s) { return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

$('#modal-close').onclick = () => { modal.hidden = true; destroyPlayer(); };
modal.onclick = (e) => { if (e.target === modal) { modal.hidden = true; destroyPlayer(); } };
$('#liveOnly').onchange = loadEvents;

buildTabs();
loadEvents();
setInterval(loadEvents, 30000); // refresh liveness