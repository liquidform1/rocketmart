// Two-step sign-in with an authenticator app (RFC 6238: SHA-1, 6 digits, 30 seconds).
import crypto from 'node:crypto';
import { run, get, insert, tx } from './db.js';
import { sha, token } from './util.js';

const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newSecret() {
  const b = crypto.randomBytes(20);
  let bits = '', out = '';
  for (const x of b) bits += x.toString(2).padStart(8, '0');
  for (let i = 0; i < bits.length; i += 5) out += ABC[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}
function bytes(secret) {
  let bits = '';
  for (const c of secret) bits += ABC.indexOf(c).toString(2).padStart(5, '0');
  return Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
}
export function codeAt(secret, step) {
  const n = Buffer.alloc(8);
  n.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', bytes(secret)).update(n).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0');
}
export const stepNow = (now = Date.now()) => Math.floor(now / 30e3);

/** The time step that this code belongs to, or 0. The neighbors count too, because phone clocks drift. */
export function matches(secret, code, after = 0) {
  const c = String(code || '').replace(/\s/g, ''), now = stepNow();
  return /^\d{6}$/.test(c) ? [now, now - 1, now + 1].find(s => s > after && codeAt(secret, s) === c) || 0 : 0;
}
const tidy = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Check a code from the app, or use up a recovery code. The same code never works twice. */
export const useCode = (userId, code) => tx(() => {
  const u = get('SELECT totp, totp_step FROM users WHERE id=?', userId), step = u.totp && matches(u.totp, code, u.totp_step);
  if (step) { run('UPDATE users SET totp_step=? WHERE id=?', step, userId); return true; }
  return tidy(code).length === 10 && !!run('DELETE FROM recovery_codes WHERE user_id=? AND hash=?', userId, sha(tidy(code))).changes;
});
export const newRecoveryCodes = userId => tx(() => {
  run('DELETE FROM recovery_codes WHERE user_id=?', userId);
  return Array.from({ length: 8 }, () => {
    const c = Array.from({ length: 10 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[crypto.randomInt(31)]).join('');
    insert('recovery_codes', { user_id: userId, hash: sha(c) });
    return c.slice(0, 5) + '-' + c.slice(5);
  });
});

// People who typed the right password and still have to type their code.
const waiting = new Map();
export function startStep(userId, next) {
  for (const [k, v] of waiting) if (v.until < Date.now()) waiting.delete(k);
  const t = token();
  waiting.set(t, { userId, next, tries: 0, until: Date.now() + 10 * 60e3 });
  return t;
}
export function stepOf(t) {
  const s = waiting.get(t);
  return s && s.until > Date.now() && s.tries < 6 ? s : null;
}
export const endStep = t => waiting.delete(t);
