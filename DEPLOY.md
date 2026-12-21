# Putting rocketmart.lol online with Render

This takes about an hour, most of it waiting for DNS. You need:

- a GitHub account (free),
- a Render account, with a card for a paid instance (disks, where the database lives, need one),
- a Google account for the sign-in keys,
- a Cloudflare account (free) for the "verify you are human" keys,
- Git on your computer (https://git-scm.com/download/win), to send the code to GitHub,
- access to the DNS settings where you bought rocketmart.lol.

Follow the steps in order. Each one says what "done" looks like.

---

## 1. Put the code on GitHub

Render takes the code from GitHub, and redeploys every time you push.

1. On https://github.com/new, create a **private** repository called `rocketmart`. Don't add a README or .gitignore.
2. Git isn't on this computer yet. Install it, then close and reopen PowerShell:

   ```powershell
   winget install --id Git.Git -e
   ```

3. Tell Git who you are (once per computer):

   ```powershell
   git config --global user.name "Your Name"
   git config --global user.email "you@example.com"
   ```

4. In PowerShell, in the `rocketmart` folder:

   ```powershell
   git init
   git add .
   git commit -m "rocketmart.lol"
   git branch -M main
   git remote add origin https://github.com/YOUR-NAME/rocketmart.git
   git push -u origin main
   ```

Rather click than type? **GitHub Desktop** (https://desktop.github.com) does the same: **File > Add local repository**,
choose the `rocketmart` folder, let it create the repository, then **Publish repository** with **Keep this code private**
ticked. Don't drag the folder onto the GitHub website instead: that uploads your `.env` and database too.

**Done when** the files show on GitHub. Check that there is **no** `data` folder and **no** `.env` file there. `.gitignore`
keeps them out, because they hold your database and your secrets.

## 2. Make the Google sign-in keys

Google is the only way to sign in, so the site needs these before anyone, including you, can get in.

1. Go to https://console.cloud.google.com, and create a project called **RocketMart** (top left, next to the Google
   Cloud logo).
2. Open **APIs & Services > OAuth consent screen** (it may be called **Google Auth Platform > Branding**) and fill in:
   - App name: **RocketMart**
   - User support email: your email
   - App domain: home page `https://rocketmart.lol`, privacy policy `https://rocketmart.lol/privacy`,
     terms of service `https://rocketmart.lol/terms`
   - Authorized domain: `rocketmart.lol`
   - Developer contact: your email
   - Audience / user type: **External**
   - Scopes (Data access): `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`. These are basic scopes, so
     Google doesn't need to review the app.
3. Under **Audience**, press **Publish app**. Until you do, only the "test users" you list there can sign in.
4. Open **APIs & Services > Credentials > Create credentials > OAuth client ID**:
   - Application type: **Web application**, name: **rocketmart.lol**
   - Authorized JavaScript origins: `https://rocketmart.lol`
   - Authorized redirect URIs: `https://rocketmart.lol/auth/google/callback`
     (also add `http://localhost:4600/auth/google/callback` if you want to try it on your own computer)
5. Press **Create** and keep the **Client ID** and **Client secret** for step 3.

**Done when** you have a client ID that ends in `.apps.googleusercontent.com` and a client secret.

## 2b. Make the Cloudflare Turnstile keys

Turnstile is the "verify you are human" box on sign-in, new support tickets and new requests. It's free, and you don't
need your domain at Cloudflare for it.

1. Sign in (or sign up) at https://dash.cloudflare.com and open **Turnstile** in the left menu.
2. Press **Add widget**:
   - Widget name: **rocketmart.lol**
   - Hostnames: `rocketmart.lol` (this covers `www` too). Add `localhost` only if you want it on your own computer.
   - Widget mode: **Managed**. Most people see a tick and nothing to do, and only suspicious visitors get a puzzle.
   - Leave pre-clearance off.
3. Press **Create**, and keep the **Site Key** and **Secret Key** for step 3.

**Done when** you have both keys. Without them the site simply has no box. On your own computer you can use Cloudflare's
test keys from `.env.example`, which always pass.

## 3. Create the site on Render

1. On https://dashboard.render.com, choose **New > Blueprint**, connect GitHub, and pick the `rocketmart` repository.
   Render reads `render.yaml` and shows one web service called **rocketmart** with a 1 GB disk.
2. Render asks for the secret values:
   - `ADMIN_EMAILS`: the Gmail address you'll sign in with. That account becomes admin. Separate several with commas.
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: from step 2.
   - `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`: from step 2b.
   - `TOKENU_API_KEY` and the `OXAPAY_...` values: leave them empty for now (see steps 7 and 8).
3. Press **Apply** (or **Deploy Blueprint**). The first deploy takes a few minutes.

**Done when** the service shows **Live**, and its own address (like `https://rocketmart.onrender.com`, shown at the top
of the service page) opens the site. Signing in won't work on that address. Google only allows rocketmart.lol, which is
the next step.

### Making the service by hand instead

If you chose **New > Web Service** rather than Blueprint, type these yourself:

| Field | Value |
| --- | --- |
| Language | Node |
| Root Directory | leave empty |
| Build Command | `npm install` |
| Start Command | `node server.js` |
| Health Check Path | `/health` |
| Instance type | any paid one |
| Disk mount path | `/opt/render/project/src/data` |
| Disk size | 1 GB |
| `SITE_URL` | `https://rocketmart.lol` |
| `TRUST_PROXY` | `1` |

Add the secret values from the list above too. Don't add `HOST` or `DATA_DIR`.

## 4. Point rocketmart.lol at Render

1. In Render, open the service, then **Settings > Custom Domains**. `rocketmart.lol` and `www.rocketmart.lol` are
   already listed from `render.yaml`. If not, press **Add Custom Domain** and type `rocketmart.lol`.
2. Note your Render address, for example `rocketmart.onrender.com`.
3. Where you manage rocketmart.lol's DNS (your registrar, like Porkbun, Namecheap or Cloudflare):
   - **Delete** any existing `A`, `AAAA` and `CNAME` records for `@` and `www`, including "parking" or "forwarding" ones.
     Render only uses IPv4, and leftover `AAAA` records break it.
   - Add the root domain, `@`, with **one** of these:
     - an `ALIAS` or `ANAME` record pointing to `rocketmart.onrender.com`, if your DNS offers that type, **or**
     - an `A` record with the value `216.24.57.1` (Render's load balancer).
   - Add `www`: a `CNAME` record pointing to `rocketmart.onrender.com`.
   - On **Cloudflare**, use `CNAME` records for both (`@` and `www` to `rocketmart.onrender.com`). Cloudflare flattens the
     root one by itself. Turn the orange cloud off (DNS only) until Render has issued the certificate.
   - If you have `CAA` records, allow `letsencrypt.org` and `pki.goog`.
4. Back in Render, press **Verify** next to each domain. DNS can take from a few minutes to a few hours.

**Done when** both domains show as verified with a certificate, `https://rocketmart.lol` opens the site with a padlock,
and `https://www.rocketmart.lol` sends you to `https://rocketmart.lol`. Render makes and renews the certificate itself.

## 5. Sign in and set up

1. Open https://rocketmart.lol/login and press **Continue with Google** with the Gmail you put in `ADMIN_EMAILS`.
   Choose your username. You're admin right away, and **Admin** shows up in the menu.
2. In **Admin > Settings**, check the buyer and seller fees, the support contact, the smallest deposit and withdrawal,
   products per seller (15), buyer levels and invite rewards.
3. Under **Admin > Settings > For the Terms and Privacy Policy**, fill in your business name, the country whose laws apply,
   and optionally an address. The **Terms of Service** and **Privacy Policy** pages fill them in. They are written in
   `lib/legal.js`, and their fees, hours and limits always follow the settings.

4. Make support@rocketmart.lol receive mail, because the site shows it in the footer, on the help page and in the Terms.
   The easiest way is email forwarding to your Gmail, at your registrar or with Cloudflare's **Email Routing**.
5. For discount codes, open **Admin > Codes**. Those take a percentage off the service fee. Sellers make codes for their own
   products under **Sell > Discount codes**. Buyers type a code in the cart.

**Done when** you see **Admin** in the menu and the settings are how you want them.

## 6. Get found on Google

1. On https://search.google.com/search-console, add a **Domain** property for `rocketmart.lol`. Google gives you a `TXT`
   record to add to your DNS, like in step 4. (Or add a **URL prefix** property for `https://rocketmart.lol`, choose the
   **HTML tag** method, and paste the code under **Admin > Settings > Google Search Console code**.)
2. Under **Sitemaps**, submit `https://rocketmart.lol/sitemap.xml`.

**Done when** the sitemap shows **Success**. Pages show up in Google over the following days.

## 7. Crypto payments (when you're ready)

OxaPay takes the payments and holds the money. Their menus change now and then, so names may differ a little.

**Coming from NOWPayments?** First pay out open withdrawals and wait for payments that are on their way there. OxaPay can't
see them. Anything left over shows up under **Admin > Money** for you to finish by hand. Then move your coins to OxaPay,
and delete the `NOWPAYMENTS_...` values in Render.

### 7a. Account

1. Sign up at https://oxapay.com, confirm your email, and turn on two-step sign-in there.
2. Write to contact@oxapay.com before you take real money:

   > We run rocketmart.lol, a marketplace for game items, accounts and Discord boosts. Do you allow this? We hold buyers'
   > payments in our OxaPay balance and pay sellers through the payout API, in BTC, ETH and SOL, to the sellers' own
   > addresses. Are there limits or checks we should know about? Can Allowed IPs on the payout key be IP ranges, because
   > our host Render uses ranges?

### 7b. Keys

1. In OxaPay, open **Merchant Service**, fill in the form for rocketmart.lol, accept **BTC, ETH and SOL**, and press
   **Generate Merchant API Key**. Leave auto withdrawal off, or there's nothing there to pay sellers with. Leave automatic
   conversion to USDT off too (see 7e).
2. Open **Payout Service** and press **Generate Payout API Key**. This key can send all your money, so never share it.
   - **Allowed IPs** makes a stolen key useless elsewhere. The addresses are in Render under **Connect > Outbound**. If
     OxaPay doesn't accept Render's ranges, Render's paid dedicated outbound addresses solve it. You can leave the field
     empty, but then anyone who gets the key can use it.
3. Optional: make a **General API key**. It only lets the site show your OxaPay balance.
4. In Render > **Environment**, add these and save. The site restarts.

   | Variable | Value |
   | --- | --- |
   | `OXAPAY_MERCHANT_KEY` | the merchant API key |
   | `OXAPAY_PAYOUT_KEY` | the payout API key |
   | `OXAPAY_GENERAL_KEY` | the general API key, or leave it out |

You don't need a callback or webhook address. The site asks OxaPay about open payments by itself.

**Done when** the Wallet page offers Bitcoin, Ethereum and Solana.

### 7c. Your code for payouts

OxaPay sends a payout as soon as the site asks, without a code of its own. So the site asks **you** for one:

1. On rocketmart.lol, open **Account > Security** and turn on **two-step sign-in** with an authenticator app.
2. Keep the recovery codes somewhere safe.

Every admin who sends payouts needs this on their own account.

### 7d. Try it with a little money

1. Open **Wallet**, add $15 in one coin, and send exactly the amount shown, before the time shown. OxaPay can't recover
   money that is sent to an address after its time ran out.
2. Wait until it's in your balance. Bitcoin can take an hour.
3. Withdraw $10 in the **same coin**, to your own wallet.
4. In **Admin > Money**, press **Send with crypto**, check the address, type the 6-digit code from your app, and press
   **Send it**. It leaves at once and can't be taken back. Without a code it's dropped after 15 minutes.

**Done when** the money is in your wallet and the withdrawal shows as sent.

### 7e. Keep the right coins

- A withdrawal in Bitcoin is paid from your Bitcoin at OxaPay, and the same goes for Ethereum and Solana. If there isn't
  enough of that coin, OxaPay refuses it, even when the total is high enough. Swap some in your OxaPay account first.
- Balances on the site are in dollars, but the coins rise and fall. You can hold a dollar coin (USDT) instead and swap
  some before each payout. If you keep Bitcoin and it falls, you make up the difference.
- **Admin > Money** shows what you owe users. Always keep at least that much at OxaPay, and not much more.

### If a payout or payment fails

| What you see | What to check |
| --- | --- |
| No crypto on the Wallet page | `OXAPAY_MERCHANT_KEY` is set in Render, and the site restarted |
| "The payment service isn't answering" | Render > **Logs**, the line that starts with `OxaPay:`. Often the merchant key is wrong, or the coin isn't switched on under Merchant Service |
| "OxaPay refused a payout", about the key or an IP | `OXAPAY_PAYOUT_KEY`, and the Allowed IPs in 7b.2 |
| "OxaPay refused a payout", about the balance | 7e: not enough of that coin. Swap some first |
| "The smallest amount for ... is" | The coin's own minimum. Add more, or use another coin |
| The code isn't accepted | Use the code of your rocketmart.lol account, not OxaPay's. Wait for the next one, and check that your phone sets its time automatically |
| A payout says **Unclear** | OxaPay's answer got lost. Look in OxaPay's payout history for the address and amount, then press **It was sent** or **It wasn't sent**. Never guess: a wrong answer can pay twice |

## 8. Discord boosts from TokenU (when you're ready)

The site can sell Discord server boosts itself: 8x, 14x and 30x, for 1 or 3 months. When someone pays, the site orders
them from TokenU at once, shows the buyer an **Invite bot** button and the progress, and refunds them automatically if
TokenU can't deliver.

1. In your TokenU dashboard, make an API key, and add money to your TokenU balance. Boosts are paid from it.
2. In Render > **Environment**, add `TOKENU_API_KEY` with that key, and save.
3. Open **Admin > Boosts** and type what TokenU charges you for each package you want to sell (the
   costs are in your TokenU dashboard). The site sells it for 20% more. Choose when stock counts as low, and press
   **Save**. The packages appear under Discord > Boosts, on the Buy page and on the home page, sold by the **RocketMart**
   shop account.

**Done when** Admin > Boosts shows your TokenU balance, and each package shows how many are left.

- **Sold out:** all six packages are always on the site. One without a cost, or that your balance doesn't cover, is shown as
  sold out and can't be bought. To take one off the site, press **Hide** under **Admin > Products**.
- **Still sold out after adding money?** Admin > Boosts says why under **Your price**. Usually the cost isn't typed in yet: TokenU
  doesn't tell the site its prices. Type the cost of the whole package, not of one boost.
- **Stock** follows your TokenU balance. It's refreshed every minute, and checked again before every payment, so nobody can
  buy more than the balance covers. If TokenU doesn't answer, nothing is sold. Admins get a notification when a package
  runs low.
- **Prices** are TokenU's cost plus the markup (20%, change it on the same page). After each order the cost is updated to
  what TokenU really charged, and the price follows. The service fee comes on top, as on every product.
- **Money:** all of the price counts as your income under Admin > Money > Fees. TokenU's cost is paid from your TokenU
  balance, so keep it topped up. Admin > Boosts shows what each package cost you.
- **Orders** complete by themselves 48 hours after the boosts arrive, unless the buyer opens a dispute.
- **Risk:** boosts like these break Discord's rules, and Discord can remove them. Decide what you do when that happens
  before you sell them, and say it in the product description if needed.

## Every day after that

- **Changes:** push to GitHub (`git add .`, `git commit -m "what changed"`, `git push`). Render deploys by itself. The site
  is gone for a few seconds during each deploy, because the disk can only be used by one copy at a time.
- **Backups:** Render takes a snapshot of the disk every day and keeps it for 7 days (service > **Disks**). For more,
  download the database now and then from the service's **Shell** tab.
- **Logs:** the service's **Logs** tab. `https://rocketmart.lol/health` answers `ok` when the site is up.
- **More room:** raise `sizeGB` in `render.yaml` (a disk can grow, never shrink), or pick a bigger plan for more speed.

## If something doesn't work

| What you see | What to check |
| --- | --- |
| "No open ports detected" in the log | Push the newest code, and remove `HOST` from Render > Environment |
| "Signing in isn't set up yet" | `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set in Render > Environment |
| Google says `redirect_uri_mismatch` | The redirect URI in step 2 is exactly `https://rocketmart.lol/auth/google/callback` |
| Google says the app is in testing | Step 2.3: **Publish app** |
| The human check says it's for another site | Add `rocketmart.lol` under Hostnames in the Turnstile widget |
| No Admin menu | `ADMIN_EMAILS` has the exact Gmail you signed in with. Sign out and in again |
| The domain doesn't verify | No `AAAA` or forwarding records are left. Check the records with https://dnschecker.org |
| Everything is gone after a deploy | The disk is missing, or mounted somewhere other than `/opt/render/project/src/data` |
