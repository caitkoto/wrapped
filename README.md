# Wrapped — launch guide

Wrapped is a wishlist app for the people you buy for. Everyone keeps their own wishlist and chooses who can see it. People mark what they've bought, and **the list's owner never sees what's been bought until the buyer's reveal date — and never who bought it.**

It runs entirely on free plans. Total cost: **$0**.

| Service | What it does | Account |
|---|---|---|
| **GitHub** | Hosts the website (GitHub Pages) and runs a small keep-alive job | New, free |
| **Supabase** | The database and sign-in | New, free. Sign in with GitHub, no extra password |
| **Brevo** | Sends the 6-digit sign-in codes | New, free |

Do the steps in order. Save every password and key mentioned here in **My Drive › DrivePasswordStorage**.

> Sending the codes through Gmail directly was tried first. Gmail responded too slowly for Supabase ("Context deadline exceeded" / HTTP 504), so Brevo is used instead.

---

## What's in this folder

| Path | What it is |
|---|---|
| `PROJECT_CONTEXT.md` | **Read first** if you're new to the project (or an AI picking it up): what Wrapped is, how it's built and shipped, decisions and why. |
| `docs/` | The app itself. GitHub Pages serves this folder. |
| `docs/config.js` | **The only file you edit** (step 3): your Supabase address and public key. |
| `supabase/schema.sql` | The database: tables, privacy rules and app functions. Pasted into Supabase once (step 2). |
| `supabase/functions/send-invite/` | The invite-email function (step 8). Pasted into Supabase once. |
| `supabase/migrations/` | Update scripts for a database that's already running. Each one is run once, in order (see *Releasing an update*). |
| `docs/version.json` | The current app version. Open apps compare against it and refresh themselves when it changes. |
| `.github/workflows/deploy.yml` | Automatic releases: on every push, runs new database updates, then publishes the app (see *Automatic releases*). |
| `tools/apply_migrations.sh` | What the deploy workflow uses to run each database update exactly once. |
| `.github/workflows/keepalive.yml` | Pings the database every 3 days so the free plan doesn't pause it. |
| `tests/` | Developer checks: 155 privacy-rule tests and 83 tests of the app's database calls and the invite function, each run against a fresh install and an upgraded one. Not needed to run the app. |
| `tools/build_preview.py` | Rebuilds the clickable preview with sample data. Not needed to run the app. |
| `tools/bump_version.py` | Sets a new version number everywhere it lives (`app.js`, `sw.js`, `version.json`). |

> **Mac tip:** `.github` starts with a dot, so Finder hides it. Press **⌘ Shift .** in Finder to show hidden files.

---

## Step 1 — Create your GitHub account

1. Go to **github.com** → **Sign up**. Use your personal email.
2. Pick a username. It becomes part of your app's web address: `https://USERNAME.github.io/wrapped/`.
3. Verify your email, and save the password in DrivePasswordStorage.

## Step 2 — Create the database (Supabase)

1. Go to **supabase.com** → **Start your project** → **Continue with GitHub**, and approve.
2. If it asks you to create an organization, name it anything (e.g. "Personal") and choose the **Free** plan.
3. Click **New project**:
   - **Name:** `wrapped`
   - **Database password:** click **Generate a password**, then save it in DrivePasswordStorage. The app never uses it, but you'll want it if you ever need direct access.
   - **Region:** **Canada (Central)**
   - Click **Create new project**. Setup runs for a minute or two.
4. In the left sidebar, open **SQL Editor** → **New query**.
5. Open `supabase/schema.sql` from this folder in any text editor (TextEdit is fine), select all, copy, and paste it into the query box.
6. Click **Run**. You should see **"Success. No rows returned."**
   - If you see an error, the most likely cause is that only part of the file was pasted. Clear the box and paste the whole file again.

## Step 3 — Connect the app to the database

1. In Supabase, open **Project Settings** (gear icon) → **API Keys**. On some layouts it's **Settings → API**.
2. Copy two things:
   - **Project URL** — looks like `https://abcdefgh.supabase.co`. It may also be under **Settings → Data API**.
   - **Publishable key** — starts with `sb_publishable_`. Older projects call it the **anon / public** key.
3. Open `docs/config.js` in a text editor and replace the two placeholders, keeping the quote marks:
   ```js
   SUPABASE_URL: 'https://abcdefgh.supabase.co',
   SUPABASE_KEY: 'sb_publishable_xxxxxxxxxxxxxxxx',
   ```
4. Save the file.

> The publishable key is designed to be public: it goes into the website, and the privacy rules in the database do the protecting. **Never** use the key labelled **secret** or **service_role**.

## Step 4 — Make sign-in emails work

Supabase's built-in email only delivers to the person who owns the project, so your family wouldn't receive their codes. Brevo, a free email-sending service, sends them instead.

**4a. Set up Brevo**

1. Sign up at **brevo.com** with your personal email and choose the free plan.
2. Click your account name (top right) → **Settings** → **Senders, Domains, IPs** → **Senders** → **Add a sender**:
   - **From name:** `Wrapped`
   - **From email:** your personal email
   - Verify it with the code Brevo emails you.
   - Brevo warns that free addresses like Gmail can't be authenticated. That's expected: your codes will arrive from a Brevo `@brevosend.com` address with the sender name "Wrapped."
3. **Settings** → **SMTP & API** → **SMTP** tab:
   - Note the **Login** (it looks like `xxxxxx@smtp-brevo.com`).
   - Click **Generate a new SMTP key**, name it `Wrapped`, and save the key in DrivePasswordStorage. Brevo shows it only once.

**4b. Plug Brevo into Supabase**

1. In Supabase, open **Authentication** → **Emails** → **SMTP Settings**, and turn on **Enable custom SMTP**.
2. Fill in:
   - **Sender email:** the address you verified in Brevo
   - **Sender name:** `Wrapped`
   - **Host:** `smtp-relay.brevo.com`
   - **Port:** `587`
   - **Username:** the Brevo SMTP **Login**, not your email address
   - **Password:** the Brevo SMTP key
3. Click **Save**.

**4c. Put the code in the emails**

The app signs people in with a 6-digit code rather than a link. A link would open in Safari instead of the home-screen app. Still in **Authentication → Emails**, open the **Templates** tab and edit these two templates the same way:

- **Confirm signup** (used the first time someone signs in)
- **Magic Link** (used every time after)

For each one, set:

- **Subject:** `Your Wrapped sign-in code`
- **Body** (replace everything in the box):
  ```html
  <h2>Your Wrapped sign-in code</h2>
  <p style="font-size:28px;letter-spacing:4px"><strong>{{ .Token }}</strong></p>
  <p>Enter this code in the Wrapped app. If you didn't ask for it, you can ignore this email.</p>
  ```
- Click **Save**.

## Step 5 — Put the app online (GitHub Pages)

1. On github.com, click **+** (top right) → **New repository**:
   - **Name:** `wrapped`
   - **Public.** GitHub Pages is free only for public repositories. Public means the *code* is visible; nobody's lists or data are, because those live in Supabase behind the privacy rules.
   - Leave everything else as is and click **Create repository**.
2. On the next page, click **uploading an existing file**. Drag in from this folder: the `docs` folder, `supabase` folder, `tests` folder, `tools` folder and `README.md`. Then click **Commit changes**.
3. Add the keep-alive job by hand (the hidden `.github` folder doesn't drag in):
   - **Add file** → **Create new file**.
   - Name it exactly `.github/workflows/keepalive.yml`. Typing the `/` creates the folders.
   - Open `.github/workflows/keepalive.yml` from this folder, copy everything, and paste it in.
   - Click **Commit changes**.
4. Turn on the website:
   - Go to **Settings** → **Pages**.
   - Under **Build and deployment**, set **Source** to **Deploy from a branch**, **Branch** to `main`, and **Folder** to `/docs`.
   - Click **Save**.
5. Wait a minute, then refresh the Pages screen. It shows **"Your site is live at https://USERNAME.github.io/wrapped/"**. That's your app link.
6. Test the keep-alive job: go to the **Actions** tab → **Keep database awake** → **Run workflow** → **Run workflow**. Within a minute it should show a green check.
   - If it fails on the "Monthly heartbeat" step, go to **Settings → Actions → General → Workflow permissions**, choose **Read and write permissions**, Save, and run it again.

**Optional:** in Supabase, open **Authentication → URL Configuration** and set **Site URL** to your app link.

## Step 6 — Try it yourself first

1. On your phone, open your app link **in Safari** (iPhone) or **Chrome** (Android).
2. Add it to your home screen:
   - **iPhone:** tap Share (square with an arrow) → **Add to Home Screen** → **Add**.
   - **Android:** tap ⋮ → **Add to Home screen** (or **Install app**).
3. **Open Wrapped from the new home-screen icon** and sign in there. The home-screen app keeps its own sign-in, separate from Safari.
4. Enter your email. The code arrives from a Brevo address with the sender name "Wrapped"; check spam the first time.
5. Go through the first-time setup: your name and birthday, a quick how-it-works, and who to share with. Add a few wishes.
6. Check the light/dark setting under **Settings → Appearance**.

## Step 7 — Invite people

1. Do step 8 first, so invites arrive by email.
2. Go to **People → + Add**. Enter their email (the one they'll sign in with) and, optionally, their name. Leave **Email them an invite** ticked.
   Or pick **Text** to send the invite from your phone's share sheet (Messages, WhatsApp…).
3. They get "Cait added you on Wrapped" with a button to open the app. When they sign in, you're already in their **People**, under **Added you**, with a one-tap **Share mine**.
4. Sharing goes one way: someone sees another person's list only if that person shared it with them (or they can see the list of someone who keeps it; see *Lists for someone else*).

**Tell first-timers:** add the app to your home screen first, then sign in from the icon.

---

## Step 8 — Turn on invite emails

Sign-in codes already go through Brevo (step 4). Invites use Brevo too, but through a small Supabase function, so it needs an API key rather than the SMTP key.

**8a. Get a Brevo API key**
1. In Brevo, click your name (top right) → **SMTP & API** → **API Keys** tab → **Generate a new API key**. Name it `Wrapped invites`.
2. Copy the key (it starts with `xkeysib-`). Save it in **My Drive › DrivePasswordStorage**; Brevo won't show it again. If Brevo offers an expiry setting, choose **never expires** (the default expires after 90 days unused).

**8b. Let Supabase use it.** Brevo blocks API calls from computers it hasn't seen before, and Supabase sends from a different address each time.
1. In Brevo: your name → **Security** → **Authorized IPs**.
2. Next to **API keys**, click **Deactivate blocking**, then confirm. Leave the setting for SMTP keys as it is.

**8c. Add the function**
1. In Supabase, open your project → **Edge Functions** (left sidebar) → **Deploy a new function** → **Via Editor**.
2. Name it exactly `send-invite`.
3. Delete the sample code, then paste in everything from `supabase/functions/send-invite/index.ts`.
4. Click **Deploy function**.

**8d. Add its settings.** **Edge Functions → Secrets**, add these three (Key and Value), then **Save**:

| Key | Value |
|---|---|
| `BREVO_API_KEY` | the key from 8a |
| `INVITE_FROM_EMAIL` | the sender email you verified in Brevo (step 4) |
| `APP_URL` | your app's address, e.g. `https://caitkoto.github.io/wrapped/` |

**8e. Test it:** in the app, **People → + Add**, enter another email of yours, and check that inbox (and spam).

**Profile photos** need no setup: update 004 creates a public `avatars` storage bucket. Photos are shrunk to a small square before upload. Anyone who has a photo's exact link could open it, so don't use one you'd mind being public.

---

## Lists for someone else

For a child, or a partner who won't keep their own. **People → + Make a list for someone else**, then choose **Someone on Wrapped** (pick them from your People; they're asked to accept straight away) or **Not on Wrapped** (name, birthday, optional email for if they join later).
- You add and edit their wishes. You see what's been bought (never by whom), and once something's fully bought you can **Given — clear it** (not once it's linked, below).
- Everyone who can see your wishlist can see theirs, and can buy from it.
- **Manage** (top of their list): name, birthday, photo; add **co-managers** by email (they get an invite). Anyone who can see a co-manager's list can see it too.
- **Who's this list for?** (Manage): enter their email to link it to their account. They're asked to accept on their Wishlist (or when they first sign in). From the moment you ask, they can't see the list or what's been bought from it, even if they say no thanks.
- **Once they accept** it becomes their Wishlist: they add and edit wishes and never see what's bought or by whom. You and your co-managers keep editing and still see what's bought; everyone who saw it through you still does. Their name, birthday and photo are theirs to change.
- On a linked list, **new co-managers need the person's OK**, and the person can remove anyone (**Manage** on their Wishlist, or Settings › Sharing). Co-managers can step away themselves.
- Deleting the list also deletes people's records of gifts bought from it.

## Day to day

- **Wishlist:**
  - **+ Add** for a new wish: size, colour or version, link, price or price range, quantity, notes.
  - **Several colours?** Tap **+ Add another colour or version**, then choose **I'd like all of these** (each can be bought separately) or **Any one is fine** (one purchase completes it).
  - Tap the **star** on things you really want.
  - Tap a wish to edit or remove it.
  - Gifts past their reveal date appear under **Received**; tap **Clear** once they're in hand.
- **People:** the wishlists you can see.
  - **+ Add** shares your wishlist with someone and invites them by email or text.
  - **Added you** lists people who share with you but can't see yours: **Share mine**, or **No thanks** to drop the prompt (you can still share later from Settings).
  - A **New** tag marks wishes added since you last opened someone's list (first visit: the past week). People shows how many are new.
  - Tap a person, then tap any item to see notes and the link and to mark **I bought this**.
  - When you mark something, pick the reveal date and, optionally, what you actually paid.
  - **+ Record a gift that's not on their list** logs off-list gifts.
  - **Hide [name]'s list** (bottom of their list) takes it out of People. They aren't told.
- **Settings:** name, birthday, photo (drag and zoom to crop), light or dark mode, and **Sharing**: everyone you're connected to, both directions. Tap someone to resend an invite, share yours, stop sharing, hide their list or bring it back, or **Remove** them (stops sharing yours and hides theirs).
- **Gifts:** everything you've bought, grouped by person, with totals. Tap any gift to change the reveal date or price, or to **Uncheck** it.
- **The bow** in the middle of the tab bar opens the how-it-works guide.

## Good to know

- **Privacy is enforced by the database, not just hidden on screen.** Even someone poking around with browser tools can't see purchases on their own list.
- **Small groups limit anonymity.** If only two people shop from a list, each can work out what the other bought. That's simple maths, not a bug.
- **Anyone with the link can create an account**, but they see nothing unless someone shares a list with their email.
- **Free-plan limits** (500 MB of data, 50,000 users a month, Brevo's free daily email allowance) are far beyond what you'll use.
- **Keep-alive:** the workflow pings the database every 3 days. On the 1st of each month it also makes a tiny "Heartbeat" update, because GitHub switches off schedules in repositories that sit untouched for 60 days.

## Troubleshooting

| Problem | Fix |
|---|---|
| App says **"Almost there… isn't connected"** | `docs/config.js` still has placeholders, or the edited file wasn't uploaded. Fix it in GitHub: open the file → pencil icon → edit → **Commit changes**. |
| **"Email address not authorized"**, or codes never arrive | Custom SMTP isn't on, or the Brevo Login/SMTP key is wrong (step 4b). Also check spam. |
| **HTTP 504** when sending a code | The email service is too slow. Check Supabase → Logs → Auth for "Context deadline exceeded". This happened with Gmail; Brevo fixed it. |
| Email arrives with a link but **no code** | The template change was missed. Edit **both** templates (step 4c). |
| **"Token has expired or is invalid"** | Use the newest code (each new request replaces the old one) and enter it within an hour. |
| App can't load anything after a quiet stretch | The Supabase project paused. Open the Supabase dashboard and click **Restore**, then check the GitHub **Actions** tab shows recent green runs. |
| **Actions** tab shows "This scheduled workflow is disabled" | Click **Enable workflow**. |
| Invite says **"Invite emails aren't set up yet"** | One of the three secrets in step 8d is missing or misspelled. |
| Invite says **"The email service refused it (Brevo is blocking unknown IPs)"** | Step 8b: deactivate blocking for API keys. Brevo also emails you each time it blocks one. |
| Invite fails with **"Failed to send a request to the Edge Function"** or **404** | The function isn't deployed, or isn't named exactly `send-invite` (step 8c). |
| Invite fails with **401 / Invalid JWT** | In Supabase → Edge Functions → `send-invite` → **Details**, turn off JWT verification (the "Verify JWT" or "Enforce JWT verification" switch) and save. That's safe: the function checks who's asking against the database itself. |
| Photo won't upload | Make sure migration 004 ran (it creates the `avatars` bucket). Very large photos are shrunk on the phone first, so size isn't the issue. |
| Changed something on GitHub but the phone shows the old version | Close and reopen the app. If that doesn't help, pull down to refresh in Safari. |

## Automatic releases

Once set up, a release is just a push to GitHub: the **Deploy** workflow runs any new file in `supabase/migrations/` (each one only once, tracked in a private `wrapped_meta` schema), and only if that succeeds, publishes `docs/`. The app never goes live ahead of its database.

One-time setup:
1. **Database secret.** In Supabase, click **Connect** (top of the project) → **Session pooler** → copy the URI. (Use the session pooler: GitHub's servers can't reach the direct connection.) Replace `[YOUR-PASSWORD]` with your database password — if you don't have it, **Project Settings → Database → Reset database password** (nothing else in Wrapped uses it). Save the finished string in **My Drive › DrivePasswordStorage**.
2. In GitHub: **wrapped → Settings → Secrets and variables → Actions → New repository secret**. Name `SUPABASE_DB_URL`, value: the string from step 1.
3. **Settings → Pages → Build and deployment → Source: GitHub Actions.**

The first run checks which updates you already ran by hand and records them, so nothing runs twice. The invite-email function (step 8c) is still deployed by hand; it rarely changes.

## Releasing an update (by hand)

Only needed if automatic releases aren't set up.

Open apps check `docs/version.json` when they start, when they come back to the foreground, and every 30 minutes. If it has changed, they refresh themselves, waiting until any open form is closed so nothing being typed is lost. Phones that already have Wrapped open move to the new version on their own.

For every update, in this order:
1. **Database first (if the update includes a migration).** In Supabase → SQL Editor → New query, paste the new file from `supabase/migrations/` and click **Run**. Older app versions keep working against the updated database, so doing this first is safe.
2. **New version number.** Run `python3 tools/bump_version.py`, or edit the version in `docs/app.js`, `docs/sw.js` and `docs/version.json` to match.
3. **Upload the changed files** to GitHub. In the repository, open the `docs` folder → **Add file** → **Upload files** → drag the files in → **Commit changes**. Files with the same name are replaced. Upload `version.json` *last*, or in the same commit, so apps don't refresh before the new files are there.
4. **Never overwrite `docs/config.js`** with a copy that still has placeholders.

### Update log
| Version | What changed | Database migration |
|---|---|---|
| 2026.11.28-2 | Several colours/versions per wish ("all of these" or "any one"); automatic refresh to new versions | `002_versions.sql` |
| 2026.11.28-3 | Size and the first colour share one row in the wish form | none |
| 2026.11.28-4 | Extra colours stack in the colour column; partly-received wishes show in Received with what's still wanted | none |
| 2026.11.28-5 | Clear a partly-received wish from Received; renaming colours keeps their purchases | `003_received_and_renames.sql` |
| 2026.11.28-6 | Opened items stand out in light mode | none |
| 2026.11.28-7 | People hub with invite emails and one-tap share-back; lists for someone else (co-managers, hand-off); New tags; profile photos; faster page switching | `004_people_managed_new.sql` + step 8 |
| 2026.11.28-8 | Sharing managed in Settings; text invites; photo cropping; co-managers picked from your people; "No thanks" and hide a list; sign-up adds photo + home-screen step; centred New tag | `005_hide_and_no_thanks.sql` (after 004) |
| 2026.11.28-9 | "New in Wrapped" popup after updates (shows once per device); automatic releases | none |
| 2026.11.28-10 | Linked lists replace hand-off: "Who's this list for?" asks the person to accept; they approve and can remove co-managers; confirm pop-ups in DM Sans | `006_linked_lists.sql` + redeploy the `send-invite` function (new link-email wording) |
| 2026.11.28-11 | Create a list for someone by picking them from your People (asks them to accept right away); optional email for people not on the app; list page shows "Waiting for … to accept" | none |
| 2026.12.08-1 | Removing a wish asks why: "I got it" (optionally who from, and how many) or "I don't want it anymore". Buyers get a heads-up in Gifts: received early, possible duplicate (never says who gave it), marked received, or no longer wanted. A partial "got it" lowers the quantity | `007_removal_reasons.sql` |

## What's new popup

Add an entry to `WHATS_NEW` at the top of the app section in `docs/app.js` (newest first, with the release's version) whenever a release has something people should know. It shows once per device after they update.

## Ideas for later

- **True "remove"**: today, removing someone hides their list on your side (reversible, and they're never told) instead of cutting your access. Revisit if Wrapped launches more widely: a real remove would delete their share to you, so only they could add you back.

## Changing things later

- **App files** (`docs/…`): edit them on GitHub (pencil icon → Commit). The site republishes in about a minute.
- **Price sections:** change `PRICE_BANDS` in `docs/config.js`. The default `[30, 100, 200]` gives Under $30 · $30–$99 · $100–$199 · $200+.
- **Database changes:** go in a numbered file in `supabase/migrations/`, run once in Supabase's SQL Editor. Don't re-run the whole `schema.sql` on a database that's already set up; it will fail because the tables exist. (`schema.sql` is kept current for brand-new installs.)

## For developers: running the checks

```bash
# Privacy rules (needs a local PostgreSQL and: pip install psycopg2-binary)
python3 tests/test_secrecy.py <postgres-socket-dir> <port> fresh     # new install
python3 tests/test_secrecy.py <postgres-socket-dir> <port> upgrade   # launched schema + migrations
# The app's own database calls, through the official Supabase client (npm i @supabase/supabase-js)
SCHEMA_MODE=upgrade node tests/test_api_calls.mjs <postgres-socket-dir> <port>   # also runs the send-invite function with a pretend Brevo
# Clickable preview with sample data -> build/preview.html
python3 tools/build_preview.py
```
