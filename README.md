# Wrapped — launch guide

Wrapped is a wishlist app for the people you buy for. Everyone keeps their own wishlist and chooses who can see it. People mark what they've bought, and **the list's owner never sees what's been bought until the buyer's reveal date — and never who bought it.**

It runs entirely on free plans. Total cost: **$0**.

| Service | What it does | Account |
|---|---|---|
| **GitHub** | Hosts the website (GitHub Pages) and runs a small keep-alive job | New, free |
| **Supabase** | The database and sign-in | New, free. Sign in with GitHub, no extra password |
| **Gmail** (yours) | Sends the 6-digit sign-in codes | Existing. You'll make one "app password" |

Do the steps in order. Save every password and key mentioned here in **My Drive › DrivePasswordStorage**.

---

## What's in this folder

| Path | What it is |
|---|---|
| `docs/` | The app itself. GitHub Pages serves this folder. |
| `docs/config.js` | **The only file you edit** (step 3): your Supabase address and public key. |
| `supabase/schema.sql` | The database: tables, privacy rules and app functions. Pasted into Supabase once (step 2). |
| `.github/workflows/keepalive.yml` | Pings the database every 3 days so the free plan doesn't pause it. |
| `tests/` | Developer checks: 65 privacy-rule tests and 33 tests of the app's database calls. Not needed to run the app. |
| `tools/build_preview.py` | Rebuilds the clickable preview with sample data. Not needed to run the app. |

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

Supabase's built-in email only delivers to the person who owns the project, so your family wouldn't receive their codes. These steps send the codes from your own Gmail instead.

**4a. Create a Gmail app password**

1. Go to **myaccount.google.com** → **Security**. If **2-Step Verification** is off, turn it on (Google requires it for app passwords).
2. Go to **myaccount.google.com/apppasswords**, name the password `Wrapped`, and click **Create**.
3. Copy the 16-character password and save it in DrivePasswordStorage. Google only shows it once.

**4b. Plug Gmail into Supabase**

1. In Supabase, open **Authentication** → **Emails** → **SMTP Settings**, and turn on **Enable custom SMTP**.
2. Fill in:
   - **Sender email:** your Gmail address
   - **Sender name:** `Wrapped`
   - **Host:** `smtp.gmail.com`
   - **Port:** `465`
   - **Username:** your Gmail address
   - **Password:** the 16-character app password, without spaces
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
4. Enter your email. The code arrives from your Gmail address; check spam the first time.
5. Go through the first-time setup: your name and birthday, a quick how-it-works, and who to share with. Add a few wishes.
6. Check the light/dark setting under **Settings → Appearance**.

## Step 7 — Invite people

1. In **Settings → Who can see my wishlist**, add your mom's and sister's emails. Use the emails they'll actually sign in with.
2. Tap **Copy an invite message** and text it to them.
3. When they sign in, setup suggests sharing their wishlist back with you. They just leave it ticked.
4. Add more people any time, the same way. Sharing goes one way: someone sees another person's list only if that person shared it with them.

**Tell first-timers:** add the app to your home screen first, then sign in from the icon.

---

## Day to day

- **Wishlist:**
  - **+ Add** for a new wish: size, colour or version, link, price or price range, quantity, notes.
  - Tap the **star** on things you really want.
  - Tap a wish to edit or remove it.
  - Gifts past their reveal date appear under **Received**; tap **Clear** once they're in hand.
- **People:**
  - Tap a person, then tap any item to see notes and the link and to mark **I bought this**.
  - When you mark something, pick the reveal date and, optionally, what you actually paid.
  - **+ Record a gift that's not on their list** logs off-list gifts.
- **Gifts:** everything you've bought, grouped by person, with totals. Tap any gift to change the reveal date or price, or to **Uncheck** it.
- **The bow** in the middle of the tab bar opens the how-it-works guide.

## Good to know

- **Privacy is enforced by the database, not just hidden on screen.** Even someone poking around with browser tools can't see purchases on their own list.
- **Small groups limit anonymity.** If only two people shop from a list, each can work out what the other bought. That's simple maths, not a bug.
- **Anyone with the link can create an account**, but they see nothing unless someone shares a list with their email.
- **Free-plan limits** (500 MB of data, 50,000 users a month, Gmail's 500 emails a day) are far beyond what you'll use.
- **Keep-alive:** the workflow pings the database every 3 days. On the 1st of each month it also makes a tiny "Heartbeat" update, because GitHub switches off schedules in repositories that sit untouched for 60 days.

## Troubleshooting

| Problem | Fix |
|---|---|
| App says **"Almost there… isn't connected"** | `docs/config.js` still has placeholders, or the edited file wasn't uploaded. Fix it in GitHub: open the file → pencil icon → edit → **Commit changes**. |
| **"Email address not authorized"**, or codes never arrive | Custom SMTP isn't on, or the Gmail app password is wrong (step 4b). Also check spam. |
| Email arrives with a link but **no code** | The template change was missed. Edit **both** templates (step 4c). |
| **"Token has expired or is invalid"** | Use the newest code (each new request replaces the old one) and enter it within an hour. |
| App can't load anything after a quiet stretch | The Supabase project paused. Open the Supabase dashboard and click **Restore**, then check the GitHub **Actions** tab shows recent green runs. |
| **Actions** tab shows "This scheduled workflow is disabled" | Click **Enable workflow**. |
| Changed something on GitHub but the phone shows the old version | Close and reopen the app. If that doesn't help, pull down to refresh in Safari. |

## Changing things later

- **App files** (`docs/…`): edit them on GitHub (pencil icon → Commit). The site republishes in about a minute.
- **Price sections:** change `PRICE_BANDS` in `docs/config.js`. The default `[30, 100, 200]` gives Under $30 · $30–$99 · $100–$199 · $200+.
- **Database changes:** run new SQL in Supabase's SQL Editor. Don't re-run the whole `schema.sql` on a database that's already set up; it will fail because the tables exist.

## For developers: running the checks

```bash
# Privacy rules (needs a local PostgreSQL and: pip install psycopg2-binary)
python3 tests/test_secrecy.py <postgres-socket-dir> <port>
# The app's own database calls, through the official Supabase client (npm i @supabase/supabase-js)
node tests/test_api_calls.mjs <postgres-socket-dir> <port>
# Clickable preview with sample data -> build/preview.html
python3 tools/build_preview.py
```
