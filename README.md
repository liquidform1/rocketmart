# rocketmart.lol

A marketplace for game currency, items, accounts and boosting, where every order has a money back guarantee.
It needs Node.js 24 or newer and nothing else. Everything is stored in one SQLite file in `data/`.

## Run it on your computer

1. Copy `.env.example` to `.env`. Set `SITE_URL=http://localhost:4600` and `HOST=127.0.0.1`, your Gmail in `ADMIN_EMAILS`,
   and the Google keys (DEPLOY.md step 2, with the `http://localhost:4600/auth/google/callback` redirect URI).
2. Run `npm start` and open http://localhost:4600. Sign in with Google.

It starts empty: no listings, no accounts, no money. The data is in `data/market.sqlite`.

`npm test` runs the real server and checks buying, refunds, disputes, payouts, sign-in and access rules, each with its own
throwaway database. `test/crypto.test.js` and `test/google.test.js` use a stand-in for NOWPayments and Google, so no real
money or account is involved. None of this is part of the website.
## Run it for real

**DEPLOY.md** walks through putting it online at rocketmart.lol with Render: GitHub, the Google keys, the domain, and
signing in as admin. `render.yaml` is the Render setup.

Everyone signs in with Google, and nothing else. The Gmail addresses in `ADMIN_EMAILS` become admin when they sign in.
(`npm run make-admin -- you@gmail.com` does the same on a server where you can run commands.)

## Crypto payments

Buyers add funds in Bitcoin, Ethereum or Solana, and withdrawals go out in those coins. [NOWPayments](https://nowpayments.io)
holds the money in between. The code is in `lib/crypto.js` and `routes/crypto.js`.

To connect it for real:

1. Create a NOWPayments account. Ask them to turn on Custody and payouts for it, and ask whether they accept a marketplace
   for game items and accounts.
2. Turn on two-step sign-in in your NOWPayments account. Every payout from this site needs a code from that app.
3. Copy `.env.example` to `.env` and fill in the API key, and the email and password you sign in to NOWPayments with.
4. In NOWPayments, add the server's IP address to the payout whitelist. Payouts also only go to whitelisted addresses by
   default, so ask them how to allow your sellers' addresses.
5. Keep enough of each coin there. A Bitcoin withdrawal is paid from Bitcoin, and NOWPayments doesn't convert by itself for
   payouts through the API. If you hold USDT so the money keeps its value, convert some by hand before each payout
   (DEPLOY.md step 7e).

How it works:

- A payment is only added to a balance when NOWPayments says it arrived. If the coin got cheaper before it arrived, less is
  added. Too little sent means only that part is added. Anything unusual waits for staff under Admin > Money.
- Every withdrawal waits for an admin. Under Admin > Money you press "Send with crypto" (or send them all at once) and
  type the code from your NOWPayments authenticator app. That code is never stored on the site, so someone who breaks
  into the server still can't send money.
- Your fees go to the three wallets in `config.js`, from Admin > Money. 1% of everything that moves through NOWPayments stays
  there for its costs. Keep at least what users are owed in the NOWPayments balance; the page shows both.

## Sign in with Google

Google is the only way in (`lib/google.js`, `routes/google.js`). New people choose a username once. An account made before
with the same email is joined to the Google account. Changes under Security, like two-step sign-in or deleting the
account, need a sign-in from the last 15 minutes. The keys go in `.env` (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`) or in
Render's environment; DEPLOY.md step 2 shows how to make them.
## Discord boosts

With `TOKENU_API_KEY` set, Admin > Boosts sells Discord server boosts (8x, 14x, 30x, for 1 or 3 months) bought from
TokenU the moment someone pays (`lib/tokenu.js`, `routes/boosts.js`). The buyer gives their server's invite link,
sees an Invite bot button and the progress, and is refunded automatically if TokenU can't deliver. Stock is checked every
minute, and staff are told when it runs low. DEPLOY.md step 8 has the setup.

## Verify you are human

With `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` set (DEPLOY.md step 2b), sign-in, new support tickets and new
requests show Cloudflare's Turnstile box, and the site checks each answer with Cloudflare (`lib/turnstile.js`). If Cloudflare
doesn't answer, the form goes through rather than locking everyone out, and the log says so.

## Google search

`/sitemap.xml` lists every public page, product and seller, with dates and pictures, and `/robots.txt` points to it.
Product pages carry the price data Google shows in results. Once the site is online, add it to
[Google Search Console](https://search.google.com/search-console) with the "HTML tag" method, paste the code under
Admin > Settings, and submit the sitemap there.

## How the guarantee works

- The buyer pays the total from their balance. The site holds it.
- Buyers can only buy while the seller is online: seen in the last 5 minutes (`ONLINE` in `lib/catalog.js`).
- The seller has 48 hours to mark the order as delivered. If they don't, the buyer is refunded automatically.
- The seller is only paid when the buyer clicks Received.
- The buyer can open a dispute from delivery on. The seller can if the buyer hasn't clicked Received after 48 hours.
- In a dispute, the buyer and the seller each get a private ticket with support (Admin > Disputes). They can't message
  each other. Support refunds all, part or nothing.

Both times are at the top of `lib/market.js` (`DELIVER_HOURS`, `RECEIVE_HOURS`).

## Listings

Sellers choose a game and a category, then add a name and description. Each seller can have 15 products (change it
under Admin > Settings). Staff can hide or delete any product under Admin > Products, and ban people under Admin > Users. `lib/moderation.js` refuses bad words, contact
details and banned goods. Staff approve the rest under Admin > Products, and again when the text or picture changes.
The starting games and categories are in `lib/starter-games.js`. Admins can add games on the site.

## What else is in it

- **Buying:** the Buy page (direct purchases from sellers who are online), a cart, discount codes, buyer levels, saved
  products and searches with alerts, following sellers, comparing, recently viewed, a price guide, public questions, receipts.
- **Selling:** statistics, discount codes, shop settings with a welcome message and a break switch, saved answers,
  adding many products from a spreadsheet, and changing prices and stock on one page.
- **Accounts:** two-step sign-in, signed-in devices, blocking and reporting, notification settings, data download, deletion.
- **Staff:** support tickets, site codes, news, statistics, a page per user, your own list of banned words.
- **Public:** help pages (`lib/help.js`), rules, a read-only API at `/api`, `sitemap.xml`. `/pages` lists everything.

Buyer levels and invite rewards lower what you earn. Both come out of the site's own fees and can be switched off under
Admin > Settings. The levels are in `lib/deals.js`.

## Pictures

`public/logo.png` is the whole logo, `logo-text.png` the name in the header, `icon.png` / `favicon.*` the square icon, and `embed.png` the picture Discord shows.
Discord loads it from `SITE_URL` (https://rocketmart.lol unless you change it), so it only appears once the site is online.
The pictures without the Santa hat are in `logos-without-hat/`. Copy them back into `public/` after Christmas.
The icons in `public/games` belong to their owners. Those in `public/icons` are from the Free Naro Starter Icon Pack.

The admin page checks that all the money adds up.

## Not built yet

- **A NOWPayments account.** Crypto works once it is connected (see above). Holding other people's money can require a
  license, so ask someone who knows the rules in your country.
- **Email.** There is no address check, password reset or email notice.
- **A lawyer's look.** The Terms of Service and Privacy Policy (`lib/legal.js`) are complete, but marketplaces that hold
  money have rules that differ by country, and many games forbid selling accounts or currency. Have a lawyer read them.

## Files

```
config.js     name, port, folders        routes/   the pages (public, account, orders, seller, admin)
server.js     web server and security    public/   styles, scripts, fonts
lib/          database, money, layout    tools/    make-admin
```
