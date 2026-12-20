import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { run, insert, get } from './db.js';
import { fail, token, sha, DAY } from './util.js';

const scrypt = promisify(crypto.scrypt);
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(p) {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + (await scrypt(p, salt, 32, COST)).toString('hex');
}
// Nobody signs in with a password: it's Google (routes/google.js). Accounts still get an unknown one in the pass column.

export function startSession(userId, agent = '') {
  const t = token();
  run('DELETE FROM sessions WHERE expires_at<?', Date.now());
  insert('sessions', { token: sha(t), user_id: userId, expires_at: Date.now() + 30 * DAY, agent, created_at: Date.now(), seen_at: Date.now() });
  return t;
}
export const endSession = t => run('DELETE FROM sessions WHERE token=?', sha(t));
export const endAllSessions = userId => run('DELETE FROM sessions WHERE user_id=?', userId);
export function userFromSession(t) {
  if (!t) return null;
  const u = get('SELECT u.*, s.rowid AS session, s.seen_at AS session_seen, s.created_at AS session_created FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>? AND u.banned=0', sha(t), Date.now());
  if (u && Date.now() - u.last_seen > 60e3) run('UPDATE users SET last_seen=? WHERE id=?', u.last_seen = Date.now(), u.id);
  if (u && Date.now() - u.session_seen > 60e3) run('UPDATE sessions SET seen_at=? WHERE rowid=?', Date.now(), u.session);
  return u || null;
}
