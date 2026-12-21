// Checks that a wallet address is real, using the checksums built into it, so a typo is caught before money is sent.
import crypto from 'node:crypto';

const sha256 = b => crypto.createHash('sha256').update(b).digest();
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58(s) {
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) return null; n = n * 58n + BigInt(i); }
  let hex = n ? n.toString(16) : '';
  if (hex.length % 2) hex = '0' + hex;
  return Buffer.concat([Buffer.alloc(s.match(/^1*/)[0].length), Buffer.from(hex, 'hex')]);
}

const B32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l', GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
function segwit(s) {
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) return false;
  const d = [...s.toLowerCase().slice(3)].map(c => B32.indexOf(c));
  if (!/^bc1/i.test(s) || d.includes(-1) || d.length < 8) return false;
  let c = 1;
  for (const v of [3, 3, 0, 2, 3, ...d]) { const top = c >>> 25; c = (c & 0x1ffffff) << 5 ^ v; GEN.forEach((g, i) => { if (top >> i & 1) c ^= g; }); }
  // Version 0 (bc1q) and later versions (bc1p) use a different checksum constant.
  const size = Math.floor((d.length - 7) * 5 / 8);
  return d[0] <= 16 && (c >>> 0) === (d[0] ? 0x2bc830a3 : 1) && size >= 2 && size <= 40 && (d[0] || size === 20 || size === 32) !== false;
}

/** Keccak-256, which Ethereum uses for the capital letters in an address. Only for short inputs. */
export function keccak(msg) {
  const M = (1n << 64n) - 1n, rot = (x, k) => k ? (x << k | x >> 64n - k) & M : x, s = Array(25).fill(0n), p = Buffer.alloc(136);
  Buffer.from(msg).copy(p); p[msg.length] ^= 1; p[135] ^= 0x80;
  for (let i = 0; i < 17; i++) s[i] = p.readBigUInt64LE(i * 8);
  let R = 1;
  for (let r = 0; r < 24; r++) {
    const C = [0, 1, 2, 3, 4].map(x => s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20]);
    for (let x = 0; x < 5; x++) { const D = C[(x + 4) % 5] ^ rot(C[(x + 1) % 5], 1n); for (let y = 0; y < 25; y += 5) s[x + y] ^= D; }
    let x = 1, y = 0, cur = s[1];
    for (let t = 0; t < 24; t++) { [x, y] = [y, (2 * x + 3 * y) % 5]; const k = x + 5 * y, old = s[k]; s[k] = rot(cur, BigInt((t + 1) * (t + 2) / 2 % 64)); cur = old; }
    for (let y = 0; y < 25; y += 5) { const row = s.slice(y, y + 5); for (let x = 0; x < 5; x++) s[x + y] = row[x] ^ ~row[(x + 1) % 5] & M & row[(x + 2) % 5]; }
    for (let j = 0; j < 7; j++) { if (R & 1) s[0] ^= 1n << BigInt((1 << j) - 1); R = R << 1 ^ (R >> 7 ? 0x171 : 0); }
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) out.writeBigUInt64LE(s[i], i * 8);
  return out;
}

const CHECK = {
  btc(a) {
    if (/^bc1/i.test(a)) return segwit(a);
    const b = base58(a);
    return b?.length === 25 && [0, 5].includes(b[0]) && sha256(sha256(b.subarray(0, 21))).subarray(0, 4).equals(b.subarray(21));
  },
  eth(a) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(a)) return false;
    const h = a.slice(2);
    if (h === h.toLowerCase() || h === h.toUpperCase()) return true; // written without a checksum
    const k = keccak(h.toLowerCase()).toString('hex');
    return [...h].every((c, i) => /\d/.test(c) || parseInt(k[i], 16) >= 8 === (c === c.toUpperCase()));
  },
  sol: a => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a) && base58(a)?.length === 32,
};
export const validAddress = (coin, address) => !!CHECK[coin]?.(String(address));
