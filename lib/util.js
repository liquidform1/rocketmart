import crypto from 'node:crypto';
import config from '../config.js';

/** An error whose message is safe to show to the person using the site. */
export class UserError extends Error {}
export const fail = msg => { throw new UserError(msg); };

class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = s => new Raw(String(s));
export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const part = v => v == null || v === false || v === true ? '' : v instanceof Raw ? v.s : Array.isArray(v) ? v.map(part).join('') : esc(v);
/** HTML template. Every value is escaped unless it is itself made by html`` or raw(). */
export const html = (s, ...v) => new Raw(s.reduce((out, x, i) => out + part(v[i - 1]) + x));

export const HOUR = 3600e3, DAY = 24 * HOUR;

export const money = c => (c < 0 ? '-' : '') + config.currency + (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const num = n => Number(n || 0).toLocaleString('en-US');
export const plural = (n, one, many = one + 's') => num(n) + ' ' + (n === 1 ? one : many);

/** "12.50" to 1250. Anything that isn't a plain amount is refused. */
export function cents(s, label = 'amount', max = 1000000) {
  const t = String(s ?? '').trim().replace(/^\$/, '').replace(/,(?=\d{3}(\D|$))/g, '');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(t)) fail(`Enter the ${label} as a number, for example 12.50.`);
  const c = Math.round(Number(t) * 100);
  if (c < 1) fail(`The ${label} must be more than zero.`);
  if (c > max) fail(`The ${label} can be at most ${money(max)}.`);
  return c;
}
export function int(s, label, min, max) {
  const t = String(s ?? '').trim();
  if (!/^\d{1,9}$/.test(t) || +t < min || +t > max) fail(`${label} must be a whole number from ${num(min)} to ${num(max)}.`);
  return +t;
}
export function text(s, label, min, max) {
  const t = String(s ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  if (t.length < min) fail(t.length ? `${label} must be at least ${min} characters.` : `${label} can't be empty.`);
  if (t.length > max) fail(`${label} can be at most ${num(max)} characters.`);
  return t;
}
export const oneOf = (v, list, label) => list.includes(v) ? v : fail(`Choose a ${label} from the list.`);

export function ago(t, now = Date.now()) {
  const s = Math.max(0, now - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return plural(Math.floor(s / 60), 'minute') + ' ago';
  if (s < 86400) return plural(Math.floor(s / 3600), 'hour') + ' ago';
  if (s < 86400 * 30) return plural(Math.floor(s / 86400), 'day') + ' ago';
  return day(t);
}
export function left(t, now = Date.now()) {
  const s = (t - now) / 1000;
  if (s <= 60) return 'less than a minute';
  if (s < 3600) return plural(Math.ceil(s / 60), 'minute');
  if (s < 86400 * 2) return plural(Math.ceil(s / 3600), 'hour');
  return plural(Math.ceil(s / 86400), 'day');
}
export const day = t => new Date(t).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
export const when = t => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const hoursText = h => h < 24 ? plural(h, 'hour') : h % 24 ? plural(h, 'hour') : plural(h / 24, 'day');

export const token = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha = s => crypto.createHash('sha256').update(s).digest('hex');
export const localPath = p => typeof p === 'string' && /^\/(?![/\\])[^\s\\]*$/.test(p) ? p : '/';

/** Rows as a CSV file. Cells that a spreadsheet would run as a formula are made harmless. */
export const csv = rows => '\ufeff' + rows.map(r => r.map(v => { const s = String(v ?? ''), t = /^[=+\-@\t\r]/.test(s) && !/^-?[\d.]+$/.test(s) ? "'" + s : s; return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; }).join(',')).join('\r\n') + '\r\n';
/** The day in UTC, like 2026-01-31. */
export const dayKey = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
/** "Chrome on Windows", from what the browser says about itself. */
export function device(agent) {
  const s = String(agent || ''), has = list => list.find(([re]) => re.test(s))?.[1];
  const browser = has([[/Edg\//, 'Edge'], [/OPR\//, 'Opera'], [/Firefox\/|FxiOS/, 'Firefox'], [/Chrome\/|CriOS/, 'Chrome'], [/Safari\//, 'Safari']]);
  const system = has([[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac OS/, 'Mac'], [/CrOS/, 'ChromeOS'], [/Linux/, 'Linux']]);
  return browser && system ? `${browser} on ${system}` : browser || system || 'Unknown device';
}

/** Seconds everyone waits between two messages, anywhere on the site. */
export let MESSAGE_WAIT = 5;
/** For tests, which send many messages in a row. */
export const setMessageWait = s => { MESSAGE_WAIT = s; lastMessage.clear(); };
const lastMessage = new Map();
/** Call right before a message is saved. Refuses it if the same person sent one less than MESSAGE_WAIT seconds ago. */
export function messageWait(userId) {
  const now = Date.now(), wait = MESSAGE_WAIT * 1000 - (now - (lastMessage.get(userId) || 0));
  if (wait > 0) fail(`Wait ${plural(Math.ceil(wait / 1000), 'second')} before sending another message.`);
  lastMessage.set(userId, now);
  if (lastMessage.size > 20000) for (const [k, t] of lastMessage) if (t < now - 60e3) lastMessage.delete(k);
}

const hits = new Map();
/** Refuse the action when the same key has done it more than `max` times within `ms`. */
export function limit(key, max, ms) {
  const now = Date.now(), list = (hits.get(key) || []).filter(t => t > now - ms);
  if (list.length >= max) fail('That was a lot of tries. Wait a few minutes and try again.');
  list.push(now);
  hits.set(key, list);
  if (hits.size > 20000) for (const [k, v] of hits) if (v.at(-1) < now - DAY) hits.delete(k);
}
