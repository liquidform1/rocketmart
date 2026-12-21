// Sign in with Google (OpenID Connect, https://developers.google.com/identity/openid-connect/openid-connect).
// The browser goes to Google and comes back to /auth/google/callback with a one-time code. We trade that code for
// Google's answer ourselves, straight from Google over HTTPS, and check it was meant for us, is fresh, and matches
// the visit that started it (state, nonce and PKCE). Only then do we trust the email and Google's id for the person.
import crypto from 'node:crypto';
import config from '../config.js';
import { token } from './util.js';

const g = config.google;
export const googleOn = () => !!(g.id && g.secret);
export const callbackUrl = () => config.siteUrl + '/auth/google/callback'; // SITE_URL=http://localhost:4600 on your own computer
const b64 = buf => Buffer.from(buf).toString('base64url');

/** Where to send the browser, and what to keep in a cookie until it comes back. */
export function start() {
  const visit = { state: token(24), nonce: token(24), verifier: token(48) };
  const q = new URLSearchParams({
    client_id: g.id, redirect_uri: callbackUrl(), response_type: 'code', scope: 'openid email profile', prompt: 'select_account',
    state: visit.state, nonce: visit.nonce, code_challenge: b64(crypto.createHash('sha256').update(visit.verifier).digest()), code_challenge_method: 'S256',
  });
  return { url: g.authUrl + '?' + q, visit };
}

/** Google's verified answer about who signed in: { sub, email, name }, or an Error with a reason we can log. */
export async function finish(code, visit) {
  const r = await fetch(g.tokenUrl, {
    method: 'POST', signal: AbortSignal.timeout(15e3), headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: g.id, client_secret: g.secret, redirect_uri: callbackUrl(), grant_type: 'authorization_code', code_verifier: visit.verifier }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || typeof data.id_token !== 'string') throw new Error('Google refused the code: ' + (data.error || r.status));
  // It came straight from Google over HTTPS in answer to our secret, so the claims can be read without checking a signature.
  const claims = JSON.parse(Buffer.from(data.id_token.split('.')[1] || '', 'base64url').toString() || '{}');
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss)) throw new Error('Wrong issuer');
  if ((Array.isArray(claims.aud) ? !claims.aud.includes(g.id) : claims.aud !== g.id)) throw new Error('Meant for another site');
  if (!(claims.exp * 1000 > Date.now())) throw new Error('Expired');
  if (claims.nonce !== visit.nonce) throw new Error('Wrong nonce');
  if (!claims.sub || !claims.email || claims.email_verified !== true) throw new Error('No verified email');
  return { sub: String(claims.sub), email: String(claims.email).toLowerCase(), name: String(claims.given_name || claims.name || '') };
}

/** A free username made from the person's name or email, for the form where they choose one. */
export function suggestName(who, taken) {
  let base = (who.name || who.email.split('@')[0]).normalize('NFKD').replace(/[^A-Za-z0-9_]/g, '').slice(0, 16);
  if (base.length < 3 || /^(admin|staff|support|moderator|system|deleted_|rocketmart)/i.test(base)) base = 'player';
  for (let i = 0; i < 50; i++) { const n = i ? base + (i < 10 ? i : crypto.randomInt(100, 9999)) : base; if (!taken(n)) return n; }
  return 'player' + crypto.randomInt(10000, 99999);
}
