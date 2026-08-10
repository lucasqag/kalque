/**
 * Testes do leitor de visor (ocr.js).  Rodar:  node pressao/test/run.js
 *
 * Não usa nenhuma dependência: `display.js` desenha um visor de 7 segmentos
 * sintético e este arquivo o degrada como uma foto de celular degradaria —
 * inclinação, luz desigual, borrão, ruído, perspectiva, baixa resolução — e
 * confere se a leitura sai exata.
 */
'use strict';
const { Img, make } = require('./display.js');
const { OCR } = require('../ocr.js');

/* Captura o buffer RGBA do último visor desenhado, sem passar por arquivo. */
let buf = null;
const save = Img.prototype.save;
Img.prototype.save = function (p) { buf = Buffer.from(this.d); if (p) return save.call(this, p); };

/* ---------- degradações ---------- */

function xform(src, W, H, o) {
  const out = Buffer.alloc(W * H * 4);
  const th = (o.rot || 0) * Math.PI / 180, cs = Math.cos(th), sn = Math.sin(th);
  const cx = W / 2, cy = H / 2;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = x - cx, dy = y - cy, persp = 1 + (o.persp || 0) * (dy / H);
    const sx = (dx * cs + dy * sn) / persp + cx, sy = -dx * sn + dy * cs + cy;
    const t = (y * W + x) * 4;
    if (sx < 0 || sy < 0 || sx >= W - 1 || sy >= H - 1) {
      out[t] = out[t + 1] = out[t + 2] = 205; out[t + 3] = 255; continue;
    }
    const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0;
    for (let k = 0; k < 3; k++) {
      const p = (a, b) => src[(b * W + a) * 4 + k];
      out[t + k] = p(x0, y0) * (1 - fx) * (1 - fy) + p(x0 + 1, y0) * fx * (1 - fy) +
                   p(x0, y0 + 1) * (1 - fx) * fy + p(x0 + 1, y0 + 1) * fx * fy;
    }
    out[t + 3] = 255;
  }
  if (o.light) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const g = 1 + o.light * (0.5 - (x / W * 0.6 + y / H * 0.4)), t = (y * W + x) * 4;
    for (let k = 0; k < 3; k++) out[t + k] = Math.max(0, Math.min(255, out[t + k] * g));
  }
  for (let n = 0; n < (o.blur || 0); n++) {
    const s = Buffer.from(out);
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) for (let k = 0; k < 3; k++) {
      let a = 0;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) a += s[((y + j) * W + (x + i)) * 4 + k];
      out[(y * W + x) * 4 + k] = a / 9;
    }
  }
  if (o.noise) for (let i = 0; i < W * H; i++) {
    const n = (Math.random() * 2 - 1) * o.noise;
    for (let k = 0; k < 3; k++) { const t = i * 4 + k; out[t] = Math.max(0, Math.min(255, out[t] + n)); }
  }
  if (o.invert) for (let i = 0; i < W * H * 4; i += 4) {
    out[i] = 255 - out[i]; out[i + 1] = 255 - out[i + 1]; out[i + 2] = 255 - out[i + 2];
  }
  return out;
}

function resample(d, w, h, k) {
  const W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(h * k));
  const o = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const a = (Math.min(h - 1, y / k | 0) * w + Math.min(w - 1, x / k | 0)) * 4, t = (y * W + x) * 4;
    o[t] = d[a]; o[t + 1] = d[a + 1]; o[t + 2] = d[a + 2]; o[t + 3] = 255;
  }
  return { d: o, w: W, h: H };
}

/** Desenha o visor, degrada, recorta e lê — o mesmo caminho do app. */
async function readCase(sys, dia, pulse, o) {
  o = o || {};
  make(sys, dia, pulse, null);
  const W = 420, H = 520, img = xform(buf, W, H, o);
  const cx = o.cx != null ? o.cx : 55, cy = o.cy != null ? o.cy : 8;
  const cw = o.cw != null ? o.cw : 330, ch = o.ch != null ? o.ch : 445;
  const crop = Buffer.alloc(cw * ch * 4);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const a = ((y + cy) * W + (x + cx)) * 4, t = (y * cw + x) * 4;
    crop[t] = img[a]; crop[t + 1] = img[a + 1]; crop[t + 2] = img[a + 2]; crop[t + 3] = 255;
  }
  let cur = { d: crop, w: cw, h: ch };
  if (o.res) cur = resample(cur.d, cur.w, cur.h, o.res);          // foto de baixa resolução
  const k = Math.min(4, Math.max(0.5, Math.min(560 / cur.h, 950 / cur.w)));
  cur = resample(cur.d, cur.w, cur.h, k);                          // normalização do app
  return OCR.readMonitor(cur.d, cur.w, cur.h);
}

/* ---------- casos ---------- */

const CASES = [
  [128, 82, 71], [145, 93, 68], [110, 70, 60], [167, 104, 88], [99, 65, 55],
  [136, 87, 74], [152, 98, 102], [118, 76, 64], [160, 100, 58], [131, 85, 66]
];

const SCENARIOS = [
  ['ideal',                     {}],
  ['LED claro sobre escuro',    { invert: true }],
  ['inclinado 3°',              { rot: 3 }],
  ['inclinado -5°',             { rot: -5 }],
  ['inclinado 8°',              { rot: 8 }],
  ['inclinado -8°',             { rot: -8 }],
  ['inclinado -12°',            { rot: -12 }],
  ['luz desigual',              { light: 0.55 }],
  ['luz desigual + inclinado',  { light: 0.5, rot: 4 }],
  ['foto borrada',              { blur: 3 }],
  ['borrada + ruído',           { blur: 3, noise: 16 }],
  ['perspectiva',               { persp: 0.16 }],
  ['recorte largo',             { cx: 20, cy: 0, cw: 390, ch: 510 }],
  ['recorte apertado',          { cx: 110, cy: 30, cw: 250, ch: 400 }],
  ['recorte torto',             { cx: 105, cy: 8, cw: 280, ch: 425, rot: 2 }],
  ['baixa resolução',           { res: 0.35 }],
  ['pior caso',                 { rot: 4, light: 0.45, blur: 2, noise: 12, persp: 0.1, cx: 80, cy: 12, cw: 300, ch: 430 }],
  ['pior caso invertido',       { rot: -6, light: 0.4, blur: 2, noise: 10, invert: true, cx: 85, cy: 15, cw: 295, ch: 425 }]
];

/* Piso de aprovação: abaixo disso houve regressão de verdade. */
const MIN_TOTAL = 0.95;

(async () => {
  let hits = 0, total = 0;
  const weak = [];
  const t0 = Date.now();

  for (const [name, opt] of SCENARIOS) {
    let ok = 0;
    const misses = [];
    for (const [s, d, p] of CASES) {
      const r = await readCase(s, d, p, opt);
      if (r.sys === s && r.dia === d && r.pulse === p) ok++;
      else misses.push(`${s}/${d}/${p}→${r.sys}/${r.dia}/${r.pulse}`);
    }
    hits += ok; total += CASES.length;
    const pct = Math.round(ok / CASES.length * 100);
    if (pct < 100) weak.push(name);
    console.log(`${pct === 100 ? '✓' : pct >= 80 ? '~' : '✗'} ${name.padEnd(26)}${ok}/${CASES.length}` +
      (misses.length ? '   ' + misses.slice(0, 3).join('  ') : ''));
  }

  const rate = hits / total;
  console.log(`\n${hits}/${total} leituras exatas (${(rate * 100).toFixed(1)}%) — ` +
    `${((Date.now() - t0) / total).toFixed(0)} ms por leitura`);
  if (weak.length) console.log('cenários abaixo de 100%: ' + weak.join(', '));

  if (rate < MIN_TOTAL) {
    console.error(`\nFALHOU: abaixo do piso de ${(MIN_TOTAL * 100).toFixed(0)}%.`);
    process.exit(1);
  }
  console.log('OK');
})();
