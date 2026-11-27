// png-squeeze-01: lossless PNG re-encoder.
// Reads /input/<id>/image.png (1280x720 RGBA stored PNG), writes a much smaller
// lossless PNG to /output/<id>/image.png. Node 22 stdlib only, deterministic.
import { inflateSync, deflateSync, constants as Z } from 'node:zlib';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const W = 1280, H = 720;
const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---- CRC-32 (PNG) ----
const CRC_T = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(b, s, e) {
  let c = -1;
  for (let i = s; i < e; i++) c = CRC_T[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

// ---- PNG chunk writer (IHDR, PLTE, tRNS, IDAT, IEND only) ----
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}
function pngFile(ctype, plte, trns, idat) {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, W); v.setUint32(4, H);
  ihdr[8] = 8; ihdr[9] = ctype; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr)];
  if (plte) parts.push(chunk('PLTE', plte));
  if (trns) parts.push(chunk('tRNS', trns));
  parts.push(chunk('IDAT', idat));
  parts.push(chunk('IEND', new Uint8Array(0)));
  let n = 0; for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return Buffer.from(out);
}

// ---- PNG decoder: stored RGBA input (generic bit depth 8, types 0/2/3/4/6) ----
function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}
function decodePng(buf) {
  let off = 8, w = 0, h = 0, ctype = 6, idat = [];
  let plte = null, trns = null;
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4); ctype = data[9];
    } else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  const stride = w * ch;
  const rgba = new Uint8Array(w * h * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0;
      const b = prev[x], c = x >= ch ? prev[x - ch] : 0;
      let val = row[x];
      if (f === 1) val = (val + a) & 0xff;
      else if (f === 2) val = (val + b) & 0xff;
      else if (f === 3) val = (val + ((a + b) >> 1)) & 0xff;
      else if (f === 4) val = (val + paeth(a, b, c)) & 0xff;
      cur[x] = val;
    }
    // expand to RGBA
    const o = y * w * 4;
    if (ctype === 6) rgba.set(cur, o);
    else if (ctype === 2) {
      for (let x = 0; x < w; x++) {
        rgba[o + x * 4] = cur[x * 3]; rgba[o + x * 4 + 1] = cur[x * 3 + 1];
        rgba[o + x * 4 + 2] = cur[x * 3 + 2]; rgba[o + x * 4 + 3] = 255;
      }
    } else if (ctype === 0) {
      for (let x = 0; x < w; x++) {
        const g = cur[x];
        rgba[o + x * 4] = g; rgba[o + x * 4 + 1] = g; rgba[o + x * 4 + 2] = g; rgba[o + x * 4 + 3] = 255;
      }
    } else if (ctype === 4) {
      for (let x = 0; x < w; x++) {
        const g = cur[x * 2];
        rgba[o + x * 4] = g; rgba[o + x * 4 + 1] = g; rgba[o + x * 4 + 2] = g; rgba[o + x * 4 + 3] = cur[x * 2 + 1];
      }
    } else if (ctype === 3) {
      for (let x = 0; x < w; x++) {
        const idx = cur[x] * 3;
        rgba[o + x * 4] = plte[idx]; rgba[o + x * 4 + 1] = plte[idx + 1];
        rgba[o + x * 4 + 2] = plte[idx + 2];
        rgba[o + x * 4 + 3] = trns && idx / 3 < trns.length ? trns[idx / 3] : 255;
      }
    }
    prev = cur;
  }
  return rgba;
}

// ---- image analysis ----
function analyse(rgba) {
  const counts = new Map();
  let grey = true, opaque = true, semi = false;
  const n = rgba.length / 4;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2], a = rgba[i * 4 + 3];
    if (r !== g || g !== b) grey = false;
    if (a !== 255) opaque = false;
    if (a > 0 && a < 255) semi = true;
    const key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
    const c = counts.get(key);
    if (c === undefined) {
      if (counts.size >= 257) { counts.set(-1, 1); } // marker: too many
      else counts.set(key, 1);
    } else counts.set(key, c + 1);
  }
  return { counts, grey, opaque, semi, tooMany: counts.has(-1) };
}

// ---- filters: write filtered row into dst (dst[0] = filter byte) ----
function filterRow(dst, src, prev, bpp, f) {
  dst[0] = f;
  const n = src.length;
  if (f === 0) { dst.set(src, 1); return; }
  for (let x = 0; x < n; x++) {
    const a = x >= bpp ? src[x - bpp] : 0;
    const b = prev ? prev[x] : 0;
    const c = x >= bpp && prev ? prev[x - bpp] : 0;
    let p = 0;
    if (f === 1) p = a;
    else if (f === 2) p = b;
    else if (f === 3) p = (a + b) >> 1;
    else p = paeth(a, b, c);
    dst[x + 1] = (src[x] - p) & 0xff;
  }
}
function rowCost(src, prev, bpp, f) {
  // sum of |signed byte| of the filtered row (libpng-style heuristic)
  let s = 0;
  const n = src.length;
  for (let x = 0; x < n; x++) {
    const a = x >= bpp ? src[x - bpp] : 0;
    const b = prev ? prev[x] : 0;
    const c = x >= bpp && prev ? prev[x - bpp] : 0;
    let p = 0;
    if (f === 1) p = a;
    else if (f === 2) p = b;
    else if (f === 3) p = (a + b) >> 1;
    else if (f === 4) p = paeth(a, b, c);
    let d = (src[x] - p) & 0xff;
    if (d >= 128) d -= 256;
    s += d < 0 ? -d : d;
  }
  return s;
}

// Build one candidate encoding: raw scanlines (no filter byte) per row.
// Returns { ctype, bpp, rows: Uint8Array (H*stride), plte?, trns? }
function buildEncoding(rgba, an, mode) {
  const strideOf = (bpp) => W * bpp;
  if (mode.kind === 'pal') {
    // palette from counts, ordered per mode.order
    const entries = [];
    for (const [key, count] of an.counts) {
      if (key === -1) continue;
      entries.push({ key, count, r: (key >>> 24) & 0xff, g: (key >>> 16) & 0xff, b: (key >>> 8) & 0xff, a: key & 0xff });
    }
    const lum = (e) => 0.299 * e.r + 0.587 * e.g + 0.114 * e.b;
    entries.sort((x, y) => {
      const tx = x.a < 255 ? 0 : 1, ty = y.a < 255 ? 0 : 1;
      if (tx !== ty) return tx - ty;
      if (mode.order === 'count') return y.count - x.count || x.key - y.key;
      return lum(x) - lum(y) || x.key - y.key;
    });
    const idx = new Map();
    const plte = new Uint8Array(entries.length * 3);
    const trns = new Uint8Array(entries.length);
    let hasAlpha = false, trnsLen = 0;
    entries.forEach((e, i) => {
      idx.set(e.key, i);
      plte[i * 3] = e.r; plte[i * 3 + 1] = e.g; plte[i * 3 + 2] = e.b;
      trns[i] = e.a;
      if (e.a < 255) { hasAlpha = true; trnsLen = i + 1; }
    });
    const rows = new Uint8Array(H * W);
    const n = W * H;
    for (let i = 0; i < n; i++) {
      const key = ((rgba[i * 4] << 24) | (rgba[i * 4 + 1] << 16) | (rgba[i * 4 + 2] << 8) | rgba[i * 4 + 3]) >>> 0;
      rows[i] = idx.get(key);
    }
    return { ctype: 3, bpp: 1, rows, plte, trns: hasAlpha ? trns.subarray(0, trnsLen) : null };
  }
  if (mode.kind === 'grey') {
    const bpp = mode.alpha ? 2 : 1;
    const rows = new Uint8Array(H * W * bpp);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      rows[i * bpp] = rgba[i * 4];
      if (mode.alpha) rows[i * bpp + 1] = rgba[i * 4 + 3];
    }
    let trns = null;
    if (mode.trnsKey !== undefined) {
      trns = new Uint8Array(2);
      trns[0] = 0; trns[1] = mode.trnsKey;
    }
    return { ctype: mode.alpha ? 4 : 0, bpp, rows, plte: null, trns };
  }
  // rgb / rgba
  const bpp = mode.alpha ? 4 : 3;
  const rows = new Uint8Array(H * W * bpp);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    rows[i * bpp] = rgba[i * 4]; rows[i * bpp + 1] = rgba[i * 4 + 1]; rows[i * bpp + 2] = rgba[i * 4 + 2];
    if (mode.alpha) rows[i * bpp + 3] = rgba[i * 4 + 3];
  }
  let trns = null;
  if (mode.trnsKey !== undefined) {
    trns = new Uint8Array(6);
    trns[0] = 0; trns[1] = (mode.trnsKey >>> 16) & 0xff;
    trns[2] = 0; trns[3] = (mode.trnsKey >>> 8) & 0xff;
    trns[4] = 0; trns[5] = mode.trnsKey & 0xff;
  }
  return { ctype: mode.alpha ? 6 : 2, bpp, rows, plte: null, trns };
}

// Candidate encodings for one image.
function candidateModes(rgba, an) {
  const modes = [];
  if (!an.tooMany) modes.push({ kind: 'pal', order: 'count' }, { kind: 'pal', order: 'lum' });
  if (an.grey) {
    if (an.opaque) modes.push({ kind: 'grey', alpha: false });
    else {
      // single transparent grey value unused by opaque pixels -> tRNS key
      const tVals = new Map(); // grey -> {transparent, opaque}
      const n = W * H;
      for (let i = 0; i < n; i++) {
        const g = rgba[i * 4], a = rgba[i * 4 + 3];
        let e = tVals.get(g);
        if (!e) { e = { t: false, o: false }; tVals.set(g, e); }
        if (a === 0) e.t = true; else if (a === 255) e.o = true;
      }
      let keyVal = -1, nKeys = 0;
      for (const [g, e] of tVals) if (e.t && !e.o) { keyVal = g; nKeys++; }
      if (nKeys === 1 && !an.semi) modes.push({ kind: 'grey', alpha: false, trnsKey: keyVal });
      modes.push({ kind: 'grey', alpha: true });
    }
  } else if (an.opaque) modes.push({ kind: 'rgb', alpha: false });
  else {
    // single fully-transparent RGB value unused by opaque pixels -> tRNS key
    const tVals = new Map();
    const n = W * H;
    for (let i = 0; i < n; i++) {
      const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2], a = rgba[i * 4 + 3];
      const key = (r << 16) | (g << 8) | b;
      let e = tVals.get(key);
      if (!e) { e = { t: false, o: false }; tVals.set(key, e); }
      if (a === 0) e.t = true; else if (a === 255) e.o = true;
    }
    let keyVal = -1, nKeys = 0;
    for (const [k, e] of tVals) if (e.t && !e.o) { keyVal = k; nKeys++; }
    if (nKeys === 1 && !an.semi) modes.push({ kind: 'rgb', alpha: false, trnsKey: keyVal });
    modes.push({ kind: 'rgb', alpha: true });
  }
  return modes;
}

// Filter a whole encoding with a strategy: 'minsum' | 0..4 (fixed filter).
function applyFilters(enc, strategy) {
  const stride = W * enc.bpp;
  const out = new Uint8Array(H * (stride + 1));
  const tmp = new Uint8Array(stride + 1);
  let prev = null;
  for (let y = 0; y < H; y++) {
    const src = enc.rows.subarray(y * stride, (y + 1) * stride);
    let f = strategy;
    if (strategy === 'minsum') {
      let best = Infinity, bf = 0;
      for (let cand = 0; cand <= 4; cand++) {
        const c = rowCost(src, prev, enc.bpp, cand);
        if (c < best) { best = c; bf = cand; }
      }
      f = bf;
    }
    filterRow(tmp, src, prev, enc.bpp, f);
    out.set(tmp, y * (stride + 1));
    prev = src;
  }
  return out;
}

function overhead(enc) {
  // PNG bytes excluding IDAT payload: signature + IHDR + PLTE + tRNS + IDAT hdr + IEND
  let n = 8 + 25 + 12 + 12;
  if (enc.plte) n += 12 + enc.plte.length;
  if (enc.trns) n += 12 + enc.trns.length;
  return n;
}

// Per-row brute-force filter choice: for each row, try the 3 filters with the
// lowest min-sum cost and keep the one whose zlib (level 6) length is smallest
// when appended to the preceding ~32 KiB of already-chosen filtered data.
function applyBrute(enc) {
  const stride = W * enc.bpp;
  const out = new Uint8Array(H * (stride + 1));
  const tmp = new Uint8Array(stride + 1);
  const trial = new Uint8Array(stride + 1);
  let prev = null;
  for (let y = 0; y < H; y++) {
    const src = enc.rows.subarray(y * stride, (y + 1) * stride);
    const costs = [];
    for (let f = 0; f <= 4; f++) costs.push([rowCost(src, prev, enc.bpp, f), f]);
    costs.sort((a, b) => a[0] - b[0]);
    const ctxStart = Math.max(0, y * (stride + 1) - 16384);
    const base = out.subarray(ctxStart, y * (stride + 1));
    let bestF = costs[0][1], bestLen = Infinity;
    for (const [, f] of costs.slice(0, 2)) {
      filterRow(trial, src, prev, enc.bpp, f);
      const joined = new Uint8Array(base.length + stride + 1);
      joined.set(base);
      joined.set(trial, base.length);
      const len = deflateSync(joined, { level: 6 }).length;
      if (len < bestLen) { bestLen = len; bestF = f; }
    }
    filterRow(tmp, src, prev, enc.bpp, bestF);
    out.set(tmp, y * (stride + 1));
    prev = src;
  }
  return out;
}

function compressImage(rgba) {
  const an = analyse(rgba);
  const modes = candidateModes(rgba, an);
  let best = null; // {bytes, png}
  const strategies = ['minsum', 4, 0, 1, 2, 3];
  for (const mode of modes) {
    const enc = buildEncoding(rgba, an, mode);
    const oh = overhead(enc);
    // rank strategies cheaply at level 6, then finish the best two at level 9
    let ranked = [];
    for (const s of strategies) {
      const fdata = applyFilters(enc, s);
      const c = deflateSync(fdata, { level: 6 });
      ranked.push({ s, fdata, len: c.length });
    }
    const bruteData = enc.bpp <= 2 ? applyBrute(enc) : null;
    if (bruteData) ranked.push({ s: 'brute', fdata: bruteData, len: deflateSync(bruteData, { level: 6 }).length });
    ranked.sort((a, b) => a.len - b.len);
    for (const win of ranked.slice(0, 2)) {
      const c9 = deflateSync(win.fdata, { level: 9 });
      const c9f = deflateSync(win.fdata, { level: 9, strategy: Z.Z_FILTERED });
      const c9m = deflateSync(win.fdata, { level: 9, memLevel: 9 });
      const c9fm = deflateSync(win.fdata, { level: 9, strategy: Z.Z_FILTERED, memLevel: 9 });
      let idat = c9;
      if (c9f.length < idat.length) idat = c9f;
      if (c9m.length < idat.length) idat = c9m;
      if (c9fm.length < idat.length) idat = c9fm;
      const total = oh + idat.length;
      if (!best || total < best.bytes) {
        best = { bytes: total, png: pngFile(enc.ctype, enc.plte, enc.trns, idat) };
      }
    }
  }
  return best.png;
}

for (const id of readdirSync(IN).sort()) {
  const buf = readFileSync(join(IN, id, 'image.png'));
  const rgba = decodePng(buf);
  const png = compressImage(rgba);
  mkdirSync(join(OUT, id), { recursive: true });
  writeFileSync(join(OUT, id, 'image.png'), png);
}
