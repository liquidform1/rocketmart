# Putting rocketmart.lol online with Render

This takes about an hour, most of it waiting for DNS. You need:

- a GitHub account (free),
- a Render account, with a card for a paid instance (disks, where the database lives, need one),
- a Google account for the sign-in keys,
- access to the DNS settings where you bought rocketmart.lol.

Follow the steps in order. Each one says what "done" looks like.

---

## 1. Put the code on GitHub

Render takes the code from GitHub, and redeploys every time you push.

1. On https://github.com/new, create a **private** repository called `rocketmart`. Don't add a README or .gitignore.
2. In PowerShell, in the `rocketmart` folder:

   ```powershell
   git init
   git add .
   git commit -m "rocketmart.lol"
   git branch -M main
   git remote add origin https://github.com/YOUR-NAME/rocketmart.git
   git push -u origin main
   ```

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

## 3. Create the site on Render

1. On https://dashboard.render.com, choose **New > Blueprint**, connect GitHub, and pick the `rocketmart` repository.
   Render reads `render.yaml` and shows one web service called **rocketmart** with a 1 GB disk.
2. Render asks for the secret values:
   - `ADMIN_EMAILS`: the Gmail address you'll sign in with. That account becomes admin. Separate several with commas.
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: from step 2.
   - The `NOWPAYMENTS_...` values: leave them empty for now (see step 7).
3. Press **Apply** (or **Deploy Blueprint**). The first deploy takes a few minutes.

**Done when** the service shows **Live**, and its own address (like `https://rocketmart.onrender.com`, shown at the top
of the service page) opens the site. Signing in won't work on that address. Google only allows rocketmart.lol, which is
the next step.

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
3. Look through **Terms** and **Privacy** (`routes/public.js`) and have them checked. They are drafts.

**Done when** you see **Admin** in the menu and the settings are how you want them.

## 6. Get found on Google

1. On https://search.google.com/search-console, add a **Domain** property for `rocketmart.lol`. Google gives you a `TXT`
   record to add to your DNS, like in step 4. (Or add a **URL prefix** property for `https://rocketmart.lol`, choose the
   **HTML tag** method, and paste the code under **Admin > Settings > Google Search Console code**.)
2. Under **Sitemaps**, submit `https://rocketmart.lol/sitemap.xml`.

**Done when** the sitemap shows **Success**. Pages show up in Google over the following days.

## 7. Crypto payments (when you're ready)

README.md has the details. In short:

1. Create a NOWPayments account, ask for Custody and payouts, and turn on two-step sign-in there.
2. In Render, under **Environment**, fill in `NOWPAYMENTS_API_KEY`, `NOWPAYMENTS_EMAIL` and `NOWPAYMENTS_PASSWORD`, plus
   `NOWPAYMENTS_2FA_SECRET` only if you want withdrawals to go out by themselves. Saving restarts the site.
3. NOWPayments only accepts payouts from addresses you approve. In Render, open the service, then the **Connect** menu
   (top right) > **Outbound**, and add those IP ranges to the whitelist in NOWPayments' settings.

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
| "Signing in isn't set up yet" | `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set in Render > Environment |
| Google says `redirect_uri_mismatch` | The redirect URI in step 2 is exactly `https://rocketmart.lol/auth/google/callback` |
| Google says the app is in testing | Step 2.3: **Publish app** |
| No Admin menu | `ADMIN_EMAILS` has the exact Gmail you signed in with. Sign out and in again |
| The domain doesn't verify | No `AAAA` or forwarding records are left. Check the records with https://dnschecker.org |
| Everything is gone after a deploy | The disk is missing, or mounted somewhere other than `/opt/render/project/src/data` |
