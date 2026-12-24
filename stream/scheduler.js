// Scheduler: health every 30s, reddit archives every 10min, reddit OAuth every 5min, iptv daily, reaper hourly.
import { runHealth } from './health.js';
import { runReddit } from './crawler/reddit.js';
import { runPullpush } from './crawler/pullpush.js';
import { runIptv } from './crawler/iptv.js';
import { reapStale, stopAll } from './transmux.js';
import { db } from './db.js';

const timers = [];
let healthBusy = false;

async function healthTick() {
  if (healthBusy) return;
  healthBusy = true;
  try { await runHealth(200); } catch (e) { console.error('[sched] health', e.message); }
  finally { healthBusy = false; }
}

async function redditTick() {
  try { await runReddit(); } catch (e) { console.error('[sched] reddit', e.message); }
}

async function pullpushTick() {
  try { await runPullpush(); } catch (e) { console.error('[sched] pullpush', e.message); }
}

async function iptvTick() {
  try { await runIptv(); } catch (e) { console.error('[sched] iptv', e.message); }
}

function reaperTick() {
  try { reapStale(120000); } catch (e) { console.error('[sched] reaper', e.message); }
  // purge dead streams not seen for 7 days
  try {
    const cutoff = Math.floor(Date.now() / 1000) - 7 * 86400;
    db.query("UPDATE streams SET deleted=1 WHERE status='dead' AND last_checked>0 AND last_checked<? AND deleted=0").run(cutoff);
  } catch {}
}

export function startScheduler() {
  // initial runs (staggered)
  setTimeout(healthTick, 2000);
  setTimeout(redditTick, 5000);
  setTimeout(pullpushTick, 12000);
  setTimeout(iptvTick, 8000);

  timers.push(setInterval(healthTick, 30000));        // health: 30s
  timers.push(setInterval(redditTick, 300000));       // reddit OAuth: 5min
  timers.push(setInterval(pullpushTick, 600000));     // reddit archives: 10min
  timers.push(setInterval(iptvTick, 86400000));       // iptv: daily
  timers.push(setInterval(reaperTick, 3600000));      // reaper: hourly
  console.log('[sched] started: health 30s, reddit 5m, pullpush archives 10m, iptv daily, reaper hourly');
}

export function stopScheduler() { for (const t of timers) clearInterval(t); timers.length = 0; }