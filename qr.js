'use strict';
/* Küçük kare kod üreticisi: bayt modu, L düzeltme düzeyi, sürüm 1–5 (tek blok, en çok 106 bayt). */
const Qr = (() => {
  const VERSIONS = [null, [19, 7], [34, 10], [55, 15], [80, 20], [108, 26]]; // [veri, düzeltme] bayt

  const EXP = [];
  const LOG = [];
  for (let i = 0, x = 1; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x > 255) x ^= 0x11d;
  }
  const mul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

  // Reed–Solomon düzeltme baytları
  const correction = (data, length) => {
    let gen = [1];
    for (let i = 0; i < length; i++) {
      const next = [...gen, 0];
      gen.forEach((g, j) => { next[j + 1] ^= mul(g, EXP[i]); });
      gen = next;
    }
    const rest = new Array(length).fill(0);
    data.forEach((byte) => {
      const factor = byte ^ rest.shift();
      rest.push(0);
      for (let i = 0; i < length; i++) rest[i] ^= mul(gen[i + 1], factor);
    });
    return rest;
  };

  const codewords = (text) => {
    const bytes = new TextEncoder().encode(text);
    const version = VERSIONS.findIndex((v) => v && bytes.length <= v[0] - 2);
    if (version < 0) throw new Error('kare kod için çok uzun');
    const [size, ec] = VERSIONS[version];
    let bits = '0100' + bytes.length.toString(2).padStart(8, '0');
    bytes.forEach((b) => { bits += b.toString(2).padStart(8, '0'); });
    bits += '0'.repeat(Math.min(4, size * 8 - bits.length));
    bits += '0'.repeat((8 - (bits.length % 8)) % 8);
    const data = bits.match(/.{8}/g).map((b) => parseInt(b, 2));
    for (let i = 0; data.length < size; i++) data.push(i % 2 ? 0x11 : 0xec);
    return { version, all: [...data, ...correction(data, ec)] };
  };

  // Modül matrisi (true = koyu). Maske 0 kullanılır.
  const matrix = (text) => {
    const { version, all } = codewords(text);
    const n = 17 + version * 4;
    const grid = Array.from({ length: n }, () => new Array(n).fill(null));
    const set = (r, c, v) => { if (r >= 0 && r < n && c >= 0 && c < n) grid[r][c] = Boolean(v); };
    const finder = (top, left) => {
      for (let r = -1; r <= 7; r++) {
        for (let c = -1; c <= 7; c++) {
          const d = Math.max(Math.abs(r - 3), Math.abs(c - 3));
          set(top + r, left + c, d !== 2 && d !== 4);
        }
      }
    };
    finder(0, 0);
    finder(0, n - 7);
    finder(n - 7, 0);
    if (version > 1) {
      const at = n - 7;
      for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) set(at + r, at + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
    }
    for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    // Biçim bilgisi: L düzeyi, maske 0
    const format = 0x77c4;
    const bit = (i) => (format >> i) & 1;
    for (let i = 0; i < 15; i++) {
      if (i < 6) set(i, 8, bit(i));
      else if (i < 8) set(i + 1, 8, bit(i));
      else set(n - 15 + i, 8, bit(i));
      if (i < 8) set(8, n - 1 - i, bit(i));
      else if (i < 9) set(8, 7, bit(i));
      else set(8, 14 - i, bit(i));
    }
    set(n - 8, 8, true);
    let index = 0;
    let up = true;
    for (let right = n - 1; right > 0; right -= 2) {
      if (right === 6) right--;
      for (let step = 0; step < n; step++) {
        const r = up ? n - 1 - step : step;
        for (const c of [right, right - 1]) {
          if (grid[r][c] !== null) continue;
          const value = index < all.length * 8 ? (all[index >> 3] >> (7 - (index & 7))) & 1 : 0;
          index++;
          grid[r][c] = Boolean(value ^ ((r + c) % 2 === 0 ? 1 : 0));
        }
      }
      up = !up;
    }
    return grid;
  };

  const svg = (text) => {
    const grid = matrix(text);
    const n = grid.length;
    let d = '';
    grid.forEach((row, r) => row.forEach((dark, c) => { if (dark) d += `M${c} ${r}h1v1h-1z`; }));
    const NS = 'http://www.w3.org/2000/svg';
    const node = document.createElementNS(NS, 'svg');
    node.setAttribute('viewBox', `0 0 ${n} ${n}`);
    node.setAttribute('role', 'img');
    node.setAttribute('aria-label', 'Üyelik kare kodu');
    node.setAttribute('shape-rendering', 'crispEdges');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', '#000');
    node.append(path);
    return node;
  };

  return { matrix, svg };
})();
