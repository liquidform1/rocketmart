// Cloudflare Turnstile, the "verify you are human" check (https://developers.cloudflare.com/turnstile/).
// The box on the page is drawn by Cloudflare's script (see app.js and layout.js). It puts a one-time token in the form,
// and we ask Cloudflare whether that token is good before doing what the form asks. Without keys, nothing is checked.
import config from '../config.js';
import { html } from './util.js';

const t = config.turnstile;
export const turnstileOn = () => !!(t.siteKey && t.secret);
export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

/** The box, for inside a form. `action` names the form in Cloudflare's statistics. */
export const humanBox = action => turnstileOn() ? html`<div class="human-check" data-sitekey="${t.siteKey}" data-action="${action}"></div>` : '';

/** Whether the person who sent this form passed the check. */
export async function isHuman(c) {
  if (!turnstileOn()) return true;
  const token = String(c.b['cf-turnstile-response'] || '');
  if (!token || token.length > 2048) return false;
  try {
    const r = await fetch(t.verifyUrl, { method: 'POST', signal: AbortSignal.timeout(10e3), body: new URLSearchParams({ secret: t.secret, response: token, remoteip: c.ip || '' }) });
    const d = await r.json();
    if (d.success !== true) console.error('Turnstile said no:', (d['error-codes'] || []).join(', '));
    return d.success === true;
  } catch (e) {
    // Cloudflare itself didn't answer. Rather than locking everyone out, let this one through and say so in the log.
    console.error('Turnstile is not answering, form allowed:', e.message);
    return true;
  }
}
