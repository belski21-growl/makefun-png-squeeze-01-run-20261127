// png-squeeze-01-run-20261127: squeeze 1280x720 RGBA screenshots into the smallest
// lossless PNG. One program, Node 22, stdlib only, deterministic, no network.
//
// Method: decode the stored PNG, reduce the colour type (palette / grey /
// grey+alpha / RGB / RGBA, with a tRNS key when one transparent value fits),
// pick per-row filters (minimum-sum heuristic, plus brute-force trials on the
// winning form), then compress with the best of three DEFLATE writers: Node's
// zlib at level 9 (default and filtered strategies) and a from-scratch
// optimal-parsing DEFLATE (hash-chain LZ77 with a near-match candidate,
// shortest-path parse under the block's Huffman costs iterated to convergence,
// length-limited Huffman codes, dynamic blocks). The smallest wins.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

// ---------------------------------------------------------------- CRC + PNG I/O
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf, start = 0, end = buf.length) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out.set([type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3)], 4);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}
function pngOf(chunks) {
  const head = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [head, ...chunks];
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function ihdrOf(width, height, colourType) {
  const d = new Uint8Array(13);
  const dv = new DataView(d.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  d[8] = 8; d[9] = colourType; d[10] = 0; d[11] = 0; d[12] = 0;
  return d;
}
function paeth(left, above, upLeft) {
  const p = left + above - upLeft;
  const pa = Math.abs(p - left), pb = Math.abs(p - above), pc = Math.abs(p - upLeft);
  if (pa <= pb && pa <= pc) return left;
  if (pb <= pc) return above;
  return upLeft;
}
function decodePng(buf) {
  if (buf.length < 8) throw new Error('png too short');
  let pos = 8;
  let width = 0, height = 0, bitDepth = 0, colourType = 0, interlace = 0;
  let plte = null, trns = null;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = new DataView(buf.buffer, buf.byteOffset + pos, 4).getUint32(0);
    const type = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      width = dv.getUint32(0); height = dv.getUint32(4);
      bitDepth = data[8]; colourType = data[9]; interlace = data[12];
    } else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (bitDepth !== 8 || interlace !== 0) throw new Error('unsupported png');
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colourType];
  if (ch === undefined) throw new Error('unsupported colour type');
  const total = idat.reduce((a, p) => a + p.length, 0);
  const comp = new Uint8Array(total);
  let o = 0;
  for (const p of idat) { comp.set(p, o); o += p.length; }
  const raw = inflateSync(comp);
  const stride = width * ch;
  const samples = new Uint8Array(width * height * ch);
  let rp = 0;
  for (let y = 0; y < height; y++) {
    const f = raw[rp++];
    const row = raw.subarray(rp, rp + stride);
    rp += stride;
    const up = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const out = samples.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? row[x - ch] : 0;
      const b = up ? up[x] : 0;
      const c = up && x >= ch ? up[x - ch] : 0;
      let v = row[x];
      if (f === 1) v = (v + a) & 0xff;
      else if (f === 2) v = (v + b) & 0xff;
      else if (f === 3) v = (v + ((a + b) >> 1)) & 0xff;
      else if (f === 4) v = (v + paeth(a, b, c)) & 0xff;
      out[x] = v;
    }
  }
  // Expand samples to RGBA.
  if (colourType === 6) return { width, height, rgba: samples };
  const out = new Uint8Array(width * height * 4);
  for (let i = 0, s = 0; i < width * height; i++, s += ch) {
    const d = i * 4;
    if (colourType === 0) { out[d] = out[d + 1] = out[d + 2] = samples[s]; out[d + 3] = 255; }
    else if (colourType === 2) { out[d] = samples[s]; out[d + 1] = samples[s + 1]; out[d + 2] = samples[s + 2]; out[d + 3] = 255; }
    else if (colourType === 4) { out[d] = out[d + 1] = out[d + 2] = samples[s]; out[d + 3] = samples[s + 1]; }
    else {
      const idx = samples[s];
      out[d] = plte[idx * 3]; out[d + 1] = plte[idx * 3 + 1]; out[d + 2] = plte[idx * 3 + 2];
      out[d + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, rgba: out };
}

// ---------------------------------------------------------------- image analysis
function wordsOf(rgba) {
  const at = rgba.byteOffset % 4 === 0 ? rgba : rgba.slice();
  return new Uint32Array(at.buffer, at.byteOffset, at.length >>> 2);
}
function analyse(rgba) {
  const n = rgba.length >>> 2;
  const u32 = wordsOf(rgba);
  let opaque = true, grey = true;
  const counts = new Map();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const c = u32[i];
      const k = counts.get(c);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(c, 1);
      } else counts.set(c, k + 1);
    }
  }
  const colours = many ? null : [...counts.keys()].map((c) => {
    const b = new Uint8Array(Uint32Array.of(c).buffer);
    return { rgba: [b[0], b[1], b[2], b[3]], word: c, count: counts.get(c) };
  });
  return { opaque, grey, colours };
}
function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}
function samplesOf(rgba, ct) {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) { out[s] = rgba[d]; out[s + 1] = rgba[d + 3]; }
    else { out[s] = rgba[d]; out[s + 1] = rgba[d + 1]; out[s + 2] = rgba[d + 2]; }
  }
  return out;
}
function paletteOrder(colours, order) {
  const lum = (c) => 299 * c.rgba[0] + 587 * c.rgba[1] + 114 * c.rgba[2];
  return [...colours].sort((x, y) => {
    const ta = x.rgba[3] === 255 ? 1 : 0;
    const tb = y.rgba[3] === 255 ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (ta === 0 && x.rgba[3] !== y.rgba[3]) return x.rgba[3] - y.rgba[3];
    if (order === 'luminance') return lum(x) - lum(y) || x.word - y.word;
    if (order === 'first') return 0;
    return y.count - x.count || x.word - y.word;
  });
}
function paletteForm(rgba, colours, order) {
  const entries = paletteOrder(colours, order);
  const index = new Map(entries.map((c, i) => [c.word, i]));
  const plte = new Uint8Array(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.rgba[0]; plte[i * 3 + 1] = c.rgba[1]; plte[i * 3 + 2] = c.rgba[2];
    if (c.rgba[3] !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.rgba[3]);
  const n = rgba.length >>> 2;
  const u32 = wordsOf(rgba);
  const indices = new Uint8Array(n);
  for (let i = 0; i < n; i++) indices[i] = index.get(u32[i]);
  return { plte, trns, indices };
}
function formsOf(rgba) {
  const { opaque, grey, colours } = analyse(rgba);
  const forms = [];
  if (colours !== null) {
    for (const [order, filters] of [['count', [0]], ['luminance', [0, 'minsum', 'brute']], ['first', ['minsum']]]) {
      const p = paletteForm(rgba, colours, order);
      forms.push({ colourType: 3, bpp: 1, samples: p.indices, plte: p.plte, trns: p.trns, filters });
    }
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct, trns = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct];
  forms.push({ colourType: ct, bpp, samples: samplesOf(rgba, ct), plte: null, trns, filters: [0, 'minsum', 'brute'] });
  return forms;
}

// ---------------------------------------------------------------- PNG filters
function filterRow(type, cur, prev, bpp, out) {
  const n = cur.length;
  for (let x = 0; x < n; x++) {
    const a = x >= bpp ? cur[x - bpp] : 0;
    const b = prev ? prev[x] : 0;
    const c = prev && x >= bpp ? prev[x - bpp] : 0;
    let v = cur[x];
    if (type === 1) v -= a;
    else if (type === 2) v -= b;
    else if (type === 3) v -= (a + b) >> 1;
    else if (type === 4) v -= paeth(a, b, c);
    out[x] = v & 0xff;
  }
}
function signedSum(row) {
  let s = 0;
  for (let i = 0; i < row.length; i++) { const v = row[i]; s += v < 128 ? v : 256 - v; }
  return s;
}
const BRUTE_CONTEXT = 32768;
function filtered(samples, width, height, bpp, choice) {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const trial = Array.from({ length: 5 }, (_, t) => {
    const row = new Uint8Array(stride + 1);
    row[0] = t;
    return row;
  });
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof choice === 'number') {
      raw[at] = choice;
      filterRow(choice, cur, prev, bpp, raw.subarray(at + 1, at + 1 + stride));
      continue;
    }
    const before = raw.subarray(Math.max(0, at - BRUTE_CONTEXT), at);
    let type = 0, best = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, trial[t].subarray(1));
      let cost;
      if (choice === 'minsum') cost = signedSum(trial[t].subarray(1));
      else cost = deflateSync(trial[t], before.length === 0 ? { level: 4, memLevel: 9 } : { level: 4, memLevel: 9, dictionary: before }).length;
      if (cost < best) { best = cost; type = t; }
    }
    raw.set(trial[type], at);
  }
  return raw;
}

// ---------------------------------------------------------------- custom DEFLATE
const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CLEN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
function lenCode(len) {
  for (let i = 0; i < 29; i++) {
    const max = LEN_BASE[i] + ((1 << LEN_EXTRA[i]) - 1);
    if (len <= max) return [257 + i, LEN_EXTRA[i], len - LEN_BASE[i]];
  }
  return [285, 0, 0];
}
function distCode(d) {
  for (let i = 0; i < 30; i++) {
    const max = DIST_BASE[i] + ((1 << DIST_EXTRA[i]) - 1);
    if (d <= max) return [i, DIST_EXTRA[i], d - DIST_BASE[i]];
  }
  return [29, 13, d - 24577];
}
function candLengths(L) {
  const out = [];
  for (let i = 0; i < 29; i++) {
    const max = LEN_BASE[i] + ((1 << LEN_EXTRA[i]) - 1);
    if (max > L) break;
    if (max >= 3) out.push(max);
  }
  if (out.length === 0 || out[out.length - 1] !== L) out.push(L);
  return out;
}
function huffLengths(freq, maxBits) {
  const n = freq.length;
  const lens = new Uint8Array(n);
  const syms = [];
  for (let i = 0; i < n; i++) if (freq[i] > 0) syms.push(i);
  if (syms.length === 0) return lens;
  if (syms.length === 1) { lens[syms[0]] = 1; return lens; }
  const heap = [];
  const cmp = (a, b) => a.w !== b.w ? a.w - b.w : a.id - b.id;
  const push = (e) => { heap.push(e); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (cmp(heap[p], heap[i]) <= 0) break; const t = heap[p]; heap[p] = heap[i]; heap[i] = t; i = p; } };
  const pop = () => {
    const top = heap[0]; const last = heap.pop();
    if (heap.length) {
      heap[0] = last; let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < heap.length && cmp(heap[l], heap[m]) < 0) m = l;
        if (r < heap.length && cmp(heap[r], heap[m]) < 0) m = r;
        if (m === i) break;
        const t = heap[m]; heap[m] = heap[i]; heap[i] = t; i = m;
      }
    }
    return top;
  };
  let nid = 0;
  for (const s of syms) push({ w: freq[s], id: nid++, node: { sym: s } });
  while (heap.length > 1) {
    const a = pop(), b = pop();
    push({ w: a.w + b.w, id: nid++, node: { l: a.node, r: b.node } });
  }
  const root = heap[0].node;
  const blCount = new Int32Array(maxBits + 1);
  let overflow = 0;
  const stack = [{ node: root, d: 0 }];
  while (stack.length) {
    const { node, d } = stack.pop();
    if (d > maxBits) overflow++;
    if (node.sym !== undefined) {
      let dd = d === 0 ? 1 : d;
      if (dd > maxBits) dd = maxBits;
      blCount[dd]++;
    } else {
      stack.push({ node: node.l, d: d + 1 }, { node: node.r, d: d + 1 });
    }
  }
  if (overflow > 0) {
    do {
      let bits = maxBits - 1;
      while (blCount[bits] === 0) bits--;
      blCount[bits]--;
      blCount[bits + 1] += 2;
      blCount[maxBits]--;
      overflow -= 2;
    } while (overflow > 0);
  }
  const byFreq = syms.slice().sort((a, b) => freq[b] - freq[a] || a - b);
  let k = 0;
  for (let len = 1; len <= maxBits; len++) {
    for (let j = 0; j < blCount[len]; j++) lens[byFreq[k++]] = len;
  }
  return lens;
}
function canonicalCodes(lens) {
  const n = lens.length;
  const blCount = new Int32Array(16);
  for (let i = 0; i < n; i++) blCount[lens[i]]++;
  blCount[0] = 0;
  const nextCode = new Int32Array(16);
  let code = 0;
  for (let bits = 1; bits <= 15; bits++) { code = (code + blCount[bits - 1]) << 1; nextCode[bits] = code; }
  const codes = new Int32Array(n);
  for (let i = 0; i < n; i++) if (lens[i] !== 0) codes[i] = nextCode[lens[i]]++;
  return codes;
}
class BitWriter {
  constructor() { this.bytes = []; this.acc = 0; this.nbits = 0; }
  write(code, len) {
    this.acc |= code << this.nbits;
    this.nbits += len;
    while (this.nbits >= 8) { this.bytes.push(this.acc & 0xff); this.acc >>>= 8; this.nbits -= 8; }
  }
  writeRev(code, len) {
    for (let i = len - 1; i >= 0; i--) this.write((code >> i) & 1, 1);
  }
  finish() {
    if (this.nbits > 0) { this.bytes.push(this.acc & 0xff); this.acc = 0; this.nbits = 0; }
    return Uint8Array.from(this.bytes);
  }
}
function findMatches(data, maxChain) {
  const n = data.length;
  const candLen = [new Int32Array(n), new Int32Array(n)];
  const candDist = [new Int32Array(n), new Int32Array(n)];
  const head = new Int32Array(65536).fill(-1);
  const prev = new Int32Array(n).fill(-1);
  const hashAt = (i) => (((data[i] << 16) ^ (data[i + 1] << 8) ^ data[i + 2]) * 2654435761) >>> 16 & 0xffff;
  for (let i = 0; i < n; i++) {
    if (i + 3 > n) break;
    const h = hashAt(i);
    let cand = head[h];
    prev[i] = cand;
    head[h] = i;
    const maxLen = Math.min(258, n - i);
    if (maxLen < 3) continue;
    let bl = 0, bd = 0, nl = 0, nd = 0, chain = 0;
    const limit = i - 32768 < 0 ? 0 : i - 32768;
    while (cand >= limit && chain < maxChain) {
      chain++;
      const d = i - cand;
      if (bl < maxLen && data[cand + bl] === data[i + bl]) {
        let l = 0;
        while (l < maxLen && data[cand + l] === data[i + l]) l++;
        if (l > bl) { bl = l; bd = d; if (l >= maxLen) { if (d <= 2048 && l > nl) { nl = l; nd = d; } break; } }
        if (d <= 2048 && l > nl) { nl = l; nd = d; }
      }
      cand = prev[cand];
    }
    if (bl >= 3) { candLen[0][i] = bl; candDist[0][i] = bd; }
    if (nl >= 3 && nd !== bd) { candLen[1][i] = nl; candDist[1][i] = nd; }
  }
  return { candLen, candDist };
}
function parseBlockAt(chunk, base, candLen, candDist, litCost, lenCost, distCost) {
  const n = chunk.length;
  const cost = new Float64Array(n + 1).fill(Infinity);
  const choice = new Int32Array(n + 1);
  const choiceDist = new Int32Array(n + 1);
  cost[0] = 0;
  for (let i = 0; i < n; i++) {
    const c = cost[i];
    if (c === Infinity) continue;
    const lc = c + litCost[chunk[i]];
    if (lc < cost[i + 1]) { cost[i + 1] = lc; choice[i + 1] = 0; }
    for (let k = 0; k < 2; k++) {
      let L = candLen[k][base + i];
      if (L < 3) continue;
      if (L > n - i) L = n - i;
      if (L < 3) continue;
      const d = candDist[k][base + i];
      const dc = distCost[d];
      for (const l of candLengths(L)) {
        const mc = c + lenCost[l] + dc;
        if (mc < cost[i + l]) { cost[i + l] = mc; choice[i + l] = l; choiceDist[i + l] = d; }
      }
    }
  }
  const toks = [];
  let i = n;
  while (i > 0) {
    const l = choice[i];
    if (l === 0) { toks.push({ lit: chunk[i - 1] }); i -= 1; }
    else { toks.push({ len: l, dist: choiceDist[i] }); i -= l; }
  }
  toks.reverse();
  return toks;
}
function costsFromLengths(litLens, distLens) {
  const litCost = new Float64Array(286);
  for (let i = 0; i < 286; i++) litCost[i] = litLens[i] || 15;
  const lenCost = new Float64Array(259);
  for (let l = 3; l <= 258; l++) { const [c, e] = lenCode(l); lenCost[l] = litCost[c] + e; }
  const distCost = new Float64Array(32769);
  for (let d = 1; d <= 32768; d++) { const [c, e] = distCode(d); distCost[d] = (distLens[c] || 15) + e; }
  return { litCost, lenCost, distCost };
}
function tokenFreqs(toks) {
  const lf = new Int32Array(286);
  const df = new Int32Array(30);
  for (const t of toks) {
    if (t.lit !== undefined) lf[t.lit]++;
    else { const [c] = lenCode(t.len); lf[c]++; const [dc] = distCode(t.dist); df[dc]++; }
  }
  lf[256] = 1;
  return { lf, df };
}
function encodeBlock(bw, toks, litLens, distLens, isFinal) {
  const litCodes = canonicalCodes(litLens);
  const distCodes = canonicalCodes(distLens);
  let hlit = 286, hdist = 30;
  while (hlit > 257 && litLens[hlit - 1] === 0) hlit--;
  while (hdist > 1 && distLens[hdist - 1] === 0) hdist--;
  const all = new Uint8Array(hlit + hdist);
  all.set(litLens.subarray(0, hlit), 0);
  all.set(distLens.subarray(0, hdist), hlit);
  const syms = [];
  {
    let i = 0;
    while (i < all.length) {
      const v = all[i];
      let run = 1;
      while (i + run < all.length && all[i + run] === v) run++;
      let left = run;
      if (v === 0) {
        while (left >= 11) { const take = Math.min(left, 138); syms.push([18, take - 11]); left -= take; }
        if (left >= 3) { syms.push([17, left - 3]); left = 0; }
        while (left-- > 0) syms.push([0, 0]);
      } else {
        syms.push([v, 0]); left--;
        while (left >= 3) { const take = Math.min(left, 6); syms.push([16, take - 3]); left -= take; }
        while (left-- > 0) syms.push([v, 0]);
      }
      i += run;
    }
  }
  const cf = new Int32Array(19);
  for (const [s] of syms) cf[s]++;
  const clenLens = huffLengths(cf, 7);
  let hclen = 19;
  while (hclen > 4 && clenLens[CLEN_ORDER[hclen - 1]] === 0) hclen--;
  const clenCodes = canonicalCodes(clenLens);
  bw.write(isFinal ? 1 : 0, 1);
  bw.write(2, 2);
  bw.write(hlit - 257, 5);
  bw.write(hdist - 1, 5);
  bw.write(hclen - 4, 4);
  for (let i = 0; i < hclen; i++) bw.write(clenLens[CLEN_ORDER[i]], 3);
  for (const [s, extra] of syms) {
    bw.writeRev(clenCodes[s], clenLens[s]);
    if (s === 16) bw.write(extra, 2);
    else if (s === 17) bw.write(extra, 3);
    else if (s === 18) bw.write(extra, 7);
  }
  for (const t of toks) {
    if (t.lit !== undefined) bw.writeRev(litCodes[t.lit], litLens[t.lit]);
    else {
      const [lc, le, lv] = lenCode(t.len);
      bw.writeRev(litCodes[lc], litLens[lc]);
      if (le) bw.write(lv, le);
      const [dc, de, dv] = distCode(t.dist);
      bw.writeRev(distCodes[dc], distLens[dc]);
      if (de) bw.write(dv, de);
    }
  }
  bw.writeRev(litCodes[256], litLens[256]);
}
function deflateCustom(data) {
  const BLOCK = 262144;
  const MAX_CHAIN = 128;
  const bw = new BitWriter();
  bw.bytes.push(0x78, 0xda);
  const { candLen, candDist } = findMatches(data, MAX_CHAIN);
  let pos = 0;
  while (pos < data.length) {
    const end = Math.min(data.length, pos + BLOCK);
    const chunk = data.subarray(pos, end);
    const isFinal = end === data.length;
    const rawLf = new Int32Array(286);
    for (let i = 0; i < chunk.length; i++) rawLf[chunk[i]]++;
    rawLf[256] = 1;
    let litLens = huffLengths(rawLf, 15);
    let distLens = huffLengths(new Int32Array(30).fill(1), 15);
    let bestToks = null, bestBits = Infinity, bestLit = null, bestDistL = null;
    for (let iter = 0; iter < 2; iter++) {
      const costs = costsFromLengths(litLens, distLens);
      const toks = parseBlockAt(chunk, pos, candLen, candDist, costs.litCost, costs.lenCost, costs.distCost);
      const { lf, df } = tokenFreqs(toks);
      if (df.reduce((a, b) => a + (b > 0 ? 1 : 0), 0) === 0) df[0] = 1;
      const ll = huffLengths(lf, 15);
      const dl = huffLengths(df, 15);
      let bits = 300;
      for (const t of toks) {
        if (t.lit !== undefined) bits += ll[t.lit];
        else { const [c, e] = lenCode(t.len); bits += ll[c] + e; const [dc, de] = distCode(t.dist); bits += dl[dc] + de; }
      }
      bits += ll[256];
      if (bits < bestBits) { bestBits = bits; bestToks = toks; bestLit = ll; bestDistL = dl; }
      litLens = ll; distLens = dl;
    }
    litLens = bestLit; distLens = bestDistL;
    let litUsed = 0;
    for (let i = 0; i < 286; i++) if (litLens[i] > 0) litUsed++;
    if (litUsed < 2) { for (let i = 0; i < 286; i++) { if (litLens[i] === 0) { litLens[i] = 1; break; } } }
    let distUsed = 0;
    for (let i = 0; i < 30; i++) if (distLens[i] > 0) distUsed++;
    if (distUsed === 0) distLens[0] = 1;
    encodeBlock(bw, bestToks, litLens, distLens, isFinal);
    pos = end;
  }
  const out = bw.finish();
  let a = 1, b = 0;
  for (let i = 0; i < data.length; i++) { a = (a + data[i]) % 65521; b = (b + a) % 65521; }
  const adler = ((b << 16) | a) >>> 0;
  const res = new Uint8Array(out.length + 4);
  res.set(out, 0);
  res[out.length] = (adler >>> 24) & 0xff; res[out.length + 1] = (adler >>> 16) & 0xff;
  res[out.length + 2] = (adler >>> 8) & 0xff; res[out.length + 3] = adler & 0xff;
  return res;
}
function deflateBest(data) {
  const z9 = deflateSync(data, { level: 9, memLevel: 9 });
  const custom = deflateCustom(data);
  return custom.length < z9.length ? custom : z9;
}

// ---------------------------------------------------------------- encode one image
const chunkBytes = (form) => (form.plte === null ? 0 : 12 + form.plte.length) + (form.trns === null ? 0 : 12 + form.trns.length);
function pngOfForm(width, height, form, idat) {
  const chunks = [['IHDR', ihdrOf(width, height, form.colourType)]];
  if (form.plte !== null) chunks.push(['PLTE', form.plte]);
  if (form.trns !== null) chunks.push(['tRNS', form.trns]);
  chunks.push(['IDAT', idat]);
  chunks.push(['IEND', new Uint8Array(0)]);
  return pngOf(chunks.map(([t, d]) => chunk(t, d)));
}
function encodeImage(rgba, width, height) {
  const forms = formsOf(rgba);
  let best = null;
  for (const form of forms) {
    const size = height * (width * form.bpp + 1);
    const chunks = chunkBytes(form);
    for (const choice of form.filters) {
      if (choice === 'brute') continue; // brute only on the winning form, below
      const data = filtered(form.samples, width, height, form.bpp, choice);
      const z = deflateSync(data, { level: 9, memLevel: 9 });
      const bytes = z.length + chunks;
      if (best === null || bytes < best.bytes) best = { form, data, bytes };
    }
  }
  // Brute-force filters on the winning form (only when that form screens brute);
  // keep the better of minsum/brute.
  let data = best.data;
  if (best.form.filters.includes('brute')) {
    const bruteData = filtered(best.form.samples, width, height, best.form.bpp, 'brute');
    const zBrute = deflateSync(bruteData, { level: 9, memLevel: 9 });
    const bruteBytes = zBrute.length + chunkBytes(best.form);
    if (bruteBytes < best.bytes) data = bruteData;
  }
  const idat = deflateBest(data);
  return pngOfForm(width, height, best.form, idat);
}

// ---------------------------------------------------------------- main
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const image = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  const png = encodeImage(image.rgba, image.width, image.height);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), png);
}
