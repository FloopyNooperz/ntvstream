// Transmux: per-stream ffmpeg process re-muxing source (TS or HLS) to short fMP4 HLS segments.
// Output dir: stream/transmux/<id>/index.m3u8 + *.m4s segments, served by the proxy.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, createWriteStream, rmSync } from 'node:fs';
import { join } from 'node:path';
import { db } from './db.js';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const OUT_ROOT = join(import.meta.dir, 'transmux');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const running = new Map(); // id -> { proc, dir, startedAt }

function outDir(id) { return join(OUT_ROOT, String(id)); }

export function isRunning(id) {
  const r = running.get(id);
  return r && r.proc && !r.proc.killed;
}

export function ensureTransmux(id, url, type, headers = {}) {
  if (isRunning(id)) return running.get(id);
  const dir = outDir(id);
  mkdirSync(dir, { recursive: true });
  const args = [
    '-hide_banner', '-loglevel', 'error',
    '-fflags', '+genpts+discardcorrupt',
    '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
    '-user_agent', headers.ua || UA,
    ...(headers.referrer ? ['-headers', `Referer: ${headers.referrer}\r\n`] : []),
    '-i', url,
    '-c', 'copy',
    '-muxdelay', '0', '-muxpreload', '0',
    '-f', 'hls',
    '-hls_time', '3',
    '-hls_list_size', '6',
    '-hls_flags', 'program_date_time+delete_segments',
    '-hls_segment_filename', join(dir, 'seg_%d.ts'),
    join(dir, 'index.m3u8'),
  ];
  const proc = spawn(FFMPEG, args, { windowsHide: true });
  proc.on('close', (code) => {
    // mark stream dead-ish if ffmpeg exits unexpectedly
    if (running.get(id)?.proc === proc) running.delete(id);
  });
  // log ffmpeg stderr to a file for debugging
  try {
    const logStream = createWriteStream(join(dir, 'ffmpeg.log'));
    proc.stderr?.on('data', (d) => logStream.write(d));
    proc.on('close', () => logStream.end());
  } catch {}
  const rec = { proc, dir, startedAt: Date.now() };
  running.set(id, rec);
  db.query('UPDATE streams SET tier=COALESCE(tier,?) WHERE id=?').run('transmuxed', id);
  return rec;
}

export function stopTransmux(id) {
  const r = running.get(id);
  if (r) { try { r.proc.kill('SIGKILL'); } catch {} running.delete(id); }
}

export function stopAll() { for (const id of [...running.keys()]) stopTransmux(id); }

// Is the playlist ready to serve?
export function playlistReady(id) {
  const f = join(outDir(id), 'index.m3u8');
  if (!existsSync(f)) return false;
  try { return statSync(f).size > 0; } catch { return false; }
}

export function segPath(id, name) { return join(outDir(id), name); }
export function listSegs(id) {
  const dir = outDir(id);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.m4s') || f.endsWith('.ts'));
}

export function runningCount() { return running.size; }

// Reap transmux processes idle > N seconds with no recent segment writes,
// plus orphan dirs on disk (e.g. left over from a server restart).
export function reapStale(maxAgeMs = 120000) {
  const now = Date.now();
  for (const [id, r] of running) {
    const dir = r.dir;
    let newest = 0;
    try { for (const f of readdirSync(dir)) newest = Math.max(newest, statSync(join(dir, f)).mtimeMs); } catch {}
    if (now - newest > maxAgeMs) stopTransmux(id);
  }
  // sweep orphan dirs not in the running map
  try {
    for (const name of readdirSync(OUT_ROOT)) {
      if (running.has(name)) continue;
      const dir = join(OUT_ROOT, name);
      let newest = 0;
      try { for (const f of readdirSync(dir)) newest = Math.max(newest, statSync(join(dir, f)).mtimeMs); } catch {}
      if (now - newest > maxAgeMs) rmSync(dir, { recursive: true, force: true });
    }
  } catch {}
}