// Skinvelope Streams — design script (from skinvelope-design/skinvelope-streams-light.html).
// Changes vs. the design file:
//  1. show() gained a video branch: our streams play through hls.js on a <video>
//     (the design's iframe/canvas paths are kept for embed/image streams).
//  2. The placeholder data at the bottom is replaced with our real bins and streams,
//     loaded from /api/games (server.js) + /api/streams?crawler=1 (discovery, direct),
//     with the old page's source-switching logic.
//  3. Crawler (reddit-archive) streams are matched to games client-side and play INLINE:
//     .ts → discovery transmux (/live/:id), .m3u8 → hls.js direct or via /proxy,
//     embed pages → iframe INSIDE the player frame (one player region, source chips switch).
//  4. A sport filter bar above the list browses every live stream by sport.
(function () {
  "use strict";
  const ICON = { play: '<path d="M5 2.500v13l11-6.500z"/>', pause: '<path d="M4 3h3.500v12H4zM10.500 3H14v12h-3.500z"/>', full: '<path d="M2 2h5v1.500H3.500V7H2zM11 2h5v5h-1.500V3.500H11zM2 11h1.500v3.500H7V16H2zM14.500 11H16v5h-5v-1.500h3.500z"/>', next: '<path d="M3 3l8 6-8 6zM13 3h2v12h-2z"/>' };
  const icon = n => '<svg viewBox="0 0 18 18" aria-hidden="true">' + ICON[n] + "</svg>";
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }

  /* Placeholder pictures, drawn in code. Not used once a stream has a real "image" or "embed". */
  function rand(seed) { return () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  const rgb = h => h[0] === "r" ? h.match(/\d+/g).map(Number) : [1, 3, 5].map(i => parseInt(h.substr(i, 2), 16));
  const mix = (a, b, k) => { a = rgb(a); b = rgb(b); return "rgb(" + a.map((v, i) => Math.round(v + (b[i] - v) * k)) + ")"; };
  function wave(x, seed, oct) { // smooth value noise
    let y = 0, amp = .5, f = 1;
    for (let o = 0; o < oct; o++) {
      const p = x * f + seed * 17.3 + o * 9.1, i = Math.floor(p), t = p - i, s = t * t * (3 - 2 * t);
      const h = n => { const v = Math.sin(n * 127.1 + seed * 3.7) * 43758.5453; return v - Math.floor(v); };
      y += (h(i) * (1 - s) + h(i + 1) * s) * amp; amp *= .5; f *= 2.1;
    }
    return y;
  }
  const HUE = { violet: ["#10011f", "#6638a6", "#cbaef2"], rose: ["#17021f", "#7c2f78", "#f0b6da"], indigo: ["#08041c", "#39379c", "#b5bdf6"], deep: ["#0c0118", "#4a2280", "#b89ae0"] };
  const EXTRA = {
    silk(g, w, h, hue, r, t, seed) {
      const W = 240, H = 135, c = document.createElement("canvas"); c.width = W; c.height = H; const x = c.getContext("2d"), d = x.createImageData(W, H), [a, b, l] = hue.map(rgb);
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
        const u = i / W, v = j / H, f = Math.sin((u * 1.1 + v * .8) * 8 + seed + Math.sin(v * 4 + u * 2 + t * .15) * 1.500 + Math.sin(u * 5 - v * 3 + seed) * .9), k = Math.pow(.5 + .5 * f, 1.800), p = (j * W + i) * 4;
        for (let q = 0; q < 3; q++) d.data[p + q] = k < .6 ? a[q] + (b[q] - a[q]) * k / .6 : b[q] + (l[q] - b[q]) * (k - .6) / .4 * .75;
        d.data[p + 3] = 255;
      }
      x.putImageData(d, 0, 0); g.imageSmoothingQuality = "high"; g.drawImage(c, 0, 0, w, h);
    },
    stage(g, w, h, [dark, mid, light], r, t, seed, grad) {
      g.fillStyle = grad(0, 0, 0, h, [0, dark], [.8, mix(dark, mid, .55)], [1, dark]); g.fillRect(0, 0, w, h);
      g.globalCompositeOperation = "lighter";
      for (let i = 0; i < 6; i++) { const x = w * (.1 + i * .16), e = w * (.5 + (i - 2.500) * -.09) + Math.sin(t * .5 + i * 1.300) * w * .08, s = w * .075; g.fillStyle = grad(x, 0, e, h * .85, [0, "rgba(" + rgb(light) + ",.42)"], [1, "rgba(" + rgb(mid) + ",.03)"]); g.beginPath(); g.moveTo(x - w * .004, 0); g.lineTo(x + w * .004, 0); g.lineTo(e + s, h * .85); g.lineTo(e - s, h * .85); g.fill(); }
      g.globalCompositeOperation = "source-over"; g.fillStyle = dark;
      const px = w * .5, py = h * .74; g.beginPath(); g.arc(px, py - h * .27, h * .033, 0, 7); g.fill(); g.beginPath(); g.moveTo(px - h * .06, py - h * .21); g.quadraticCurveTo(px, py - h * .25, px + h * .06, py - h * .21); g.lineTo(px + h * .045, py + h * .1); g.lineTo(px - h * .045, py + h * .1); g.fill();
      for (let q = 0; q < 2; q++) for (let i = 0; i < 24; i++) { const x = (i + r() * .7) / 23 * w, s = h * (.035 + q * .018), y = h * (.86 + q * .07) + r() * h * .03 + Math.sin(t * 2 + i) * h * .004; g.beginPath(); g.arc(x, y, s, 0, 7); g.rect(x - s * 1.700, y + s * 1.200, s * 3.400, h); g.fill(); }
    },
    mic(g, w, h, [dark, mid, light], r, t, seed, grad) {
      g.fillStyle = grad(0, 0, w, h, [0, mix(dark, mid, .5)], [1, dark]); g.fillRect(0, 0, w, h);
      const q = g.createRadialGradient(w * .62, h * .4, 0, w * .62, h * .4, h * .7); q.addColorStop(0, "rgba(" + rgb(light) + ",.55)"); q.addColorStop(1, "rgba(" + rgb(light) + ",0)"); g.fillStyle = q; g.fillRect(0, 0, w, h);
      g.save(); g.translate(w * .5, h * .44); g.rotate(-.35); const m = h * .11; g.fillStyle = g.strokeStyle = dark; g.beginPath(); g.roundRect(-m, -m * 2.200, m * 2, m * 3.700, m); g.fill();
      g.strokeStyle = "rgba(" + rgb(light) + ",.35)"; g.lineWidth = h * .005; for (let i = 0; i < 5; i++) { g.beginPath(); g.moveTo(-m * .75, -m * (1.300 - i * .42)); g.lineTo(m * .75, -m * (1.300 - i * .42)); g.stroke(); }
      g.strokeStyle = dark; g.lineWidth = h * .02; g.beginPath(); g.arc(0, 0, m * 1.550, .15, Math.PI - .15); g.stroke(); g.restore();
      g.lineWidth = h * .026; g.beginPath(); g.moveTo(w * .53, h * .6); g.lineTo(w * .4, h * .78); g.lineTo(w * .3, h * 1.050); g.stroke();
    },
    track(g, w, h, [dark, mid, light], r, t, seed, grad) {
      const vx = w * .58, vy = h * .46; g.fillStyle = grad(0, 0, 0, vy, [0, dark], [1, mix(dark, mid, .9)]); g.fillRect(0, 0, w, h); g.fillStyle = dark; g.fillRect(0, vy, w, h);
      for (let x = 0; x < w; ) { const b = w * (.015 + r() * .04), y = h * (.05 + r() * .16); g.fillRect(x, vy - y, b, y + 1); x += b + w * r() * .012; }
      g.globalCompositeOperation = "lighter"; g.lineCap = "round";
      for (let i = 0; i < 26; i++) { const e = (r() * 2 - .8) * w, lit = r() > .5, cx = vx + (e - vx) * .25; g.strokeStyle = grad(0, vy, 0, h, [0, "rgba(" + rgb(lit ? light : mid) + ",.9)"], [1, "rgba(" + rgb(lit ? light : mid) + "," + (.15 + .15 * Math.sin(t * 1.500 + i)) + ")"]); g.lineWidth = h * (.002 + r() * .006); g.beginPath(); g.moveTo(vx + (e - vx) * .01, vy + 2); g.quadraticCurveTo(cx, h * .62, e, h * 1.050); g.stroke(); }
      g.globalCompositeOperation = "source-over";
    },
    court(g, w, h, [dark, mid, light], r, t, seed, grad) {
      g.fillStyle = dark; g.fillRect(0, 0, w, h); const y0 = h * .4, P = (u, v) => { const k = .42 + v * 1.050; return [w * .5 + (u - .5) * w * k * 1.150, y0 + (h * .68) * v * (.5 + v * .5)]; };
      const poly = (...p) => { g.beginPath(); p.forEach((q, i) => g[i ? "lineTo" : "moveTo"](...P(...q))); g.closePath(); };
      g.fillStyle = grad(0, y0, 0, h, [0, mix(dark, mid, .55)], [1, mid]); poly([0, 0], [1, 0], [1, 1], [0, 1]); g.fill();
      g.strokeStyle = "rgba(" + rgb(light) + ",.75)"; g.lineWidth = h * .006; poly([.04, .04], [.96, .04], [.96, .97], [.04, .97]); g.stroke(); poly([.36, .04], [.64, .04], [.64, .4], [.36, .4]); g.stroke();
      const [ex, ey] = P(.5, .4), rx = P(.64, .4)[0] - ex; g.beginPath(); g.ellipse(ex, ey, rx, rx * .3, 0, 0, 7); g.stroke();
      g.strokeStyle = light; g.lineWidth = h * .008; g.strokeRect(w * .44, h * .12, w * .12, h * .14); g.beginPath(); g.ellipse(w * .5, h * .265, w * .022, h * .012, 0, 0, 7); g.stroke(); g.beginPath(); g.moveTo(w * .5, h * .27); g.lineTo(w * .5, y0); g.globalAlpha = .3; g.stroke(); g.globalAlpha = 1;
      const q = g.createRadialGradient(w * .5, h * .6, 0, w * .5, h * .6, w * .5); q.addColorStop(0, "rgba(" + rgb(light) + ",.22)"); q.addColorStop(1, "rgba(" + rgb(dark) + ",.75)"); g.fillStyle = q; g.fillRect(0, 0, w, h);
    }
  };
  let grain;
  function drawScene(c, film, t) {
    const g = c.getContext("2d"), w = c.width, h = c.height, [dark, mid, light] = film.hue, r = rand(film.seed);
    const grad = (x0, y0, x1, y1, ...s) => { const q = g.createLinearGradient(x0, y0, x1, y1); s.forEach(([k, v]) => q.addColorStop(k, v)); return q; };
    if (EXTRA[film.kind]) EXTRA[film.kind](g, w, h, film.hue, r, t, film.seed, grad);
    else if (film.kind === "room") {
      g.fillStyle = grad(0, 0, w, h, [0, mix(dark, mid, .75)], [1, dark]); g.fillRect(0, 0, w, h);
      const floor = h * .76, wx = w * (.12 + r() * .08), ww = w * .24, drift = t * w * .0012;
      g.fillStyle = grad(0, floor, 0, h, [0, mix(dark, mid, .45)], [1, dark]); g.fillRect(0, floor, w, h);
      g.fillStyle = grad(0, h * .14, 0, floor, [0, mix(mid, light, .55)], [1, light]); g.fillRect(wx, h * .14, ww, floor - h * .14);
      g.save(); g.beginPath(); g.rect(wx, h * .14, ww, floor - h * .14); g.clip();
      for (let i = 0; i < 2; i++) { g.fillStyle = mix(light, mid, .4 + i * .4); g.beginPath(); g.moveTo(0, h); for (let x = wx; x <= wx + ww; x += 3) g.lineTo(x, h * (.62 + i * .06) - wave(x / w * 9, film.seed + i, 4) * h * .2); g.lineTo(w, h); g.fill(); }
      g.restore();
      g.fillStyle = dark; g.fillRect(wx + ww * .62, h * .14, w * .005, floor - h * .14);
      const beam = (x, a) => { g.fillStyle = grad(x, 0, x + w * .3, 0, [0, "rgba(" + rgb(light) + "," + a + ")"], [1, "rgba(" + rgb(light) + ",0)"]); g.beginPath(); g.moveTo(x, h * .2); g.lineTo(x + w * .2, h * .3); g.lineTo(x + w * .2, floor); g.lineTo(x, floor); g.fill(); };
      beam(w * .52 + drift, .32); 
      g.fillStyle = grad(0, floor, 0, h, [0, "rgba(" + rgb(light) + ",.3)"], [1, "rgba(" + rgb(light) + ",0)"]);
      g.beginPath(); g.moveTo(wx, floor); g.lineTo(wx + ww, floor); g.lineTo(wx + ww * 1.9, h); g.lineTo(wx + ww * .5, h); g.fill();
      g.fillStyle = dark; g.fillRect(w * .57, floor - h * .1, w * .25, h * .022); g.fillRect(w * .59, floor - h * .08, w * .006, h * .14); g.fillRect(w * .795, floor - h * .08, w * .006, h * .14);
    } else {
      const hz = film.kind === "water" ? h * .56 : h;
      g.fillStyle = grad(0, 0, 0, film.kind === "water" ? hz : h * .75, [0, mix(dark, mid, .5)], [.6, mid], [1, mix(mid, light, .75)]); g.fillRect(0, 0, w, h);
      const sx = w * (.62 + r() * .16), sy = h * (film.kind === "water" ? .42 : .36), sr = h * .55, q = g.createRadialGradient(sx, sy, 0, sx, sy, sr);
      q.addColorStop(0, "rgba(" + rgb(light) + ",.6)"); q.addColorStop(1, "rgba(" + rgb(light) + ",0)"); g.fillStyle = q; g.fillRect(0, 0, w, h);
      const n = film.kind === "water" ? 3 : 5;
      for (let i = 0; i < n; i++) {
        const k = (i + 1) / n, base = film.kind === "water" ? hz : h * (.5 + k * .42), amp = film.kind === "water" ? h * (.34 - i * .09) : h * (film.kind === "forest" ? .2 : .52 - k * .16);
        const off = t * .004 * k, scale = film.kind === "forest" ? 2 : 2.4 + i * .5, col = mix(mix(mid, light, .35), dark, Math.pow(k, .7));
        const top = x => base - Math.pow(wave(x / w * scale + off, film.seed + i * 5, 6), 1.5) * amp;
        g.fillStyle = grad(0, base - amp * .6, 0, base + h * .12, [0, col], [1, film.kind === "water" ? col : mix(mid, dark, k * .8)]);
        g.beginPath(); g.moveTo(0, h); for (let x = 0; x <= w + 2; x += 2) g.lineTo(x, top(x)); g.lineTo(w, h); g.fill();
        if (film.kind === "forest") {
          g.fillStyle = col; const step = w * (.012 + k * .02);
          for (let x = -step, j = 0; x < w + step * 2; x += step * (.55 + r() * .8), j++) {
            const th = h * (.1 + k * .3) * (.6 + r() * .6), y = top(x) + h * .05, bw = th * .17;
            for (let b = 0; b < 7; b++) { const yy = y - th + th * b / 7.500, half = bw * (b + 1.300) / 7.500; g.beginPath(); g.moveTo(x, yy - th * .04); g.lineTo(x + half, yy + th * .19); g.lineTo(x - half, yy + th * .19); g.fill(); }
            g.fillRect(x - th * .008, y - th * .1, th * .016, th * .3);
          }
          g.fillStyle = grad(0, base - h * .16, 0, base + h * .1, [0, "rgba(" + rgb(light) + ",0)"], [1, "rgba(" + rgb(light) + "," + (.3 * (1 - k)) + ")"]); g.fillRect(0, 0, w, h);
        }
      }
      if (film.kind === "water") {
        g.save(); g.beginPath(); g.rect(0, hz, w, h - hz); g.clip(); g.translate(0, hz * 2); g.scale(1, -1); g.globalAlpha = 1; g.drawImage(c, 0, 0, w, hz, 0, 0, w, hz); g.restore();
        g.fillStyle = grad(0, hz, 0, h, [0, "rgba(11,0,22,.25)"], [1, "rgba(11,0,22,.88)"]); g.fillRect(0, hz, w, h - hz);
        for (let i = 0; i < 90; i++) { const d = Math.pow(r(), 1.6), y = hz + d * (h - hz), ln = w * (.02 + r() * .1) * (.4 + d), x = (r() * w * 1.2 + t * 4 * (.3 + d)) % (w * 1.2) - w * .1; g.fillStyle = "rgba(" + rgb(light) + "," + (.05 + r() * .09) + ")"; g.fillRect(x, y, ln, Math.max(1, h * .0016)); }
      }
    }
    if (!grain) { grain = document.createElement("canvas"); grain.width = grain.height = 128; const x = grain.getContext("2d"), d = x.createImageData(128, 128), rr = rand(1); for (let i = 0; i < d.data.length; i += 4) { d.data[i] = d.data[i + 1] = d.data[i + 2] = rr() * 255; d.data[i + 3] = 13; } x.putImageData(d, 0, 0); }
    const gf = Math.floor(t * 12), gx = gf * 53 % 128, gy = gf * 89 % 128;
    g.save(); g.translate(-gx, -gy); g.fillStyle = g.createPattern(grain, "repeat"); g.fillRect(0, 0, w + 128, h + 128); g.restore();
  }
  function still(art, w, h) { const c = document.createElement("canvas"); c.width = w; c.height = h; c.setAttribute("aria-hidden", "true"); drawScene(c, art, 0); return c; }

  const BLANK = { kind: "silk", seed: 1, hue: HUE.violet };
  function picture(s, w, h) {
    let art;
    if (s.image) { art = el("img"); art.src = s.image; art.alt = ""; art.loading = "lazy"; }
    else art = still(s.art || BLANK, w, h);
    // league icon overlay: white glyph + outer glow on top of the (unchanged) placeholder art
    // unmapped sports (news, music, …) fall back to the generic tv glyph for channels
    const ic = leagueIcon(s.sport) || (s.kind === "channel" ? leagueIcon("channels") : null);
    if (!ic) return art;
    const wrap = el("div", "nx-picwrap");
    wrap.append(art, ic);
    return wrap;
  }

  /* League icons for placeholder thumbnails: white glyphs with an outer glow, overlaid
     on the drawn canvas art. Sport slugs come from the bins (games use tournament slugs,
     crawler/iptv rows use sport tags). */
  const LEAGUE_SVG = {
    // American football: pointed ellipse + laces
    ball: '<ellipse cx="12" cy="12" rx="9.5" ry="6" transform="rotate(-18 12 12)"/><path d="M9.2 14.6l5.6-3.2M10.6 15.4l.7-1.2M12 14.5l.7-1.2M13.4 13.6l.7-1.2"/>',
    // basketball: circle + seams
    hoop: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18M3 12h18M5.6 5.6c2.9 2.9 2.9 9.9 0 12.8M18.4 5.6c-2.9 2.9-2.9 9.9 0 12.8"/>',
    // hockey: puck
    puck: '<ellipse cx="12" cy="8.5" rx="7" ry="3"/><path d="M5 8.5v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>',
    // soccer: ball + center pentagon
    soccer: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5l3.8 2.8-1.5 4.5h-4.6L8.2 10.3z"/><path d="M12 3v4.5M20.6 9.8l-4.8.5M17.4 20.2l-3.1-5.4M6.6 20.2l3.1-5.4M3.4 9.8l4.8.5"/>',
    // boxing: glove
    glove: '<path d="M7 4.5h6.5a4.5 4.5 0 0 1 4.5 4.5v2a4.5 4.5 0 0 1-4.5 4.5H9.5A4.5 4.5 0 0 1 5 11V9a4.5 4.5 0 0 1 2-3.9z"/><path d="M5 10H4a2 2 0 0 0-2 2v1a2 2 0 0 0 2 2h1M8 15.5V18a1.5 1.5 0 0 0 1.5 1.5h5A1.5 1.5 0 0 0 16 18v-2.5"/>',
    // mma: octagon
    octa: '<path d="M8.5 3h7L21 8.5v7L15.5 21h-7L3 15.5v-7z"/>',
    // baseball: circle + stitch arcs
    baseball: '<circle cx="12" cy="12" r="9"/><path d="M5.8 5.8c2.6 2.6 2.6 9.8 0 12.4M18.2 5.8c-2.6 2.6-2.6 9.8 0 12.4"/>',
    // channels: tv set
    tv: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8.5 3l3.5 4 3.5-4"/>',
  };
  const LEAGUE_STAR = '<path d="M20 1.2l.85 1.75 1.95.28-1.4 1.37.33 1.93L20 5.62l-1.73.91.33-1.93-1.4-1.37 1.95-.28z"/>';
  const LEAGUE_FOR = {
    nfl: "ball", football: "ball", "college-football": "ball",
    nba: "hoop", basketball: "hoop", "college-basketball": "hoop",
    hockey: "puck", soccer: "soccer", boxing: "glove", mma: "octa", baseball: "baseball", channels: "tv",
  };
  const LEAGUE_STARRED = new Set(["college-football", "college-basketball"]);
  function leagueIcon(sport) {
    const key = LEAGUE_FOR[String(sport || "").toLowerCase()];
    if (!key) return null;
    const d = el("span", "nx-league"); d.setAttribute("aria-hidden", "true");
    d.innerHTML = '<svg viewBox="0 0 24 24">' + LEAGUE_SVG[key] + (LEAGUE_STARRED.has(String(sport).toLowerCase()) ? LEAGUE_STAR : "") + "</svg>";
    return d;
  }

  /* Moving background: dark satin with drifting highlights and film grain. Tune it here. */
  const SITE = "Skinvelope Streams";
  const MOTION = { drift: 1, glow: 1, grain: .034, grainRate: 12 };   // speed, highlight strength, grain strength, grain changes per second
  const FRAG = `precision highp float;
    uniform vec2 size; uniform float t, frame, glow, grain;
    float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
    float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
      return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
    void main() {
      vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) / max(size.x, size.y * .8);
      vec2 w = p + .16 * vec2(sin(p.y * 4. + t * .21), cos(p.x * 3.4 - t * .17));
      float f = sin((w.x * 1.1 + w.y * .9) * 7. + 1. + sin(w.y * 4. + w.x * 2. + t * .13) * 1.4 + sin(w.x * 5. - w.y * 3. - t * .19) * .9);
      float fold = pow(.5 + .5 * f, 3.);
      float light = smoothstep(.22, .82, noise(p * 2.3 + vec2(t * .055, -t * .04)));   // where the bright spots are
      vec3 c = mix(vec3(.018, 0., .036), vec3(.105, .02, .185), fold * (.2 + 1.05 * light) * glow);
      vec2 g = floor(gl_FragCoord.xy) + frame * vec2(37., 71.);
      c += (hash(g) + hash(g + 191.7) - 1.) * grain * vec3(1., .92, 1.08);
      gl_FragColor = vec4(c, 1.);
    }`;
  function backdrop() {
    const box = el("div", "nx-back"), c = el("canvas"); box.append(c); box.setAttribute("aria-hidden", "true");
    const gl = c.getContext("webgl", { alpha: false, antialias: false, powerPreference: "low-power" });
    if (!gl) return el("div");                               // no WebGL: the still texture in the CSS shows instead
    const prog = gl.createProgram();
    [[gl.VERTEX_SHADER, "attribute vec2 a; void main() { gl_Position = vec4(a, 0., 1.); }"], [gl.FRAGMENT_SHADER, FRAG]].forEach(([type, src]) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(prog, s); });
    gl.linkProgram(prog); if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return el("div");
    gl.useProgram(prog); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(prog, "a"); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    const u = n => gl.getUniformLocation(prog, n), at = { size: u("size"), t: u("t"), frame: u("frame"), glow: u("glow"), grain: u("grain") };
    const calm = matchMedia("(prefers-reduced-motion: reduce)"); let last = -1e9, clock = 40, w = 0, h = 0, stopped = false, born = false;
    c.addEventListener("webglcontextlost", () => { stopped = true; box.remove(); });
    (function loop(now) {
      if (stopped || (born && !c.isConnected)) { const x = gl.getExtension("WEBGL_lose_context"); if (!stopped && x) x.loseContext(); return; }
      requestAnimationFrame(loop);
      if (!c.isConnected || now === undefined) return; born = true;
      const resized = c.clientWidth !== w || c.clientHeight !== h;
      if (now - last < 32 || (calm.matches && !resized && last > 0)) return;       // 30 frames a second; a single still if motion is turned off
      const r = c.getBoundingClientRect(); if (!resized && (r.bottom < 0 || r.top > innerHeight)) return;
      if (resized) { w = c.clientWidth; h = c.clientHeight; c.width = w; c.height = h; gl.viewport(0, 0, w, h); }
      if (last > 0) clock += Math.min(now - last, 100) / 1000 * MOTION.drift; last = now;
      gl.uniform2f(at.size, w, h); gl.uniform1f(at.t, clock); gl.uniform1f(at.frame, Math.floor(now / 1000 * MOTION.grainRate) % 97);
      gl.uniform1f(at.glow, MOTION.glow); gl.uniform1f(at.grain, MOTION.grain); gl.drawArrays(gl.TRIANGLES, 0, 3);
    })();
    return box;
  }
  /*
    NxStreams.mount(container, bins)
    bins:    [{ name, streams: [...] }]  your site's own bins, in the order to show them
    stream:  { id, title, by, image, embed }   ids must be unique
             image = thumbnail address, embed = https address of the stream's player
    The container sends an "nx-select" event and an "nx-follow" event, both carrying the stream.
  */
  function mount(root, bins) {
    const all = bins.flatMap(b => b.streams), stage = el("div", "nx-stage"), list = el("div", "nx-list"), followed = new Set();
    let raf = 0;
    const tell = (name, detail) => root.dispatchEvent(new CustomEvent(name, { detail, bubbles: true }));

    function show(s) {
      cancelAnimationFrame(raf);
      const screen = el("div", "nx-screen");
      if (s.embed && /^https:\/\//.test(s.embed)) {
        const f = el("iframe"); f.src = s.embed; f.title = s.title; f.allow = "autoplay; fullscreen; picture-in-picture"; f.allowFullscreen = true;
        // sandbox: no allow-popups / allow-top-navigation → the embed's popunder scripts
        // (klipy/popcash window.open + top.location hijacks) fire into a wall, no new tabs.
        f.sandbox = "allow-scripts allow-same-origin allow-forms allow-presentation allow-orientation-lock";
        screen.append(f);
      } else if (s.video) {
        // Our addition: real m3u8 playback on a <video> (hls.js attached by the page's controller).
        const v = el("video"); v.playsInline = true; v.muted = true; v.setAttribute("playsinline", "");
        const ctl = el("div", "nx-ctl"), pp = el("button"), live = el("span", "nx-live"), full = el("button");
        pp.type = full.type = "button"; pp.innerHTML = icon("play"); pp.setAttribute("aria-label", "Play");
        full.innerHTML = icon("full"); full.setAttribute("aria-label", "Full screen");
        live.textContent = "Live";
        const paint = () => { pp.innerHTML = icon(v.paused ? "play" : "pause"); pp.setAttribute("aria-label", v.paused ? "Play" : "Pause"); live.textContent = v.paused ? "Paused" : "Live"; live.dataset.paused = v.paused; };
        v.addEventListener("play", paint); v.addEventListener("pause", paint);
        pp.onclick = () => { if (v.paused) v.play().catch(() => {}); else v.pause(); };
        full.onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else if (screen.requestFullscreen) screen.requestFullscreen(); };
        ctl.append(pp, live, full); screen.append(v, ctl); paint();
      } else {
        const pic = picture(s, 1280, 720), ctl = el("div", "nx-ctl"), pp = el("button"), live = el("span", "nx-live"), full = el("button");
        const still = matchMedia("(prefers-reduced-motion: reduce)").matches, from = performance.now(); let on = !still, last = 0;
        const paint = () => { pp.innerHTML = icon(on ? "pause" : "play"); pp.setAttribute("aria-label", on ? "Pause" : "Play"); live.textContent = on ? "Live" : "Paused"; live.dataset.paused = !on; };
        const tick = now => { if (!screen.isConnected) return; if (now - last > 40 && pic.tagName === "CANVAS") { last = now; drawScene(pic, s.art || BLANK, (now - from) / 1000); } raf = requestAnimationFrame(tick); };
        const run = () => { cancelAnimationFrame(raf); if (on) raf = requestAnimationFrame(tick); paint(); };
        pp.type = full.type = "button"; full.innerHTML = icon("full"); full.setAttribute("aria-label", "Full screen");
        pp.onclick = () => { on = !on; run(); };
        full.onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else if (screen.requestFullscreen) screen.requestFullscreen(); };
        ctl.append(pp, live, full); screen.append(pic, ctl); run();
      }
      const now = el("div", "nx-now"), text = el("div"), follow = el("button", "nx-follow"); follow.type = "button";
      const mark = () => { const f = followed.has(s.id); follow.textContent = f ? "Following" : "Follow"; follow.setAttribute("aria-pressed", f); };
      follow.onclick = () => { if (!followed.delete(s.id)) followed.add(s.id); mark(); tell("nx-follow", { stream: s, following: followed.has(s.id) }); };
      mark(); text.append(el("h2", "", s.title), el("p", "nx-by", s.by)); now.append(text, follow);
      stage.replaceChildren(screen, now);
      list.querySelectorAll(".nx-row").forEach(r => r.setAttribute("aria-pressed", r.dataset.id === String(s.id)));
    }

    bins.forEach(b => {
      const bin = el("section", "nx-bin"), ul = el("ul"); bin.dataset.bin = b.name; bin.append(el("h3", "", b.name), ul);
      b.streams.forEach(s => {
        const li = el("li"), row = el("button", "nx-row"), pic = el("span", "nx-pic"), text = el("span");
        row.type = "button"; row.dataset.id = s.id; row.dataset.sport = s.sport || ""; row.dataset.kind = s.kind || "";
        pic.append(picture(s, 320, 180)); text.append(el("span", "nx-name", s.title), el("span", "nx-who", s.by)); row.append(pic, text);
        row.onclick = () => { show(s); tell("nx-select", { stream: s }); if (stage.getBoundingClientRect().top < 0) stage.scrollIntoView({ block: "start" }); };
        li.append(row); ul.append(li);
      });
      if (!b.streams.length) ul.append(el("li", "nx-none", "No one is live here right now."));
      list.append(bin);
    });
    root.replaceChildren(backdrop(), el("h1", "nx-site", SITE), stage, list);
    if (all.length) show(all[0]); else stage.remove();
  }
  window.NxStreams = { mount };
  /* ---- Our real data + playback (replaces the design's placeholder data) ---- */
  const root = document.getElementById("nx-streams");
  const state = { games: [], channels: [], chanList: [], craw: [], selected: null, sourceIdx: 0, hls: null, warmTries: 0, retryTries: 0, warmTimer: null, watchTimer: null, redditCtx: null };

  function setStatus(msg) { const n = root.querySelector(".nx-now .nx-by"); if (n) n.textContent = msg; }
  function stopHls() { clearTimeout(state.watchTimer); if (state.hls) { state.hls.destroy(); state.hls = null; } const v = root.querySelector(".nx-screen video"); if (v) { v.removeAttribute("src"); v.load(); } }

  // ONE player region per game: .nx-screen holds EITHER a <video> (hls.js / transmux)
  // OR an embed <iframe> — never both, never an empty video stacked above an iframe.
  // Source chips (.nx-srcs) switch between them in place.

  // (Re)create the <video> + controls inside the player frame — used when switching
  // from an embed iframe back to a direct HLS source.
  // manual recovery without a page refresh: retry the current source once (if it hasn't
  // been auto-retried yet), otherwise advance to the next source
  function nextBtn() {
    clearTimeout(state.warmTimer);
    if (state.lastUrl && state.retryTries === 0) {
      state.retryTries = 1;
      setStatus("Retrying " + (state.warmLabel || "stream") + "…");
      playUrl(state.lastUrl);
    } else nextSource();
  }
  function makeNextBtn() {
    const nx = el("button"); nx.type = "button";
    nx.innerHTML = icon("next"); nx.setAttribute("aria-label", "Next source"); nx.title = "Retry / next source";
    nx.onclick = nextBtn;
    return nx;
  }
  // mount()'s video shell has no next-source button; when ensureVideo() reuses a <video>
  // the design created, add the button to that existing control bar (before fullscreen).
  function syncNextBtn(screen) {
    const ctl = screen.querySelector(".nx-ctl"); if (!ctl) return;
    if (ctl.querySelector('button[aria-label="Next source"]')) return;
    const full = ctl.querySelector('button[aria-label="Full screen"]');
    if (full) ctl.insertBefore(makeNextBtn(), full); else ctl.append(makeNextBtn());
  }

  function ensureVideo() {
    const screen = root.querySelector(".nx-screen"); if (!screen) return null;
    let v = screen.querySelector("video");
    if (v) { syncNextBtn(screen); return v; }
    screen.querySelectorAll(".nx-embed, .nx-nosrc").forEach((n) => n.remove());
    v = el("video"); v.playsInline = true; v.muted = true; v.setAttribute("playsinline", "");
    const ctl = el("div", "nx-ctl"), pp = el("button"), live = el("span", "nx-live"), nx = makeNextBtn(), full = el("button");
    pp.type = full.type = "button"; pp.innerHTML = icon("play"); pp.setAttribute("aria-label", "Play");
    full.innerHTML = icon("full"); full.setAttribute("aria-label", "Full screen");
    live.textContent = "Live";
    const paint = () => { pp.innerHTML = icon(v.paused ? "play" : "pause"); pp.setAttribute("aria-label", v.paused ? "Play" : "Pause"); live.textContent = v.paused ? "Paused" : "Live"; live.dataset.paused = v.paused; };
    v.addEventListener("play", paint); v.addEventListener("pause", paint);
    pp.onclick = () => { if (v.paused) v.play().catch(() => {}); else v.pause(); };
    full.onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else if (screen.requestFullscreen) screen.requestFullscreen(); };
    ctl.append(pp, live, nx, full); screen.append(v, ctl); paint();
    return v;
  }

  // Embed fallback (streamer.st/klipy shells with no static m3u8): the iframe goes INSIDE
  // the player frame itself, replacing the video — same container, no stacked layout.
  function showEmbed(url, label) {
    stopHls();
    state.lastUrl = null;  // embed mode: the next-source button should advance, not reload an iframe
    const screen = root.querySelector(".nx-screen"); if (!screen) return;
    screen.querySelectorAll("video, .nx-ctl, .nx-nosrc").forEach((n) => n.remove());
    let box = screen.querySelector(".nx-embed");
    if (!box) { box = el("div", "nx-embed"); screen.append(box); }
    box.innerHTML = "";
    const f = el("iframe");
    f.src = url; f.title = label || "stream embed";
    f.allow = "autoplay; fullscreen; picture-in-picture"; f.allowFullscreen = true;
    // sandbox: no allow-popups / allow-top-navigation → the embed's popunder scripts
    // (klipy/popcash window.open + top.location hijacks) fire into a wall, no new tabs.
    f.sandbox = "allow-scripts allow-same-origin allow-forms allow-presentation allow-orientation-lock";
    box.append(f);
  }

  // Every source for the current game is dead: the player frame shows this message
  // instead of a broken/black player.
  function noSource(msg) {
    const screen = root.querySelector(".nx-screen"); if (!screen) return;
    screen.querySelectorAll("video, .nx-ctl, .nx-embed").forEach((n) => n.remove());
    if (screen.querySelector(".nx-nosrc")) return;
    const d = el("div", "nx-nosrc");
    d.append(el("p", "", msg || "No live source for this game."));
    screen.append(d);
  }

  async function clickStream(id) {
    const r = await fetch("/api/click", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ streamId: id }) });
    const d = await r.json();
    if (!d.playUrl) throw new Error(d.error || "no playUrl");
    return d;
  }
  async function resolveUrl(u) {
    const r = await fetch("/api/resolve?url=" + encodeURIComponent(u));
    return r.json();
  }
  function playUrl(url) {
    stopHls();
    state.lastUrl = url;
    const v = ensureVideo(); if (!v) return;
    if (!window.Hls || !Hls.isSupported()) { v.src = url; v.play().catch(() => {}); return; }
    state.hls = new Hls({ lowLatencyMode: true, fragLoadingMaxRetry: 2, manifestLoadingMaxRetry: 2 });
    state.hls.loadSource(url);
    state.hls.attachMedia(v);
    state.hls.on(Hls.Events.MANIFEST_PARSED, () => { state.warmTries = 0; state.retryTries = 0; v.play().catch(() => {}); });
    state.hls.on(Hls.Events.ERROR, (_e, data) => {
      if (!data.fatal) return;
      // log the failing URL so dead streams are easy to spot in devtools
      const code = data.response && data.response.code;
      console.error("[nx] stream failed:", state.lastUrl, "(" + data.type + " / " + data.details + (code ? ", HTTP " + code : "") + ")");
      // A cold discovery transmux answers 502/503/504 while ffmpeg warms up:
      // retry the same stream a few times before giving up on it.
      if ((code === 502 || code === 503 || code === 504) && state.lastUrl && state.warmTries < 5) {
        state.warmTries++;
        setStatus("Warming " + (state.warmLabel || "stream") + "… (" + state.warmTries + "/5)");
        clearTimeout(state.warmTimer);
        state.warmTimer = setTimeout(() => playUrl(state.lastUrl), 2500);
        return;
      }
      // manifestLoadError / networkError (dead host, CORS, DNS): retry the SAME url once
      // before advancing — intermittent hls failures often succeed on a second try.
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR && state.lastUrl && state.retryTries < 1) {
        state.retryTries++;
        setStatus("Retrying " + (state.warmLabel || "stream") + "…");
        clearTimeout(state.warmTimer);
        state.warmTimer = setTimeout(() => playUrl(state.lastUrl), 1500);
        return;
      }
      setStatus("Fatal: " + data.type + " / " + data.details + " — trying next source…");
      // A reddit stream that won't play direct (CORS/dead host) falls back to the
      // discovery transmux, which fetches it server-side and serves /live/:id.
      if (state.redditCtx && state.redditCtx.id) {
        const rc = state.redditCtx; state.redditCtx = null;
        clickStream(rc.id).then((d) => { playUrl(d.playUrl); setStatus("Playing " + (rc.title || "reddit stream") + " via discovery transmux."); }).catch(() => { if (!state.selected && state.chanIdx != null) playChannelAuto(state.chanIdx + 1); else nextSource(); });
        return;
      }
      if (!state.selected && state.chanIdx != null) playChannelAuto(state.chanIdx + 1);  // channel streams skip dead ids
      else nextSource();
    });
    // Play watchdog: if nothing is actually playing 25s in (dead host, silent manifest,
    // stalled transmux), advance instead of leaving a black screen. readyState >= 3
    // (HAVE_ENOUGH) means real playback started, so the check is self-clearing.
    clearTimeout(state.watchTimer);
    state.watchTimer = setTimeout(() => {
      const v2 = root.querySelector(".nx-screen video");
      if (v2 && v2.readyState < 3) {
        console.error("[nx] watchdog: no playback in 25s:", state.lastUrl);
        setStatus("No playback from this source — trying next…");
        if (!state.selected && state.chanIdx != null) playChannelAuto(state.chanIdx + 1);
        else nextSource();
      }
    }, 25000);
  }

  async function playChannel(s) {
    state.warmLabel = s.title;
    setStatus("Starting " + s.title + "…");
    try {
      const r = await fetch("/api/click", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ streamId: s.streamId }) });
      const d = await r.json();
      if (!d.playUrl) throw new Error(d.error || "no playUrl");
      playUrl(d.playUrl);
      setStatus("Playing " + s.title + " via discovery transmux.");
      return true;
    } catch (e) { setStatus("Channel failed: " + e.message); return false; }
  }

  // Channels: skip dead/stale stream ids, try up to 15 in a row.
  async function playChannelAuto(i) {
    state.chanIdx = i;
    clearTimeout(state.warmTimer); state.warmTries = 0;
    for (let n = 0; n < 15 && i + n < state.chanRows.length; n++) {
      if (await playChannel(state.chanRows[i + n])) return;
    }
    setStatus("No working channels found.");
  }

  async function trySource(i) {
    const g = state.selected;
    if (!g || !g.sources[i]) return;
    state.sourceIdx = i;
    state.retryTries = 0;  // fresh source: the auto retry-once applies again
    const s = g.sources[i];
    renderSources(g);
    setStatus("Trying " + s.name + "…");
    try {
      if (s.kind === "reddit") {
        await playReddit({ url: s.url, id: s.id ?? null, source: s.source, title: s.name }, s.name);
        return;
      }
      if (s.kind === "channel") {
        state.warmLabel = s.name; state.redditCtx = null;
        const r = await fetch("/api/click", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ streamId: s.streamId ?? s.id }) });
        const d = await r.json();
        if (!d.playUrl) throw new Error(d.error || "no playUrl");
        playUrl(d.playUrl);
        setStatus("Playing " + s.name + " via discovery transmux.");
      } else {
        state.warmLabel = s.name;
        const r = await fetch("/api/resolve?url=" + encodeURIComponent(s.url));
        const d = await r.json();
        if (d.m3u8) {
          playUrl("/proxy?url=" + encodeURIComponent(d.m3u8));
          setStatus("Playing " + s.name + " via resolved m3u8.");
        } else {
          // last resort: iframe the embed INSIDE the player frame (same container as video)
          showEmbed(s.url, s.name);
          setStatus(s.name + " — embed in player (no static m3u8).");
        }
      }
    } catch (e) {
      setStatus(s.name + " failed: " + e.message);
      nextSource();
    }
  }

  function nextSource() {
    const g = state.selected;
    if (!g) return;
    const n = state.sourceIdx + 1;
    if (n < g.sources.length) trySource(n);
    else {
      // every source dead: show the message in the player frame, not a broken player
      noSource("No live source for this game — every source failed.");
      setStatus("All sources exhausted for " + g.title + ".");
    }
  }

  function fmtDate(ms) {
    if (!ms) return "TBD";
    const d = new Date(ms);
    return d.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  // Resolution badge: parsed from the DB resolution column, the event name, or the URL
  // ("1080p", "_fhd", "720p", "4K", "SD"…). Unknown → no badge, list stays unblocked.
  function parseRes(text) {
    if (!text) return null;
    const t = String(text);
    const m = t.match(/(\d{3,4})p(?!\d)/i);
    if (m) { const n = +m[1]; return n >= 2160 ? "4K" : n >= 1080 ? "1080p" : n >= 720 ? "720p" : n + "p"; }
    if (/4k/i.test(t)) return "4K";
    if (/\bfhd\b/i.test(t) || /_fhd/i.test(t)) return "1080p";
    if (/\buhd\b/i.test(t) || /_uhd/i.test(t)) return "4K";
    if (/\bhd\b/i.test(t) || /_hd\b/i.test(t)) return "720p";
    if (/\bsd\b/i.test(t) || /_sd\b/i.test(t)) return "SD";
    return null;
  }
  const RES_RANK = { "4K": 5, "1080p": 4, "720p": 3, "540p": 2, "480p": 1, "SD": 0 };
  // memoized per source object: resolution column → event name → URL
  function resOf(s) {
    if (!s) return null;
    if (s.res === undefined) s.res = parseRes(s.resolution) || parseRes(s.event) || parseRes(s.url);
    return s.res;
  }

  // Our addition: reddit-archive crawler streams (arctic-shift/pullpush/oauth) come first
  // in a game's sources; iptv-org channels follow as "related". Posts <2h old get a "fresh" badge.
  function fmtAge(sec) {
    if (sec == null) return "";
    if (sec < 3600) return Math.max(1, Math.round(sec / 60)) + "m ago";
    if (sec < 86400) return Math.round(sec / 3600) + "h ago";
    return Math.round(sec / 86400) + "d ago";
  }

  // Crawler (reddit-archive) stream, played INLINE — no new tabs:
  //  .ts        → discovery transmux (/api/click → /live/:id/index.m3u8, ffmpeg fetches it server-side)
  //  .m3u8      → hls.js: streamer.st/ntv.st via /api/resolve + /proxy, any other host direct
  //               (a fatal direct error falls back to the transmux in playUrl)
  //  embed page → /api/resolve for a static m3u8, else an iframe inside the player frame
  async function playReddit(r, label) {
    label = label || r.title || "reddit stream";
    state.redditCtx = r;
    state.warmLabel = label;
    setStatus("Trying " + label + "…");
    const u = r.url || "";
    try {
      if (/\.ts(\?|$)/i.test(u)) {
        if (r.id) {
          const d = await clickStream(r.id);
          playUrl(d.playUrl);
          setStatus("Playing " + label + " via discovery transmux.");
        } else { playUrl(u); setStatus("Playing " + label + " directly."); }
        return;
      }
      if (/\.m3u8(\?|$)/i.test(u)) {
        let host = ""; try { host = new URL(u).host; } catch { }
        if (/^(streamer\.st|ntv\.st|wpnxiswpuyrfn\.icu)$/i.test(host)) {
          const d = await resolveUrl(u);
          if (d.m3u8) { playUrl("/proxy?url=" + encodeURIComponent(d.m3u8)); setStatus("Playing " + label + " via resolved m3u8."); return; }
        }
        playUrl(u);
        setStatus("Playing " + label + " directly.");
        return;
      }
      // embed page (streamer.st/embed/…, klipy, …)
      try {
        const d = await resolveUrl(u);
        if (d.m3u8) { playUrl("/proxy?url=" + encodeURIComponent(d.m3u8)); setStatus("Playing " + label + " via resolved m3u8."); return; }
      } catch { /* host not on the resolve allow-list — iframe it as-is */ }
      showEmbed(u, label);
      setStatus(label + " — embed in player.");
    } catch (e) {
      setStatus("Reddit stream failed: " + e.message);
      if (r.id) clickStream(r.id).then((d) => { playUrl(d.playUrl); setStatus("Playing " + label + " via discovery transmux."); }).catch(() => {});
    }
  }

  function renderSources(g) {
    const now = root.querySelector(".nx-now");
    if (!now) return;
    now.querySelectorAll(".nx-srcs").forEach((n) => n.remove());
    if (!g || !g.sources || !g.sources.length) return;
    const wrap = el("div", "nx-srcs");
    g.sources.forEach((s, i) => {
      const fresh = s.kind === "reddit" && s.ageSec != null && s.ageSec < 7200;
      const b = el("button", "nx-src" + (i === state.sourceIdx ? " on" : "") + (fresh ? " nx-fresh" : ""));
      b.type = "button";
      let label = s.name;
      if (s.kind === "reddit") label = "reddit · " + s.name + (s.ageSec != null ? " · " + fmtAge(s.ageSec) : "");
      else if (s.kind === "channel") label = "related · " + s.name;
      b.append(el("span", "", label));
      // quality badge next to the source name (parsed from resolution column / event / URL)
      const res = resOf(s);
      if (res) b.append(el("span", "nx-res", res));
      b.onclick = () => trySource(i);
      wrap.append(b);
    });
    now.append(wrap);
  }

  root.addEventListener("nx-select", (e) => {
    const s = e.detail.stream;
    clearTimeout(state.warmTimer); state.warmTries = 0; state.retryTries = 0;
    if (s.chanIdx != null) { playChannelAuto(s.chanIdx); return; }
    if (s.reddit) { state.selected = null; state.chanIdx = null; state.redditCtx = null; renderSources(null); playReddit(s.reddit, s.title); return; }
    state.selected = s.game || null;
    state.redditCtx = null;
    state.chanIdx = null;
    state.sourceIdx = 0;
    renderSources(state.selected);
    if (state.selected && state.selected.sources.length) trySource(0);
    else setStatus("No sources for this game.");
  });

  // ---- client-side crawler→game matching (same logic as server.js apiGames, so the page
  //      works even when the server merge is stale: fetch /api/streams directly, match here) ----
  const STOP = new Set(["vs", "the", "game", "live", "hd", "sd", "4k", "stream", "watch", "nba", "nfl", "cfb", "mls", "ufc", "wwe", "fc", "tv"]);
  const toks = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));
  // fuzzy match: event "X vs Y" needs ≥1 shared significant token from each side of the matchup
  function matchCrawler(c, g) {
    const gt = new Set(toks(g.title));
    const halves = String(c.event || "").split(/\s+(?:vs\.?|v\.|at|@|-)\s+/i);
    if (halves.length < 2) return toks(c.event).some((t) => gt.has(t));
    return halves.every((h) => toks(h).some((t) => gt.has(t)));
  }

  // ---- sport filter bar: browse every live stream by sport ----
  const CHIPS = [
    ["all", "All"], ["nfl", "NFL"], ["college-football", "College Football"], ["nba", "NBA"],
    ["college-basketball", "College Basketball"], ["hockey", "Hockey"], ["soccer", "Soccer"],
    ["boxing", "Boxing"], ["mma", "MMA"], ["baseball", "Baseball"], ["channels", "Channels"],
  ];
  // which row sports each chip shows (games use tournament slugs, crawler/iptv use sport tags)
  const CHIP_SPORTS = {
    all: null,
    nfl: ["nfl", "football"],
    "college-football": ["college-football"],
    nba: ["nba", "basketball"],
    "college-basketball": ["college-basketball"],
    hockey: ["hockey"], soccer: ["soccer"], boxing: ["boxing"], mma: ["mma"], baseball: ["baseball"],
    channels: null,   // special: kind === "channel"
  };
  function addFilterBar() {
    const list = root.querySelector(".nx-list"); if (!list) return;
    const bar = el("div", "nx-filter"); bar.setAttribute("role", "group"); bar.setAttribute("aria-label", "Filter by sport");
    let cur = "all", q = "";
    const apply = () => {
      const sports = CHIP_SPORTS[cur];
      list.querySelectorAll(".nx-bin").forEach((bin) => {
        let visible = 0;
        bin.querySelectorAll(".nx-row").forEach((row) => {
          const sport = row.dataset.sport || "", kind = row.dataset.kind || "";
          const sportOk = cur === "channels" ? kind === "channel" : sports === null ? true : sports.includes(sport);
          const textOk = !q || (row.textContent || "").toLowerCase().includes(q);
          const show = sportOk && textOk;
          row.parentElement.hidden = !show;
          if (show) visible++;
        });
        bin.hidden = !visible;
      });
    };
    CHIPS.forEach(([key, label]) => {
      const b = el("button", "nx-chip" + (key === cur ? " on" : ""), label); b.type = "button";
      b.setAttribute("aria-pressed", key === cur);
      b.onclick = () => {
        cur = key;
        bar.querySelectorAll(".nx-chip").forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-pressed", x === b); });
        apply();
      };
      bar.append(b);
    });
    // search box: filters rows by name/subtitle text, combined with the sport chip
    const search = el("input", "nx-search");
    search.type = "search"; search.placeholder = "Search teams, channels…"; search.setAttribute("aria-label", "Search streams");
    search.oninput = () => { q = search.value.trim().toLowerCase(); apply(); };
    bar.append(search);
    list.insertBefore(bar, list.firstChild);
    // arrow-key row navigation: Up/Down move focus through the visible rows
    list.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const rows = [...list.querySelectorAll(".nx-row")].filter((r) => !r.parentElement.hidden);
      if (!rows.length) return;
      const i = rows.indexOf(document.activeElement);
      const next = e.key === "ArrowDown" ? rows[Math.min(i + 1, rows.length - 1)] : rows[Math.max(i - 1, 0)];
      if (next) { next.focus(); e.preventDefault(); }
    });
  }

  let coldRetries = 0;
  async function load() {
    setStatus("Loading games…");
    try {
      const r = await fetch("/api/games");
      const d = await r.json();
      if (d.error) throw new Error(d.error);
      state.games = d.games || [];
      state.channels = d.channels || [];
      // dedupe channels by event name, keep lowest-latency live stream (old page's logic)
      const best = new Map();
      state.channels.forEach((s) => {
        const k = String(s.event || "").toLowerCase().replace(/\s*\(\d+p\)\s*/g, "").replace(/\s*\[.*?\]\s*/g, "").trim();
        const cur = best.get(k);
        if (!cur || (s.latency_ms ?? 1e9) < (cur.latency_ms ?? 1e9)) best.set(k, s);
      });
      const chans = [...best.values()].sort((a, b) => (a.latency_ms ?? 1e9) - (b.latency_ms ?? 1e9));
      state.chanList = chans;
      // Cold start: the server serves its cache instantly and may still be warming it
      // (background refresh every 60s). An empty-but-valid payload is instant — retry
      // a few times so the page fills itself in without blocking the first paint.
      if (!state.games.length && !state.chanList.length && coldRetries < 3) {
        coldRetries++;
        setStatus("Server cache warming… retrying in 5s (" + coldRetries + "/3)");
        setTimeout(load, 5000);
        return;
      }
      const hostOf = (s) => { try { return new URL(s.url).host; } catch { return s.url || "?"; } };
      // mapped rows carry the discovery streamId + display title that playChannel needs
      state.chanRows = chans.map((s, i) => ({ id: "c" + i, streamId: s.id, kind: "channel", sport: (s.sport || "").toLowerCase(), title: s.event, by: (s.resolution || "?") + " · " + (s.latency_ms ?? "?") + " ms · " + hostOf(s), video: true, chanIdx: i }));
      const gameStream = (g) => ({ id: "g" + g.id, kind: "game", sport: String(g.tournament || "").toLowerCase().replace(/\s+/g, "-"), title: g.title, by: fmtDate(g.date) + (g.live ? " · LIVE" : "") + (g.sources.some(s => s.kind === "reddit") ? " · " + g.sources.filter(s => s.kind === "reddit").length + " reddit stream" + (g.sources.filter(s => s.kind === "reddit").length > 1 ? "s" : "") : ""), video: true, game: g });

      // crawler streams: fetched DIRECTLY from discovery (relative /api/streams routes through
      // Caddy to :8788 on the VPS, :8787 locally, and server.js proxies it too). Falls back to
      // the server-merged unmatched array if discovery is unreachable from the browser.
      let craw = [];
      try {
        const cr = await fetch("/api/streams?crawler=1&limit=500");
        if (cr.ok) craw = (await cr.json()).streams || [];
      } catch { /* discovery offline */ }
      if (!craw.length) craw = d.crawler || [];

      // match crawler streams to games client-side; matched become PRIMARY sources (newest post first)
      const nowS = Math.floor(Date.now() / 1000);
      const usedUrls = new Set();
      state.games.forEach((g) => {
        const have = new Set(g.sources.map((s) => s.url).filter(Boolean));
        const matched = craw.filter((c) => !usedUrls.has(c.url) && !have.has(c.url) && matchCrawler(c, g));
        matched.forEach((c) => usedUrls.add(c.url));
        // best quality first (4K > 1080p > 720p > … > unknown), newest post first within a quality
        const rank = (c) => RES_RANK[parseRes(c.resolution) || parseRes(c.event) || parseRes(c.url)] ?? -1;
        matched.sort((a, b) => rank(b) - rank(a) || (b.created_at || 0) - (a.created_at || 0));
        g.sources.unshift(...matched.map((c) => ({
          kind: "reddit", name: c.source + " · " + hostOf(c), url: c.url, source: c.source,
          event: c.event, resolution: c.resolution || null,
          ageSec: c.event_start ? nowS - c.event_start : (c.created_at ? nowS - c.created_at : null),
        })));
      });
      const unmatched = craw.filter((c) => !usedUrls.has(c.url));

      // unmatched reddit-archive streams: football -> NFL bin, basketball -> NBA bin, everything else -> Channels bin
      const redditRow = (c, i) => ({ id: "r" + i, kind: "reddit", sport: (c.sport || "").toLowerCase(), title: c.event, by: (c.event_start ? fmtAge(nowS - c.event_start) + " · " : "") + "reddit · " + c.source, video: true, reddit: { url: c.url, id: c.id ?? null, source: c.source, title: c.event } });
      const rc = unmatched.filter(c => c.sport === "football");
      const rb = unmatched.filter(c => c.sport === "basketball");
      const ro = unmatched.filter(c => c.sport !== "football" && c.sport !== "basketball");
      const bins = [
        { name: "NFL", streams: [...state.games.filter(g => g.tournament === "NFL").map(gameStream), ...rc.map(redditRow)] },
        { name: "College Football", streams: state.games.filter(g => g.tournament === "College Football").map(gameStream) },
        { name: "NBA", streams: [...state.games.filter(g => g.tournament === "NBA").map(gameStream), ...rb.map(redditRow)] },
        { name: "College Basketball", streams: state.games.filter(g => g.tournament === "College Basketball").map(gameStream) },
        { name: "Channels", streams: [...state.chanRows, ...ro.map(redditRow)] }
      ];
      window.NxStreams.mount(root, bins);
      addFilterBar();
      // auto-play the first game like the old page did (mount only shows it)
      const first = bins.flatMap(b => b.streams).find(s => s.game);
      if (first) root.dispatchEvent(new CustomEvent("nx-select", { detail: { stream: first } }));
    } catch (e) {
      setStatus("Load failed: " + e.message);
    }
  }

  load();
})();
