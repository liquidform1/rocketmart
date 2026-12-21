// Signing in. The only way in is Google (the checks are in lib/google.js).
import config from '../config.js';
import { get, run, insert } from '../lib/db.js';
import { html, raw, text, fail, limit, localPath, token, UserError, HOUR } from '../lib/util.js';
import { hashPassword } from '../lib/auth.js';
import { startStep } from '../lib/totp.js';
import { googleOn, start, finish, suggestName } from '../lib/google.js';
import { turnstileOn, humanBox, isHuman } from '../lib/turnstile.js';
import { enter } from './account.js';

/** Google's "G", as its brand rules ask for on a sign-in button. */
export const googleLogo = raw('<svg class="g-logo" viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>');
export const googleButton = (next = '/', label = 'Continue with Google') => html`<a class="btn google" href="/auth/google?next=${encodeURIComponent(next)}">${googleLogo}${label}</a>`;

// People who came back from Google but still have to choose a username. Kept here, never in their browser.
const waiting = new Map();
const USERNAME = /^[A-Za-z0-9_]{3,20}$/;
const isOwner = email => config.adminEmails.includes(email.toLowerCase());

/** Lets someone in after Google: staff by ADMIN_EMAILS, and the second step if they turned it on. */
function letIn(c, u, email, next) {
  if (isOwner(email) && u.role !== 'admin') run(`UPDATE users SET role='admin' WHERE id=?`, u.id);
  if (u.totp) { c.cookie('rm_step', startStep(u.id, next), 600); return c.redirect('/login/code'); }
  enter(c, u.id, next);
}

export default app => {
  const signInPage = c => {
    if (c.user) return c.redirect('/');
    const next = localPath(c.q.next || '/');
    c.page('Sign in', html`<h1>Sign in</h1><p>New here or coming back, it's the same button. New accounts choose a username once.</p>
${googleOn() ? turnstileOn() ? html`<form method="post" action="/auth/google">${c.csrf}<input type="hidden" name="next" value="${next}">${humanBox('signin')}<button class="btn google">${googleLogo}Continue with Google</button></form>` : googleButton(next) : html`<p class="flash">Signing in isn't set up yet. The site owner adds the Google keys to it (see DEPLOY.md).</p>`}
<p class="muted after-form">We only get your name and email from Google, never your password. By continuing you accept the <a href="/terms">terms</a>.</p>`, { active: 'login', wide: false });
  };
  app.get('/login', signInPage);
  app.get('/register', c => c.redirect('/login' + (c.q.next ? '?next=' + encodeURIComponent(localPath(c.q.next)) : '')));

  const toGoogle = (c, next) => {
    limit('google' + c.ip, 30, 15 * 60e3);
    const { url, visit } = start();
    c.cookie('rm_google', Buffer.from(JSON.stringify({ ...visit, next: localPath(next || '/') })).toString('base64url'), 600);
    c.redirect(url);
  };
  // With Turnstile on, the way to Google goes through the form on /login, which carries the check.
  app.get('/auth/google', c => {
    if (!googleOn()) return c.missing();
    if (turnstileOn()) return c.redirect('/login' + (c.q.next ? '?next=' + encodeURIComponent(localPath(c.q.next)) : ''));
    toGoogle(c, c.q.next);
  });
  app.post('/auth/google', async c => {
    if (!googleOn()) return c.missing();
    if (!await isHuman(c)) { c.flash('error', 'Please finish the "verify you are human" check, then press the button again.'); return c.redirect('/login' + (c.b.next && c.b.next !== '/' ? '?next=' + encodeURIComponent(localPath(c.b.next)) : '')); }
    toGoogle(c, c.b.next);
  });

  app.get('/auth/google/callback', async c => {
    let visit = null;
    try { visit = JSON.parse(Buffer.from(c.cookies.rm_google || '', 'base64url')); } catch { /* none */ }
    c.cookie('rm_google', '', 0);
    if (!googleOn() || !visit?.state || c.q.state !== visit.state) { c.flash('error', 'That sign-in had expired. Please try again.'); return c.redirect('/login'); }
    if (c.q.error || !c.q.code) { c.flash('error', 'Signing in with Google was canceled.'); return c.redirect('/login'); }
    let who;
    try { who = await finish(String(c.q.code), visit); } catch (e) { console.error('Google sign-in:', e.message); c.flash('error', 'Signing in with Google didn\'t work. Please try again.'); return c.redirect('/login'); }

    // Their account is found by Google's id for them. An account from before Google, with the same email, is theirs too.
    // Nobody can make an account without Google any more, so every email on the site was checked by Google.
    let u = get('SELECT * FROM users WHERE google_sub=?', who.sub);
    if (!u) {
      u = get('SELECT * FROM users WHERE lower(email)=?', who.email);
      if (u?.google_sub) { c.flash('error', 'That email belongs to an account that signs in with a different Google account.'); return c.redirect('/login'); }
      if (u) run('UPDATE users SET google_sub=? WHERE id=?', who.sub, u.id);
    }
    if (u) {
      if (u.banned) { c.flash('error', 'This account is banned. Contact support if you think that\'s a mistake.'); return c.redirect('/login'); }
      // Keep the email the same as at Google, unless another account here uses it.
      if (u.email.toLowerCase() !== who.email && !get('SELECT 1 FROM users WHERE lower(email)=? AND id<>?', who.email, u.id)) run('UPDATE users SET email=? WHERE id=?', who.email, u.id);
      return letIn(c, u, who.email, visit.next);
    }
    const key = token(24);
    waiting.set(key, { ...who, next: visit.next, until: Date.now() + 30 * 60e3 });
    for (const [k, w] of waiting) if (w.until < Date.now()) waiting.delete(k);
    c.cookie('rm_welcome', key, 1800);
    c.redirect('/welcome');
  });

  const pending = c => { const w = waiting.get(c.cookies.rm_welcome); return w && w.until > Date.now() ? w : null; };
  const welcome = (c, name) => c.page('Choose a username', html`<h1>Welcome</h1><p>You're joining with ${pending(c).email}. One more thing:</p><form method="post" action="/welcome">${c.csrf}<label>Username<input name="username" required minlength="3" maxlength="20" pattern="[A-Za-z0-9_]+" value="${name}" autocomplete="username" autofocus><small class="muted">Everyone can see it, and it can't be changed later. Letters, numbers and underscores.</small></label><label class="check"><input type="checkbox" name="agree" value="1" required> I've read the <a href="/terms">terms</a></label><button class="btn">Create account</button></form>`, { active: 'login', wide: false });
  app.get('/welcome', c => {
    if (c.user) return c.redirect('/');
    const w = pending(c);
    if (!w) return c.redirect('/login');
    welcome(c, suggestName(w, n => !!get('SELECT 1 FROM users WHERE username=?', n)));
  });
  app.post('/welcome', async c => {
    const w = pending(c);
    if (!w) { c.flash('error', 'That took too long. Sign in with Google again.'); return c.redirect('/login'); }
    try {
      const username = text(c.b.username, 'The username', 3, 20);
      if (!USERNAME.test(username)) fail('Usernames are 3 to 20 letters, numbers or underscores.');
      if (/^(admin|staff|support|moderator|system|deleted_|rocketmart)/i.test(username)) fail('That username is reserved. Choose another one.');
      if (!c.b.agree) fail('Read and accept the terms first.');
      if (get('SELECT 1 FROM users WHERE username=?', username)) fail('That username is taken.');
      if (get('SELECT 1 FROM users WHERE google_sub=? OR lower(email)=?', w.sub, w.email)) fail('You already have an account. Sign in again.');
      limit('register' + c.ip, 10, HOUR);
      const friend = c.cookies.rm_friend && get('SELECT id FROM users WHERE username=? AND banned=0', c.cookies.rm_friend);
      // The password column stays filled with something nobody knows. Nobody signs in with a password.
      const id = insert('users', { email: w.email, username, pass: await hashPassword(token()), has_password: 0, google_sub: w.sub, created_at: Date.now(), last_seen: Date.now(), referred_by: friend ? friend.id : null });
      waiting.delete(c.cookies.rm_welcome); c.cookie('rm_welcome', '', 0);
      if (c.cookies.rm_friend) c.cookie('rm_friend', '', 0);
      letIn(c, get('SELECT * FROM users WHERE id=?', id), w.email, w.next);
    } catch (e) { if (!(e instanceof UserError)) throw e; c.flash('error', e.message); welcome(c, String(c.b.username || '')); }
  });
};
