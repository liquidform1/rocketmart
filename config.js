// rocketmart.lol configuration. Every value can also be set as an environment variable.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
// Secrets go in a file called .env next to this one (see .env.example). Values already set in the environment win.
// The tests (npm test) never read it, so your own keys and addresses can't change what they check.
// Render (which sets RENDER) never reads it either: its settings are under Environment, and a .env from this computer
// would make the site listen only to itself there.
const onRender = !!process.env.RENDER;
if (!process.env.NODE_TEST_CONTEXT && !onRender) try { process.loadEnvFile(path.join(root, '.env')); } catch { /* no .env file */ }
const env = process.env;


export default {
  siteName: env.SITE_NAME || 'rocketmart.lol',
  currency: '$',
  siteUrl: (env.SITE_URL || 'https://rocketmart.lol').replace(/\/+$/, ''), // used in link previews
  root,

  host: onRender ? '0.0.0.0' : env.HOST || '0.0.0.0', // HOST=127.0.0.1 in .env keeps it to your own computer. Render needs 0.0.0.0
  port: Number(env.PORT) || 4600,

  dataDir: env.DATA_DIR || path.join(root, 'data'),
  dbPath: env.DB_PATH || path.join(env.DATA_DIR || path.join(root, 'data'), 'market.sqlite'),

  // Set to 1 when the site sits behind an HTTPS proxy (Render, Nginx, Cloudflare).
  trustProxy: env.TRUST_PROXY === '1',

  // Crypto payments (lib/crypto.js). OxaPay holds the money. Without the merchant key, crypto is switched off.
  oxapay: {
    url: (env.OXAPAY_URL || 'https://api.oxapay.com/v1').replace(/\/+$/, ''),
    merchant: env.OXAPAY_MERCHANT_KEY || '', // to receive payments
    payout: env.OXAPAY_PAYOUT_KEY || '', // to send money. Whoever has it can empty the OxaPay balance
    general: env.OXAPAY_GENERAL_KEY || '', // optional: shows the OxaPay balance under Admin > Money
  },
  // Sign in with Google. Make a "Web application" OAuth client at https://console.cloud.google.com/apis/credentials
  // with the redirect URI <your site>/auth/google/callback. Without both values the Google button is hidden.
  google: {
    id: env.GOOGLE_CLIENT_ID || '',
    secret: env.GOOGLE_CLIENT_SECRET || '',
    authUrl: env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
  },
  // Cloudflare Turnstile, the "verify you are human" box on sign-in and a few forms. Without both keys there is no box.
  turnstile: {
    siteKey: env.TURNSTILE_SITE_KEY || '',
    secret: env.TURNSTILE_SECRET_KEY || '',
    verifyUrl: env.TURNSTILE_VERIFY_URL || 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
  },
  // Gmail addresses that become admin when they sign in, separated by commas. Yours, at least.
  adminEmails: (env.ADMIN_EMAILS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean),
  // Discord boosts from TokenU (lib/tokenu.js). The key is under API in your TokenU dashboard.
  tokenu: {
    key: env.TOKENU_API_KEY || '',
    url: (env.TOKENU_URL || 'https://dev.tokenu.net/api/v1/reseller').replace(/\/+$/, ''),
  },
  // Where the site's own fees go. Only changeable here, so nobody who gets into an admin account can swap them.
  wallets: {
    btc: 'bc1qc64chuqw53xpm7t0ngg4m9qq2vxjekhpen6u4j',
    eth: '0xbA36733dF904a8b7A773565F8FDA0f81afc2922F',
    sol: 'FbPPsSeCUmuK6427h8q86jbizXE2uowzWbH89mr5tKAQ',
  },
};
