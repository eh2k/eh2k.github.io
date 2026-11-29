// break_pack.py in JavaScript (app/DRUMS/Breaks/break_pack.py, step for step): a WAV of a drum loop to the flash blob
// "!LOOP" of DRUMS/Breaks, in the browser (the Breaks extra: the loops of yaxu/clean-breaks, js/breaks.js) and under
// node. Python's rounding kept where it decides: round() half to even (pyRound), int() towards 0, % never negative
// (mod). The 32 loops of app/DRUMS/Breaks/loops/ come out byte for byte as the Python made them
// (node app/DRUMS/Breaks/break_pack_test.mjs). Only what the defaults and the Amen use: 2, 3, 4 bits of ADPCM (no
// raw --bits 16, no --pcm), a predictor of order 4 (or 2), the highs as noise, the peak as played at -1 dBFS.

export const BLOCK = 16;
export const SAMPLE_RATE = 48000;
export const MAX_STEPS = 128; // Breaks.cpp MAX_STEPS
const COEF_SUM_MAX = 15.5;

// Python's round(): half to even
function pyRound(x) {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5)
    return f + 1;
  if (d < 0.5)
    return f;
  return f % 2 == 0 ? f : f + 1;
}

const mod = (a, n) => ((a % n) + n) % n;
const SCALES = Array.from({ length: 32 }, (_, i) => Math.max(1, pyRound(2 ** (i / 2)))); // 3 dB steps, 1 ... 46341

// a WAV (16-bit PCM, mono or stereo) -> { rate, x: the samples mixed to mono, floats in int16 units }
export function readWav(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (tag(0) != "RIFF" || tag(8) != "WAVE")
    throw new Error("not a WAV");
  let fmt = null, data = null;
  for (let o = 12; o + 8 <= bytes.length;) {
    const id = tag(o), n = v.getUint32(o + 4, true);
    if (id == "fmt ")
      fmt = { format: v.getUint16(o + 8, true), ch: v.getUint16(o + 10, true), rate: v.getUint32(o + 12, true),
        bits: v.getUint16(o + 22, true) };
    else if (id == "data")
      data = { o: o + 8, n: Math.min(n, bytes.length - o - 8) };
    o += 8 + n + (n & 1);
  }
  if (!fmt || !data || (fmt.format != 1 && fmt.format != 0xFFFE) || fmt.bits != 16)
    throw new Error("a WAV of 16-bit PCM expected");
  const ch = fmt.ch, frames = Math.floor(data.n / 2 / ch), x = new Float64Array(frames);
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < ch; c++)
      s += v.getInt16(data.o + 2 * (i * ch + c), true);
    x[i] = s / ch;
  }
  return { rate: fmt.rate, x };
}

function besselI0(x) {
  let s = 1.0, t = 1.0, k = 1;
  while (t > 1e-12 * s) {
    const r = x / (2 * k);
    t *= r * r;
    s += t;
    k++;
  }
  return s;
}

// "0:4,4:15,12:25" -> [[16th, ms], ...] sorted, as a loop (the first again steps 16ths on)
export function parseWarp(spec, steps) {
  const m = spec.split(",").map((p) => p.split(":").map(Number)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return m.concat([[m[0][0] + steps, m[0][1]]]);
}

function warpMs(warp, u, steps) {
  if (!warp)
    return 0.0;
  if (u < warp[0][0])
    u += steps;
  for (let i = 0; i + 1 < warp.length; i++) {
    const [a, da] = warp[i], [b, db] = warp[i + 1];
    if (a <= u && u <= b)
      return b > a ? da + (db - da) * (u - a) / (b - a) : da;
  }
  return warp[warp.length - 1][1];
}

function resampleLoop(x, nOut, pos, zeros = 16, beta = 8.0, cutoff = 0.45) {
  const nIn = x.length;
  const ratio = nIn / nOut;
  const fc = cutoff * Math.min(1.0, 1.0 / ratio);
  const half = zeros / (2 * fc);
  const res = 256;
  const i0b = besselI0(beta);
  const nt = Math.trunc(half * res) + 2;
  const table = new Float64Array(nt);
  for (let k = 0; k < nt; k++) {
    const t = k / res;
    if (t >= half) {
      table[k] = 0.0;
      continue;
    }
    const s = 2 * fc * (t ? Math.sin(2 * Math.PI * fc * t) / (2 * Math.PI * fc * t) : 1.0);
    const w = t / half;
    table[k] = s * besselI0(beta * Math.sqrt(1 - w * w)) / i0b;
  }
  const out = new Float64Array(nOut);
  for (let n = 0; n < nOut; n++) {
    const t = pos ? pos(n) : n * ratio;
    const lo = Math.ceil(t - half), hi = Math.floor(t + half);
    let acc = 0.0;
    for (let i = lo; i <= hi; i++) {
      const d = Math.abs(i - t) * res;
      const j = Math.trunc(d);
      const f = d - j;
      acc += x[i >= 0 && i < nIn ? i : mod(i, nIn)] * (table[j] + (table[j + 1] - table[j]) * f);
    }
    out[n] = acc;
  }
  return out;
}

// "0-15,16-17@30,2-15,32-63" -> [[16th, ms], ...] a step each; none: all 16ths as recorded
export function parseMap(spec, steps) {
  if (!spec)
    return Array.from({ length: steps }, (_, k) => [k, 0.0]);
  const m = [];
  for (const part0 of spec.split(",")) {
    const [part, ms] = part0.split("@");
    const [a, b] = part.split("-").map(Number);
    const hi = Number.isFinite(b) ? b : a;
    if (!(0 <= a && a <= hi && hi < steps))
      throw new Error(`map: ${part} not in the 16ths 0 ... ${steps - 1}`);
    for (let k = a; k <= hi; k++)
      m.push([k, Number(ms || 0)]);
  }
  if (m.length < 1 || m.length > MAX_STEPS)
    throw new Error(`map: ${m.length} steps, not 1 ... ${MAX_STEPS}`);
  return m;
}

function fitPredictors2(sig, n = 8, iters = 30) {
  const pts = [];
  for (let b = BLOCK * 2; b < sig.length - BLOCK; b += BLOCK) {
    const seg = sig.subarray(b - 2, b + BLOCK);
    let r0 = 0, r11 = 0, r22 = 0, r12 = 0, p1 = 0, p2 = 0;
    for (let i = 2; i < seg.length; i++)
      r0 += seg[i] * seg[i];
    for (let i = 2; i < seg.length; i++)
      r11 += seg[i - 1] * seg[i - 1];
    for (let i = 2; i < seg.length; i++)
      r22 += seg[i - 2] * seg[i - 2];
    for (let i = 2; i < seg.length; i++)
      r12 += seg[i - 1] * seg[i - 2];
    for (let i = 2; i < seg.length; i++)
      p1 += seg[i] * seg[i - 1];
    for (let i = 2; i < seg.length; i++)
      p2 += seg[i] * seg[i - 2];
    r0 += 1e-9, r11 += 1e-9, r22 += 1e-9;
    const det = r11 * r22 - r12 * r12;
    if (Math.abs(det) < 1e-9)
      continue;
    const c1 = (p1 * r22 - p2 * r12) / det, c2 = (p2 * r11 - p1 * r12) / det;
    if (Math.abs(c1) > 1.99 || Math.abs(c2) > 0.99)
      continue;
    pts.push([c1, c2, r0]);
  }
  let cent = [[0.0, 0.0], [0.9375, 0.0], [1.90625, -0.9375], [1.796875, -0.8125], [1.53125, -0.859375], [1.2, -0.4],
    [0.5, 0.0], [1.95, -0.97]].slice(0, n);
  for (let it = 0; it < iters; it++) {
    const acc = cent.map(() => [0.0, 0.0, 0.0]);
    for (const [c1, c2, w] of pts) {
      let k = 0, best = Infinity;
      for (let j = 0; j < cent.length; j++) {
        const d1 = c1 - cent[j][0], d2 = c2 - cent[j][1], d = d1 * d1 + d2 * d2;
        if (d < best)
          best = d, k = j;
      }
      acc[k][0] += c1 * w;
      acc[k][1] += c2 * w;
      acc[k][2] += w;
    }
    cent = acc.map(([a, b, w], j) => (w > 0 ? [a / w, b / w] : cent[j]));
  }
  cent[0] = [0.0, 0.0];
  return cent.map(([c1, c2]) => [pyRound(c1 * 4096), pyRound(c2 * 4096)]);
}

function solve(m, y) {
  const n = y.length;
  const a = m.map((row, i) => row.concat([y[i]]));
  for (let i = 0; i < n; i++) {
    let piv = i;
    for (let r = i + 1; r < n; r++)
      if (Math.abs(a[r][i]) > Math.abs(a[piv][i]))
        piv = r;
    [a[i], a[piv]] = [a[piv], a[i]];
    if (Math.abs(a[i][i]) < 1e-9)
      return null;
    for (let r = 0; r < n; r++)
      if (r != i) {
        const f = a[r][i] / a[i][i];
        for (let c = i; c <= n; c++)
          a[r][c] -= f * a[i][c];
      }
  }
  return a.map((row, i) => row[n] / row[i]);
}

function fitPredictorsN(sig, order, n = 8, iters = 25) {
  const pts = [];
  for (let b = order + BLOCK; b < sig.length - BLOCK; b += BLOCK) {
    const seg = sig.subarray(b - order, b + BLOCK);
    const m = [];
    for (let a = 0; a < order; a++) {
      const row = [];
      for (let c = 0; c < order; c++) {
        let s = 0;
        for (let i = order; i < seg.length; i++)
          s += seg[i - 1 - a] * seg[i - 1 - c];
        row.push(s + (a == c ? 1e-3 : 0));
      }
      m.push(row);
    }
    const y = [];
    for (let a = 0; a < order; a++) {
      let s = 0;
      for (let i = order; i < seg.length; i++)
        s += seg[i] * seg[i - 1 - a];
      y.push(s);
    }
    const c = solve(m, y);
    if (c == null)
      continue;
    let sum = 0;
    for (const v of c)
      sum += Math.abs(v);
    if (sum > COEF_SUM_MAX)
      continue;
    let w = 0;
    for (let i = order; i < seg.length; i++)
      w += seg[i] * seg[i];
    pts.push([c, w]);
  }
  let cent = [new Array(order).fill(0.0)];
  for (let i = 1; i < n; i++)
    cent.push(pts[(i * 977) % pts.length][0]);
  for (let it = 0; it < iters; it++) {
    const acc = cent.map(() => new Array(order + 1).fill(0.0));
    for (const [c, w] of pts) {
      let k = 0, best = Infinity;
      for (let j = 0; j < n; j++) {
        let d = 0;
        for (let q = 0; q < order; q++) {
          const e = c[q] - cent[j][q];
          d += e * e;
        }
        if (d < best)
          best = d, k = j;
      }
      for (let q = 0; q < order; q++)
        acc[k][q] += c[q] * w;
      acc[k][order] += w;
    }
    cent = acc.map((a, j) => (a[order] > 0 ? a.slice(0, order).map((v) => v / a[order]) : cent[j]));
  }
  cent[0] = new Array(order).fill(0.0);
  return cent.map((c) => {
    const q = c.map((v) => pyRound(v * 4096));
    if (q.reduce((s, v) => s + Math.abs(v), 0) * 32768 >= 2 ** 31)
      throw new Error("predictor sum");
    return q;
  });
}

const clamp16 = (v) => (v < -32768 ? -32768 : v > 32767 ? 32767 : v);
export const blockBytes = (bits) => (bits == 16 ? BLOCK * 2 : 1 + (BLOCK * bits) / 8);

// the stored samples -> { data, hist (the predictor's samples before each slice, the last first), dec }. The
// predictor's samples in place (a shift, the newest first), the candidates' codes and samples in buffers: the same
// arithmetic as break_pack.py encode() (break_pack_test.mjs: the same bytes), without an array per sample
function encode(sig, coefs, bits, sliceLen) {
  const qmax = (1 << (bits - 1)) - 1, qmin = -(1 << (bits - 1));
  const order = coefs[0].length;
  const bpb = blockBytes(bits);
  const data = new Uint8Array((sig.length / BLOCK) * bpb);
  const hist = [], dec = new Int32Array(sig.length);
  const h = new Array(order).fill(0); // the samples before the block, the last first
  const a = new Array(order); // a candidate's predictor samples
  const pred = (c) => {
    let s = 0;
    for (let k = 0; k < order; k++)
      s += c[k] * a[k];
    return s >> 12;
  };
  const push = (s) => { // s in front, the oldest out
    for (let k = order - 1; k > 0; k--)
      a[k] = a[k - 1];
    a[0] = s;
  };
  const codes = new Int32Array(BLOCK), out = new Int32Array(BLOCK);
  const bestCodes = new Int32Array(BLOCK), bestOut = new Int32Array(BLOCK);
  for (let b = 0, o = 0; b < sig.length; b += BLOCK, o += bpb) {
    if (b % sliceLen == 0)
      hist.push(h.slice());
    let bestErr = 0, bestP = 0, bestSi = 0, found = false;
    for (let p = 0; p < coefs.length; p++) {
      const c = coefs[p];
      for (let k = 0; k < order; k++)
        a[k] = h[k];
      let emax = 0.0;
      for (let i = b; i < b + BLOCK; i++) {
        const v = sig[i];
        emax = Math.max(emax, Math.abs(v - pred(c)));
        push(clamp16(pyRound(v)));
      }
      let si0 = 0;
      while (si0 < 31 && SCALES[si0] * (qmax + 0.5) < emax)
        si0++;
      for (let si = si0 - 1; si <= si0 + 1; si++) {
        if (si < 0 || si > 31)
          continue;
        const sc = SCALES[si];
        for (let k = 0; k < order; k++)
          a[k] = h[k];
        let err = 0.0, n = 0;
        for (let i = b; i < b + BLOCK; i++) {
          const v = sig[i];
          const pr = pred(c);
          let q = Math.floor((v - pr) / sc);
          q = q < qmin ? qmin : q > qmax ? qmax : q;
          const s = clamp16(pr + (((2 * q + 1) * sc) >> 1));
          err += (v - s) * (v - s);
          codes[n] = q;
          out[n++] = s;
          push(s);
          if (found && err >= bestErr)
            break;
        }
        if (!found || (n == BLOCK && err < bestErr)) {
          // the first candidate is taken even when cut short (it is not: no best before it to cut it)
          found = true;
          bestErr = err, bestP = p, bestSi = si;
          bestCodes.set(codes);
          bestOut.set(out);
        }
      }
    }
    data[o] = (bestP << 5) | bestSi;
    for (let j = 0, bit = 0; j < BLOCK; j++, bit += bits) { // the codes, LSB first
      const c = bestCodes[j] & ((1 << bits) - 1);
      for (let k = 0; k < bits; k++)
        if (c & (1 << k))
          data[o + 1 + ((bit + k) >> 3)] |= 1 << ((bit + k) & 7);
    }
    dec.set(bestOut, b);
    for (let k = 0; k < order; k++) // the block's last samples, the last first (order <= BLOCK)
      h[k] = bestOut[BLOCK - 1 - k];
  }
  return { data, hist, dec };
}

function snrDb(ref, x) {
  let e = 0, s = 0;
  for (let i = 0; i < ref.length; i++)
    e += (ref[i] - x[i]) * (ref[i] - x[i]), s += ref[i] * ref[i];
  return 10 * Math.log10(s / (e + 1e-9));
}

// --- the highs (break_pack.py: --hf)
const HF_Q = [0.5411961, 1.306563];

function biquadCoefs(kind, f, fs, q) {
  const w = (2 * Math.PI * f) / fs;
  const c = Math.cos(w), a = Math.sin(w) / (2 * q);
  const [b0, b1, b2] = kind == "lp" ? [(1 - c) / 2, 1 - c, (1 - c) / 2] : [(1 + c) / 2, -(1 + c), (1 + c) / 2];
  const a0 = 1 + a;
  return [b0 / a0, b1 / a0, b2 / a0, (-2 * c) / a0, (1 - a) / a0];
}

function butter4(sig, kind, f, fs) {
  for (const q of HF_Q) {
    const [b0, b1, b2, a1, a2] = biquadCoefs(kind, f, fs, q);
    const out = new Float64Array(sig.length);
    let z1 = 0.0, z2 = 0.0;
    for (let i = 0; i < sig.length; i++) {
      const v = sig[i], y = b0 * v + z1;
      z1 = b1 * v - a1 * y + z2;
      z2 = b2 * v - a2 * y;
      out[i] = y;
    }
    sig = out;
  }
  return sig;
}

function noise(n, seed = 22222) {
  const out = new Float64Array(n);
  let s = seed >>> 0;
  for (let i = 0; i < n; i++) {
    s = (s ^ (s << 13)) >>> 0;
    s = (s ^ (s >>> 17)) >>> 0;
    s = (s ^ (s << 5)) >>> 0;
    out[i] = (s >= 2 ** 31 ? s - 2 ** 32 : s) / 2147483648.0;
  }
  return out;
}

function energy(sig, a = 0, b = sig.length) {
  let s = 0;
  for (let i = a; i < b; i++)
    s += sig[i] * sig[i];
  return s / Math.max(1, b - a);
}

// the noise's lowpasses of hfFit(): [[f2, share, norm], ...], by cutoff; the same for every loop of a rate (the noise
// and its filters do not depend on the loop), so made once (the same values: the loops' bytes stay)
const _noiseSweeps = new Map();
function noiseSweep(cutoff) {
  if (!_noiseSweeps.has(cutoff)) {
    const hpN = butter4(noise(48000), "hp", cutoff, SAMPLE_RATE), sweep = [];
    for (let f2 = cutoff * 1.1; f2 < 20000; f2 += 250) {
      const lpN = butter4(hpN, "lp", f2, SAMPLE_RATE);
      sweep.push([f2, energy(butter4(lpN, "lp", 1.6 * cutoff, SAMPLE_RATE)) / energy(lpN),
        1 / Math.sqrt(energy(lpN, 4800))]);
    }
    _noiseSweeps.set(cutoff, sweep);
  }
  return _noiseSweeps.get(cutoff);
}

function hfFit(src, rateIn, cutoff) {
  const hp = butter4(src, "hp", cutoff, rateIn);
  const shareSrc = energy(butter4(hp, "lp", 1.6 * cutoff, rateIn)) / energy(hp);
  let best = null;
  for (const [f2, share, norm] of noiseSweep(cutoff)) {
    const d = Math.abs(10 * Math.log10(share / shareSrc));
    if (best == null || d < best[0])
      best = [d, f2, norm];
  }
  return { hp, lp: best[1], norm: best[2] };
}

function hfLevels(hp, nOut, sliceLen, starts, pos, step) {
  const span = hp.length / nOut;
  pos ??= (n) => n * span;
  const eng = [];
  for (const st of starts)
    for (let j = 0; j < sliceLen; j += BLOCK) {
      const a = Math.trunc(pos(st + j));
      const b = Math.max(a + 1, Math.trunc(pos(st + j + BLOCK)));
      let s = 0;
      for (let i = a; i < b; i++)
        s += hp[i % hp.length] * hp[i % hp.length];
      eng.push(s / Math.max(1, b - a));
    }
  const lev = [];
  for (let i = 0; i < eng.length; i += step) {
    const part = eng.slice(i, i + step);
    lev.push(Math.sqrt(part.reduce((s, v) => s + v, 0) / part.length));
  }
  const e0 = Math.max(...lev) / 2 ** 7;
  const q = lev.map((e) => (e < e0 * 2 ** -0.25 ? 0 : Math.min(15, Math.max(1, pyRound(2 * Math.log2(e / e0)) + 1))));
  return { e0, q };
}

const hfLevel = (e0, q) => (q == 0 ? 0.0 : e0 * 2 ** ((q - 1) / 2));

// the app's interpolation (break_kernel.h)
const KERNEL_TAPS = 16, KERNEL_PHASES = 64, KERNEL_ONE = 16384;
const KERNEL = (() => {
  const half = KERNEL_TAPS / 2, beta = 7.0, fc = 0.45, i0b = besselI0(beta);
  const rows = [];
  for (let p = 0; p <= KERNEL_PHASES / 2; p++) {
    const f = p / KERNEL_PHASES, row = [];
    for (let k = -half + 1; k <= half; k++) {
      const d = k - f;
      const s = 2 * fc * (d ? Math.sin(2 * Math.PI * fc * d) / (2 * Math.PI * fc * d) : 1.0);
      const w = d / half;
      row.push(s * besselI0(beta * Math.sqrt(Math.max(0.0, 1 - w * w))) / i0b);
    }
    const g = row.reduce((a, v) => a + v, 0);
    const q = row.map((v) => pyRound((v / g) * KERNEL_ONE));
    let mx = 0;
    for (let i = 1; i < KERNEL_TAPS; i++)
      if (q[i] > q[mx])
        mx = i;
    q[mx] += KERNEL_ONE - q.reduce((a, v) => a + v, 0);
    rows.push(q);
  }
  return rows;
})();

// the kernel's row of each phase 0 ... KERNEL_PHASES, those over the half the mirrored ones (made once, not per sample)
const KERNEL_ROWS = Array.from({ length: KERNEL_PHASES + 1 },
  (_, p) => (p <= KERNEL_PHASES / 2 ? KERNEL[p] : KERNEL[KERNEL_PHASES - p].slice().reverse()));

function interp(x, t) {
  const n = x.length, i = Math.floor(t);
  const p = Math.trunc((t - i) * KERNEL_PHASES + 0.5);
  const h = KERNEL_ROWS[p];
  const i0 = i - KERNEL_TAPS / 2 + 1;
  let acc = 0;
  if (i0 >= 0 && i0 + KERNEL_TAPS <= n) // the taps inside the loop: no wrap
    for (let k = 0; k < KERNEL_TAPS; k++)
      acc += x[i0 + k] * h[k];
  else
    for (let k = 0; k < KERNEL_TAPS; k++)
      acc += x[mod(i0 + k, n)] * h[k];
  return acc / KERNEL_ONE;
}

// the app's sound at the loop's own tempo, 48 kHz (break_pack.py play())
export function play(r) {
  const x = r.played, inc = r.rate / SAMPLE_RATE, n = Math.trunc(x.length / inc);
  const out = new Float64Array(n);
  for (let k = 0; k < n; k++)
    out[k] = interp(x, k * inc);
  if (r.hf) {
    const hf = r.hf, perSlice = r.slice / BLOCK, lev = [];
    for (let s = 0; s < r.map.length; s++)
      for (let b = 0; b < perSlice; b++)
        lev.push(hfLevel(hf.e0, hf.q[Math.floor((r.map[s] * perSlice + b) / hf.step)]));
    const nz = butter4(butter4(noise(n), "hp", hf.cutoff, SAMPLE_RATE), "lp", hf.lp, SAMPLE_RATE);
    const nb = lev.length;
    for (let k = 0; k < n; k++) {
      const u = (k * inc) / BLOCK - 0.5, j = Math.floor(u), f = u - j;
      const e = lev[mod(j, nb)] + (lev[mod(j + 1, nb)] - lev[mod(j, nb)]) * f;
      out[k] += nz[k] * e * hf.norm;
    }
  }
  return out;
}

// break_pack.py attack_leads(): each stored 16th's lead, blocks (the attack before its start)
const LEAD_S = 0.012;
function attackLeads(sig, starts, cont, rate) {
  const n = sig.length, b = Math.max(1, Math.floor(Math.trunc(LEAD_S * rate) / BLOCK));
  const level = (st, j) => {
    let s = 0.0;
    for (let m = st + j * BLOCK; m < st + (j + 1) * BLOCK; m++) {
      const d = sig[mod(m, n)] - sig[mod(m - 1, n)];
      s += d * d;
    }
    return s;
  };
  return starts.map((st, i) => {
    if (!cont[mod(i - 1, starts.length)])
      return 0;
    let base = 0;
    for (let j = -b - 4; j < -b; j++)
      base += level(st, j);
    base /= 4;
    let peak = -Infinity;
    for (let j = -b; j < 2; j++)
      peak = Math.max(peak, level(st, j));
    if (!(peak > 8 * base))
      return 0;
    const thr = Math.max(4 * base, peak / 16);
    for (let j = -b; j < 0; j++)
      if (level(st, j) > thr)
        return -j;
    return 0;
  });
}

// break_pack.py pack(): src the loop (its srcSteps 16ths), stepsMap of parseMap()
function pack(src, rateIn, sliceLen, bits, stepsMap, srcSteps, hf, order, warp, hfStep) {
  const nOut = srcSteps * sliceLen;
  const pos = warp ? (n) => (n / nOut + (warpMs(warp, (n * srcSteps) / nOut, srcSteps) * rateIn) / 1000 / src.length) *
    src.length : null;
  const sig = resampleLoop(src, nOut, pos);
  const rate = (nOut * rateIn) / src.length;
  const key = ([k, ms]) => `${k}:${ms}`;
  const stored = [...new Map(stepsMap.map((s) => [key(s), s])).values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const starts = stored.map(([k, ms]) => k * sliceLen + pyRound((ms * rate) / 1000));
  const storeSig = new Float64Array(stored.length * sliceLen);
  starts.forEach((st, s) => {
    for (let i = 0; i < sliceLen; i++)
      storeSig[s * sliceLen + i] = sig[mod(st + i, nOut)];
  });
  const cont = stored.map(([k, ms], i) => {
    const [k2, ms2] = stored[(i + 1) % stored.length];
    return k2 == (k + 1) % srcSteps && ms2 == ms;
  });
  const coefs = order == 2 ? fitPredictors2(storeSig) : fitPredictorsN(storeSig, order);
  const { data, hist, dec } = encode(storeSig, coefs, bits, sliceLen);
  const index = new Map(stored.map((s, i) => [key(s), i]));
  const smap = stepsMap.map((s) => index.get(key(s)));
  const played = new Int32Array(smap.length * sliceLen);
  smap.forEach((i, s) => played.set(dec.subarray(i * sliceLen, (i + 1) * sliceLen), s * sliceLen));
  // the leads and the decoder's samples before each lead's start (a lead 0: the 16th's own hist)
  const lead = attackLeads(sig, starts, cont, rate), total = stored.length * sliceLen;
  const leadHist = lead.map((l, i) => (l ? hist[i].map((_, k) => dec[mod(i * sliceLen - l * BLOCK - 1 - k, total)]) :
    hist[i]));
  const r = { rate, slice: sliceLen, bits, coefs, data, hist, map: smap, cont, lead, leadHist, stored: stored.length,
    played,
    snr: snrDb(Array.from(storeSig, pyRound), dec), hf: null };
  if (hf) {
    const cutoff = 0.45 * rate;
    const { hp, lp, norm } = hfFit(src, rateIn, cutoff);
    const { e0, q } = hfLevels(hp, nOut, sliceLen, starts, pos, hfStep);
    r.hf = { cutoff, lp, norm, e0, q, step: hfStep };
  }
  return r;
}

function peaks128(played) {
  const n = played.length, out = new Uint8Array(128);
  for (let c = 0; c < 128; c++) {
    const a = Math.floor((c * n) / 128), b = Math.max(a + 1, Math.floor(((c + 1) * n) / 128));
    let m = 0;
    for (let i = a; i < b; i++)
      m = Math.max(m, Math.abs(played[i]));
    out[c] = Math.min(127, m >> 8);
  }
  return out;
}

const HEADER_SIZE = 88; // version 2: the leads (version 1: 80, without them)

// break_pack.py write_blob(): the header (Breaks.cpp loop_header), the tables each on 4 bytes, the info
export function writeBlob(r, info) {
  const order = r.coefs[0].length, hf = r.hf, q = hf ? hf.q : [];
  const i16 = (values) => {
    const b = new Uint8Array(values.length * 2), v = new DataView(b.buffer);
    values.forEach((x, i) => v.setInt16(2 * i, x, true));
    return b;
  };
  const nib = new Uint8Array(Math.ceil(q.length / 2));
  for (let i = 0; i < q.length; i += 2)
    nib[i / 2] = q[i] | ((i + 1 < q.length ? q[i + 1] : 0) << 4);
  const tables = [Uint8Array.from(r.map), Uint8Array.from(r.cont, (c) => (c ? 1 : 0)), i16(r.coefs.flat()),
    i16(r.hist.flat()), peaks128(r.played), nib, r.data, new TextEncoder().encode(info + "\0"),
    Uint8Array.from(r.lead), i16(r.leadHist.flat())];
  const offs = [];
  let size = HEADER_SIZE;
  for (const t of tables) {
    size += mod(-size, 4);
    offs.push(size);
    size += t.length;
  }
  const blob = new Uint8Array(size), v = new DataView(blob.buffer);
  tables.forEach((t, i) => blob.set(t, offs[i]));
  blob.set(new TextEncoder().encode("!LOOP"), 0);
  v.setUint8(5, 2);
  v.setUint16(6, HEADER_SIZE, true);
  v.setFloat32(8, r.rate, true);
  v.setUint16(12, r.slice, true);
  [r.map.length, r.stored, r.bits, order, BLOCK, blockBytes(r.bits), hf ? hf.step : 0]
    .forEach((x, i) => v.setUint8(14 + i, x));
  [hf ? hf.cutoff : 0, hf ? hf.lp : 0, hf ? hf.norm : 0, hf ? hf.e0 : 0]
    .forEach((x, i) => v.setFloat32(24 + 4 * i, x, true));
  [offs[0], offs[1], offs[2], offs[3], offs[4], offs[5], offs[6], r.data.length, offs[7], size, offs[8], offs[9]]
    .forEach((x, i) => v.setUint32(40 + 4 * i, x, true));
  return blob;
}

// the 16ths of a loop from its length: 1, 2, 4 or 8 bars, the one at 75 ... 140 BPM (else the one nearest 110)
export function guessSteps(seconds) {
  let best = 16, bestD = Infinity;
  for (const bars of [1, 2, 4, 8]) {
    const bpm = (240 * bars) / seconds;
    const d = bpm >= 75 && bpm <= 140 ? 0 : Math.abs(bpm - 110);
    if (d < bestD)
      best = 16 * bars, bestD = d;
  }
  return best;
}

// break_pack.py main(): a WAV's bytes and the options (steps, slice or rate, bits, order, map, warp, hf, hfStep, peak,
// gain, name: the WAV's name in the info) -> { blob, info, steps, stored, rate, slice, snr, peakDb, gainDb, sound }:
// sound the app's sound at the loop's own tempo (play(): 48 kHz, int16 units; the Breaks extra's preview), made when
// asked for unless --peak made it already. onProgress(text) between the passes (a browser's page may show it)
export function packLoop(wavBytes, opts = {}) {
  const { rate: rateIn, x: src } = readWav(wavBytes);
  const steps = opts.steps ?? guessSteps(src.length / rateIn);
  if (!(steps >= 1 && steps <= 255))
    throw new Error("steps: 1 ... 255");
  const bits = opts.bits ?? 3, order = opts.order ?? 4, hfStep = opts.hfStep ?? 1, hf = opts.hf ?? true;
  const rate = opts.rate ?? 11025.0;
  const sliceLen = opts.slice ?? Math.max(BLOCK, pyRound((rate * src.length) / rateIn / steps / BLOCK) * BLOCK);
  if (sliceLen % BLOCK || sliceLen > 65535)
    throw new Error(`slice: a multiple of ${BLOCK}, under 65536`);
  const stepsMap = parseMap(opts.map, steps);
  const warp = opts.warp ? parseWarp(opts.warp, steps) : null;
  const run = (g) => pack(src.map((v) => v * g), rateIn, sliceLen, bits, stepsMap, steps, hf, order, warp, hfStep);
  let gain, r, peak = null, sound = null;
  if (opts.gain != null) {
    gain = 10 ** (opts.gain / 20);
    r = run(gain);
  } else {
    const target = 10 ** ((opts.peak ?? -1.0) / 20) * 32768;
    let m = 0;
    for (const v of src)
      m = Math.max(m, Math.abs(v));
    gain = target / Math.max(1.0, m);
    for (let pass = 0; pass < 2; pass++) {
      opts.onProgress?.(pass ? "packing again at the level found" : "packing");
      r = run(gain);
      sound = play(r);
      peak = 0;
      for (const v of sound)
        peak = Math.max(peak, Math.abs(v));
      if (Math.abs(20 * Math.log10(peak / target)) <= 0.2)
        break;
      gain *= target / peak;
    }
  }
  if (r.stored > 255)
    throw new Error(`${r.stored} 16ths stored, at most 255`);
  const info = ["break_pack.py", opts.name ?? "loop.wav", "--steps", steps, "--slice", sliceLen, "--bits", bits,
    "--order", order].concat(opts.map ? ["--map", opts.map] : [], opts.warp ? ["--warp", opts.warp] : [],
    hf ? ["--hf"] : [], hf && hfStep != 1 ? ["--hf-step", hfStep] : [],
    ["--gain", (20 * Math.log10(gain)).toFixed(2)]).join(" ");
  return { blob: writeBlob(r, info), info, steps, stored: r.stored, rate: r.rate, slice: sliceLen, snr: r.snr,
    peakDb: peak != null ? 20 * Math.log10(peak / 32768) : null, gainDb: 20 * Math.log10(gain),
    get sound() {
      return (sound ??= play(r));
    } };
}
