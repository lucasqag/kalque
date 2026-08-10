/**
 * Leitor de display de 7 segmentos.
 *
 * Aparelho de pressão usa LCD/LED de segmentos, que OCR genérico (Tesseract e
 * companhia) praticamente não lê: os modelos são treinados em tipografia comum
 * e os dígitos aqui são barras soltas, com falhas entre segmentos. Em vez de
 * tentar reconhecer glifos, este módulo decodifica a geometria: acha as caixas
 * dos dígitos e testa quais dos 7 segmentos estão acesos.
 *
 * Roda inteiro dentro do aparelho — sem rede, sem chave de API, sem custo.
 *
 * Uso:  OCR.readMonitor(imageData.data, w, h) → { sys, dia, pulse, score, lines }
 */
(function (root) {
'use strict';

var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };

/* ------------------------------------------------------------------
   1. Cinza + contraste
   ------------------------------------------------------------------ */

/** RGBA → cinza, com alongamento de contraste por percentis (corta 2% nas pontas). */
function toGray(rgba, w, h) {
  var n = w * h, gray = new Uint8ClampedArray(n), hist = new Uint32Array(256), i;
  for (i = 0; i < n; i++) {
    var g = (rgba[i * 4] * 0.299 + rgba[i * 4 + 1] * 0.587 + rgba[i * 4 + 2] * 0.114) | 0;
    gray[i] = g; hist[g]++;
  }
  var lo = 0, hi = 255, acc = 0, cut = n * 0.02, v;
  for (v = 0; v < 256; v++) { acc += hist[v]; if (acc > cut) { lo = v; break; } }
  acc = 0;
  for (v = 255; v >= 0; v--) { acc += hist[v]; if (acc > cut) { hi = v; break; } }
  var span = Math.max(1, hi - lo);
  for (i = 0; i < n; i++) gray[i] = clamp((gray[i] - lo) * 255 / span, 0, 255);
  return gray;
}

/** Limiar de Otsu: devolve o maior valor que ainda conta como escuro. */
function otsu(gray) {
  var hist = new Uint32Array(256), i, v;
  for (i = 0; i < gray.length; i++) hist[gray[i]]++;
  var total = gray.length, sum = 0;
  for (v = 0; v < 256; v++) sum += v * hist[v];
  var sumB = 0, wB = 0, best = 0, thr = 128;
  for (v = 0; v < 256; v++) {
    wB += hist[v]; if (!wB) continue;
    var wF = total - wB; if (!wF) break;
    sumB += v * hist[v];
    var mB = sumB / wB, mF = (sum - sumB) / wF;
    var between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = v; }
  }
  return thr;
}

/* ------------------------------------------------------------------
   2. Morfologia
   ------------------------------------------------------------------ */

/** Fechamento 3x3: costura as falhas finas entre segmentos do mesmo dígito. */
function closing(bin, w, h) {
  var dil = new Uint8Array(bin.length), out = new Uint8Array(bin.length);
  pass(bin, dil, true);   // dilata o escuro
  pass(dil, out, false);  // erode o escuro
  return out;

  function pass(src, dst, dark) {
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
      var hit = false;
      for (var j = -1; j <= 1 && !hit; j++) for (var i = -1; i <= 1; i++) {
        var yy = y + j, xx = x + i;
        if (yy < 0 || yy >= h || xx < 0 || xx >= w) continue;
        if ((src[yy * w + xx] === 0) === dark) { hit = true; break; }
      }
      dst[y * w + x] = dark ? (hit ? 0 : 255) : (hit ? 255 : 0);
    }
  }
}

/** Componentes conexos da tinta, com caixa, área e centro de massa. */
function components(bin, w, h) {
  var seen = new Uint8Array(w * h), stack = new Int32Array(w * h), out = [];
  for (var p = 0; p < w * h; p++) {
    if (bin[p] !== 0 || seen[p]) continue;
    var top = 0, pix = [], x0 = w, x1 = 0, y0 = h, y1 = 0, sx = 0, sy = 0;
    stack[top++] = p; seen[p] = 1;
    while (top) {
      var q = stack[--top]; pix.push(q);
      var x = q % w, y = (q / w) | 0;
      sx += x; sy += y;
      if (x < x0) x0 = x; if (x + 1 > x1) x1 = x + 1;
      if (y < y0) y0 = y; if (y + 1 > y1) y1 = y + 1;
      for (var j = -1; j <= 1; j++) for (var i = -1; i <= 1; i++) {
        var xx = x + i, yy = y + j;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        var r = yy * w + xx;
        if (!seen[r] && bin[r] === 0) { seen[r] = 1; stack[top++] = r; }
      }
    }
    out.push({ x0: x0, x1: x1, y0: y0, y1: y1, area: pix.length,
               cx: sx / pix.length, cy: sy / pix.length, pix: pix });
  }
  return out;
}

/**
 * Tira só poeira: manchas minúsculas em largura E altura.
 * Um segmento isolado é fino mas comprido, então precisa sobreviver.
 */
function despeckle(bin, w, h) {
  var out = bin.slice(), comps = components(bin, w, h);
  var minSide = Math.max(2, Math.round(Math.min(w, h) * 0.012));
  for (var i = 0; i < comps.length; i++) {
    var c = comps[i];
    if ((c.x1 - c.x0) < minSide && (c.y1 - c.y0) < minSide) {
      for (var k = 0; k < c.pix.length; k++) out[c.pix[k]] = 255;
    }
  }
  return out;
}

/* ------------------------------------------------------------------
   3. Binarização e correção de inclinação
   ------------------------------------------------------------------ */

/**
 * Cinza → binário com tinta em 0.
 * O visor pode ser escuro sobre claro (LCD) ou claro sobre escuro (LED), então
 * a polaridade é decidida pela minoria de pixels — texto nunca é a maioria.
 * `invert` pede explicitamente a hipótese oposta.
 */
function binarize(gray, w, h, invert) {
  var thr = otsu(gray), bin = new Uint8Array(w * h), dark = 0, i;
  for (i = 0; i < gray.length; i++) { bin[i] = gray[i] > thr ? 255 : 0; if (!bin[i]) dark++; }
  var flip = (dark > gray.length * 0.5) !== !!invert;
  var out = new Uint8Array(w * h);
  for (i = 0; i < bin.length; i++) out[i] = flip ? 255 - bin[i] : bin[i];
  return closing(out, w, h);
}

/* Ângulos testados. O passo de 2,5° deixa no máximo 1,25° de resíduo, que a
   segmentação absorve sem problema. */
var ANGLES = [0, -2.5, 2.5, -5, 5, -7.5, 7.5, -10, 10, -13, 13, -16.5, 16.5];

/** Gira o cinza por -deg (corrigindo a inclinação), amostrando com bilinear. */
function rotateGray(gray, w, h, deg) {
  var a = -deg * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a);
  var cx = w / 2, cy = h / 2, out = new Uint8ClampedArray(w * h);
  for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
    var dx = x - cx, dy = y - cy;
    var sx = dx * cs + dy * sn + cx, sy = -dx * sn + dy * cs + cy;
    // Estende a borda em vez de preencher: a moldura do visor é o fundo.
    sx = clamp(sx, 0, w - 1.001); sy = clamp(sy, 0, h - 1.001);
    var x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0;
    var p00 = gray[y0 * w + x0], p10 = gray[y0 * w + x0 + 1];
    var p01 = gray[(y0 + 1) * w + x0], p11 = gray[(y0 + 1) * w + x0 + 1];
    out[y * w + x] = p00 * (1 - fx) * (1 - fy) + p10 * fx * (1 - fy) +
                     p01 * (1 - fx) * fy + p11 * fx * fy;
  }
  return out;
}

/* ------------------------------------------------------------------
   4. Segmentação em linhas e dígitos
   ------------------------------------------------------------------ */

function runs(proj, minRun) {
  var out = [], start = -1;
  for (var i = 0; i <= proj.length; i++) {
    var on = i < proj.length && proj[i] > 0;
    if (on && start < 0) start = i;
    if (!on && start >= 0) { if (i - start >= minRun) out.push([start, i]); start = -1; }
  }
  return out;
}

/**
 * Junta faixas partidas ao meio.
 * Quando o segmento central está apagado (1, 0, 7) sobra uma fileira inteira
 * sem tinta dentro do próprio dígito. Esse vão é bem menor que o espaço entre
 * duas linhas do visor, então a distância separa os dois casos.
 */
function mergeBands(bands) {
  if (bands.length < 2) return bands;
  var tallest = 0;
  for (var i = 0; i < bands.length; i++) tallest = Math.max(tallest, bands[i][1] - bands[i][0]);
  var maxGap = Math.max(2, tallest * 0.20);
  var out = [bands[0].slice()];
  for (i = 1; i < bands.length; i++) {
    var prev = out[out.length - 1];
    if (bands[i][0] - prev[1] <= maxGap) prev[1] = bands[i][1];
    else out.push(bands[i].slice());
  }
  return out;
}

/** Corta a faixa em dígitos onde a coluna fica vazia por tempo suficiente. */
function splitDigits(bin, w, y0, y1) {
  var lineH = y1 - y0, proj = new Int32Array(w), x, y;
  for (x = 0; x < w; x++) {
    var c = 0;
    for (y = y0; y < y1; y++) if (bin[y * w + x] === 0) c++;
    proj[x] = c;
  }
  var gapMin = Math.max(2, Math.round(lineH * 0.10));
  var boxes = [], start = -1, gap = 0;
  for (var i = 0; i <= w; i++) {
    var on = i < w && proj[i] > 0;
    if (on) { if (start < 0) start = i; gap = 0; }
    else if (start >= 0) {
      gap++;
      if (gap >= gapMin || i === w) { boxes.push([start, i - gap + 1]); start = -1; gap = 0; }
    }
  }
  return boxes;
}

function tighten(bin, w, x0, x1, y0, y1) {
  var a = y1, b = y0, c = x1, d = x0;
  for (var y = y0; y < y1; y++) for (var x = x0; x < x1; x++) {
    if (bin[y * w + x] === 0) {
      if (y < a) a = y; if (y + 1 > b) b = y + 1;
      if (x < c) c = x; if (x + 1 > d) d = x + 1;
    }
  }
  return b > a && d > c ? { x0: c, x1: d, y0: a, y1: b } : null;
}

/* ------------------------------------------------------------------
   5. Decodificação dos segmentos
   ------------------------------------------------------------------ */

var ORDER = 'abcdefg';
var PATTERNS = {
  0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg',
  5: 'acdfg', 6: 'acdefg', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg'
};
var MASKS = {};
var BY_MASK = {};
(function () {
  for (var d in PATTERNS) {
    var bits = 0;
    for (var i = 0; i < 7; i++) if (PATTERNS[d].indexOf(ORDER[i]) >= 0) bits |= 1 << i;
    MASKS[d] = bits;
    BY_MASK[bits] = +d;
  }
})();

/* Onde amostrar cada segmento, em fração da caixa do dígito. */
var WINDOWS = {
  a: [0.25, 0.00, 0.75, 0.18],
  b: [0.66, 0.10, 1.00, 0.44],
  c: [0.66, 0.56, 1.00, 0.90],
  d: [0.25, 0.82, 0.75, 1.00],
  e: [0.00, 0.56, 0.34, 0.90],
  f: [0.00, 0.10, 0.34, 0.44],
  g: [0.28, 0.41, 0.72, 0.59]
};

function density(bin, w, x0, x1, y0, y1) {
  x0 = Math.max(0, Math.round(x0)); x1 = Math.max(x0 + 1, Math.round(x1));
  y0 = Math.max(0, Math.round(y0)); y1 = Math.max(y0 + 1, Math.round(y1));
  var ink = 0, n = 0;
  for (var y = y0; y < y1; y++) for (var x = x0; x < x1; x++) { n++; if (bin[y * w + x] === 0) ink++; }
  return n ? ink / n : 0;
}

function bitsAt(dens, thr) {
  var bits = 0;
  for (var i = 0; i < 7; i++) if (dens[ORDER[i]] >= thr) bits |= 1 << i;
  return bits;
}

/**
 * Decide o dígito de uma caixa.
 * O borrão da foto engorda ou afina os traços, então em vez de um limiar fixo
 * testa vários — inclusive um tirado do maior salto entre as densidades — e
 * fica com o primeiro que bate exatamente num dos dez padrões.
 */
function decodeDigit(bin, w, box) {
  var bw = box.x1 - box.x0, bh = box.y1 - box.y0;
  // O "1" é só a barra da direita: estreito demais para amostrar por janelas.
  if (bw / bh < 0.34) return 1;

  var dens = {}, i, s, W;
  for (i = 0; i < 7; i++) {
    s = ORDER[i]; W = WINDOWS[s];
    dens[s] = density(bin, w,
      box.x0 + W[0] * bw, box.x0 + W[2] * bw,
      box.y0 + W[1] * bh, box.y0 + W[3] * bh);
  }

  var thresholds = [0.35, 0.28, 0.45, 0.22, 0.55];
  // Limiar adaptativo: maior intervalo vazio entre as densidades ordenadas.
  var sorted = ORDER.split('').map(function (k) { return dens[k]; }).sort(function (a, b) { return a - b; });
  var gap = 0, mid = 0;
  for (i = 0; i < 6; i++) {
    var lo = sorted[i], hi = sorted[i + 1], m = (lo + hi) / 2;
    if (m > 0.12 && m < 0.72 && hi - lo > gap) { gap = hi - lo; mid = m; }
  }
  if (gap > 0.08) thresholds.unshift(mid);

  for (i = 0; i < thresholds.length; i++) {
    var hit = BY_MASK[bitsAt(dens, thresholds[i])];
    if (hit !== undefined) return hit;
  }

  // Nada bateu: aceita o padrão mais próximo se estiver a um segmento e for único.
  var bits = bitsAt(dens, 0.35), best = null, bestDist = 9, ties = 0;
  for (var d in MASKS) {
    var x = MASKS[d] ^ bits, dist = 0;
    while (x) { dist += x & 1; x >>= 1; }
    if (dist < bestDist) { bestDist = dist; best = +d; ties = 1; }
    else if (dist === bestDist) ties++;
  }
  return (bestDist <= 1 && ties === 1) ? best : null;
}

/* ------------------------------------------------------------------
   6. Leitura do visor inteiro
   ------------------------------------------------------------------ */

/** Devolve os números do visor, de cima para baixo: [{ value, y, digits }]. */
function readDisplay(bin, w, h) {
  var clean = despeckle(bin, w, h), x, y;

  var rowProj = new Int32Array(h);
  for (y = 0; y < h; y++) {
    var c = 0;
    for (x = 0; x < w; x++) if (clean[y * w + x] === 0) c++;
    rowProj[y] = c;
  }
  var bands = mergeBands(runs(rowProj, 3));
  if (!bands.length) return [];

  var all = [], i, j;
  for (i = 0; i < bands.length; i++) {
    var cols = splitDigits(clean, w, bands[i][0], bands[i][1]);
    for (j = 0; j < cols.length; j++) {
      var t = tighten(clean, w, cols[j][0], cols[j][1], bands[i][0], bands[i][1]);
      if (t) all.push(t);
    }
  }
  if (!all.length) return [];

  // Só as caixas altas são dígitos; o resto é rótulo ("SYS", "mmHg") e ícone.
  // O corte é generoso porque a linha do pulso costuma ter dígitos bem menores
  // que a da sistólica — o desempate fino acontece depois, dentro de cada linha.
  var maxH = 0;
  for (i = 0; i < all.length; i++) maxH = Math.max(maxH, all[i].y1 - all[i].y0);
  var boxes = all.filter(function (b) { return (b.y1 - b.y0) >= maxH * 0.35 && (b.y1 - b.y0) >= 8; });
  if (!boxes.length) return [];

  // Dígitos grudados viram uma caixa larga: reparte pela largura típica.
  var widths = boxes.filter(function (b) { return (b.x1 - b.x0) / (b.y1 - b.y0) >= 0.34; })
                    .map(function (b) { return b.x1 - b.x0; })
                    .sort(function (p, q) { return p - q; });
  var medW = widths.length ? widths[widths.length >> 1] : 0;
  var split = [];
  for (i = 0; i < boxes.length; i++) {
    var b = boxes[i], bw = b.x1 - b.x0;
    var n = medW ? Math.round(bw / medW) : 1;
    if (n > 1 && bw > medW * 1.5) {
      for (j = 0; j < n; j++) {
        split.push({ x0: b.x0 + bw * j / n, x1: b.x0 + bw * (j + 1) / n, y0: b.y0, y1: b.y1 });
      }
    } else split.push(b);
  }

  // Reagrupa em linhas pela altura do centro.
  split.sort(function (p, q) { return (p.y0 + p.y1) - (q.y0 + q.y1) || p.x0 - q.x0; });
  var groups = [];
  for (i = 0; i < split.length; i++) {
    var box = split[i], mid = (box.y0 + box.y1) / 2, g = null;
    for (j = 0; j < groups.length; j++) {
      var gr = groups[j], slack = (gr.y1 - gr.y0) * 0.3;
      if (mid >= gr.y0 - slack && mid <= gr.y1 + slack) { g = gr; break; }
    }
    if (g) { g.items.push(box); g.y0 = Math.min(g.y0, box.y0); g.y1 = Math.max(g.y1, box.y1); }
    else groups.push({ y0: box.y0, y1: box.y1, items: [box] });
  }

  var out = [];
  for (i = 0; i < groups.length; i++) {
    // Nada de filtrar por altura aqui dentro: 1, 4 e 7 não acendem o segmento
    // de topo ou o de base, então ocupam só uns 80% da altura da linha e seriam
    // descartados junto com o rótulo.
    var items = groups[i].items.sort(function (p, q) { return p.x0 - q.x0; });
    if (!items.length || items.length > 3) continue;
    var digits = items.map(function (bx) { return decodeDigit(clean, w, bx); });
    if (digits.indexOf(null) >= 0) continue;
    out.push({ value: +digits.join(''), y: groups[i].y0, digits: digits });
  }
  return out;
}

/* ------------------------------------------------------------------
   7. Entrada principal
   ------------------------------------------------------------------ */

/** Distribui os números lidos entre sistólica, diastólica e pulso. */
function assign(values) {
  var rest = values.slice(), sys = null, dia = null, pulse = null;
  function take(lo, hi) {
    for (var i = 0; i < rest.length; i++) {
      if (rest[i] >= lo && rest[i] <= hi) return rest.splice(i, 1)[0];
    }
    return null;
  }
  sys = take(70, 260);
  dia = take(35, 160);
  pulse = take(25, 220);
  if (sys && dia && sys < dia) { var t = sys; sys = dia; dia = t; }
  if (sys && pulse && !dia && pulse < sys) { dia = pulse; pulse = null; }
  return {
    sys: sys, dia: dia, pulse: pulse,
    score: (sys ? 1 : 0) + (dia ? 1 : 0) + (pulse ? 1 : 0)
  };
}

/** Quão boa é uma tentativa: números achados, ordem correta e visor completo. */
function quality(r) {
  var q = r.score * 10;
  if (r.sys && r.dia && r.sys > r.dia) q += 4;
  if (r.lines && r.lines.length === 3) q += 1;
  return q;
}
var PERFECT = 35;   // 3 valores + ordem correta + 3 linhas no visor

/**
 * Lê o recorte do visor.
 *
 * Foto de celular quase nunca sai no esquadro, e alguns graus de inclinação já
 * bastam para embaralhar a segmentação em linhas. Em vez de estimar o ângulo
 * por fora — o que se mostrou frágil, porque a grade de pixels sempre favorece
 * o ângulo zero — a busca usa como critério o próprio resultado: testa vários
 * ângulos e as duas polaridades.
 *
 * A escolha final é por consenso, não pela melhor tentativa isolada. Um erro de
 * decodificação costuma aparecer num ângulo só, enquanto a leitura correta se
 * repete em vários — então somar a qualidade por resultado repetido separa
 * bem os dois casos.
 *
 * `onProgress` pode devolver uma promessa, e ela é aguardada: é assim que a
 * interface consegue repintar a barra no meio da busca.
 */
async function readMonitor(rgba, w, h, onProgress) {
  var gray = toGray(rgba, w, h);
  var tally = {}, tries = 0;
  var polarities = [0, 1], bestQ = -1;

  for (var p = 0; p < polarities.length; p++) {
    for (var i = 0; i < ANGLES.length; i++) {
      var deg = ANGLES[i];
      var g = deg === 0 ? gray : rotateGray(gray, w, h, deg);
      var lines = readDisplay(binarize(g, w, h, p === 1), w, h);

      var got = assign(lines.map(function (l) { return l.value; }));
      got.lines = lines.map(function (l) { return l.value; });
      got.angle = deg;
      got.inverted = p === 1;

      var q = quality(got);
      if (q > 0) {
        var key = got.sys + '/' + got.dia + '/' + got.pulse;
        var slot = tally[key];
        if (!slot) slot = tally[key] = { result: got, total: 0, hits: 0 };
        slot.total += q;
        slot.hits++;
        // Guarda a variante mais "reta": menos interpolação, menos artefato.
        if (Math.abs(deg) < Math.abs(slot.result.angle)) slot.result = got;
        if (slot.total > bestQ) bestQ = slot.total;
      }

      tries++;
      if (onProgress) await onProgress(tries / (ANGLES.length * polarities.length));
    }
    // Achou algo coerente já na primeira polaridade? A outra é a hipótese oposta
    // de cor do visor — não vale rodar e ainda arriscar um empate espúrio.
    if (bestQ >= PERFECT) break;
  }

  var winner = null;
  for (var k in tally) {
    var s = tally[k];
    if (!winner ||
        s.total > winner.total ||
        (s.total === winner.total && s.hits > winner.hits) ||
        (s.total === winner.total && s.hits === winner.hits &&
         Math.abs(s.result.angle) < Math.abs(winner.result.angle))) {
      winner = s;
    }
  }
  if (!winner) return { score: 0, sys: null, dia: null, pulse: null, lines: [], angle: 0 };

  winner.result.agreement = winner.hits;
  return winner.result;
}

root.OCR = {
  readMonitor: readMonitor, readDisplay: readDisplay, assign: assign,
  toGray: toGray, otsu: otsu, closing: closing, despeckle: despeckle,
  binarize: binarize, rotateGray: rotateGray, components: components,
  decodeDigit: decodeDigit
};

})(typeof module !== 'undefined' && module.exports ? module.exports : window);
