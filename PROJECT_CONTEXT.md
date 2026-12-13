# Wrapped — project context

Read this first. It's written so any AI assistant (or person) can pick up this project cold: what it is, how it's built, how it ships, what's been decided and why, and how Cait likes to work. `README.md` is the step-by-step setup and troubleshooting guide; this file is the "why" and the map.

Last updated: 2026-12-13 (app version 2026.12.13-1).

---

## 1. What it is

**Wrapped** is a personal wishlist web app for Cait's family and friends: https://caitkoto.github.io/wrapped/

- Personal project, not related to Cait's employer (Callia). Keep work and Wrapped separate: no work accounts in the app, no Wrapped files in work drives.
- Users today: Cait, her mom, her sister; designed for ~14 people where not everyone buys for everyone.
- Installed as a home-screen app (PWA) on phones. Free hosting throughout.

**Core promise: surprises stay surprises.**
- Each person keeps their own wishlist and chooses, by email, who can see it (one-directional sharing).
- Viewers mark items bought and pick a **reveal date** per purchase (after Christmas, after their birthday, or any date).
- The holder **never** sees a purchase before its reveal date, and **never** sees who bought it. Other viewers see that something is bought, never by whom.
- This is enforced in the database (row-level security + security-definer functions), not just hidden in the UI.

## 2. Features (as of 2026.12.13-1)

- **Wishlist:** items or gift cards; size; colour/version, or several versions with "I'd like all of these" vs "Any one is fine"; link; price or price range; quantity; notes; favourite star. Grouped into price bands (Under $30 / $30–$99 / $100–$199 / $200+ / Gift cards). **Received** box shows revealed gifts (including partial receipts) with Clear.
- **People:** lists you can see, "Added you" share-back prompt (Share mine / No thanks), **New** tags on wishes added since your last visit (first visit: past 7 days), **+ Add** a person (invite by email or text), **Lists you keep**.
- **Lists for someone else (managed lists):** for a child, or a partner who won't keep their own. Creator + chosen co-managers edit it; managers see what's bought (never by whom); anyone who can see a manager's list can see it.
- **Linked lists ("Who's this list for?"):** a managed list can be linked to the person's own account. They must accept (request on their Wishlist); from the moment they're asked they can't see it as a shopper, even if they decline. Once accepted it becomes their Wishlist (holder rules: no purchases, never who); the keepers stay on as co-managers who edit and see what's bought, and viewers keep seeing it through them. The person approves any new co-manager and can remove anyone (Manage on Wishlist, or Settings › Sharing). Replaced "hand over" in 2026.11.28-10. Since 2026.11.28-11 the create sheet asks "Who's it for?" first: pick someone from your People (request sent on create) or someone not on the app (optional email for later); linking from Manage still works. Family use case: Cait and Jenna keep lists for their husbands Tyler and Jamie, who are on the app only to see their wife's list.
- **Buying:** mark bought with reveal date, quantity, which version(s), price actually paid; uncheck/edit; off-list gifts (recorded so others don't double up; holder never sees them); gift cards can have multiple givers.
- **Removing a wish asks why (2026.12.08-1):** "I got it" or "I don't want it anymore". "Got it" optionally asks who gave it (everyone who can see the list, listed alike, plus "I bought it myself", "Someone else", Skip) and, for quantities, how many; a partial "got it" lowers the quantity and the rest stays on the list. Versioned wishes and gift cards are marked received whole. The holder's screen and confirmation are the same whatever was bought.
- **Gifts tab:** everything you've bought, by person, with totals. "Needs a look" tells buyers what happened after the person changed their list: got it from you (received early, no flag), got it elsewhere (possible duplicate; never says from whom, "bought it myself" counts as elsewhere), marked received without saying who, doesn't want it anymore, removed (older removals with no reason), or got some of a quantity and you're doubling up.
- **Settings:** profile (name, birthday, photo with drag/zoom crop), **Sharing** (everyone you're connected to, both directions: resend invite, share yours, stop sharing, hide their list, Remove = stop sharing + hide), appearance (system/light/dark), home-screen help.
- **Sign-up:** 1) name, photo, birthday → 2) how it works → 3) add to home screen (iPhone/Android steps) → 4) share your list (shows who already added you).
- **Sign-in (2026.12.13-1):** email + password; "New here? Make an account" (no confirmation email); "Forgot your password?" says to ask Cait for a temporary one. Anyone whose account has `user_metadata.password_set` unset/false (everyone who used emailed codes, or got a temporary password) sees **Choose a password** once before the app opens. **Change password** in Settings.
- **Invites are texted, never emailed (2026.12.13-1):** adding a person, a co-manager, or the person a list is for opens the phone's share sheet with a kind-specific message (fallback: sms: link, then copy). The app calls `claim_invite_send` best-effort so Settings still shows "Invited".
- **"New in Wrapped" popup** once per device after a release with notes (`WHATS_NEW` in `docs/app.js`).
- **Auto-refresh:** open apps check `docs/version.json` and reload to new versions (never while a form is open).

## 3. Architecture

| Piece | Tech | Notes |
|---|---|---|
| Front end | Plain HTML/CSS/JS (no build step) in `docs/` | `app.js` is the whole app; supabase-js loaded from jsDelivr ESM. |
| Hosting | GitHub Pages, deployed by the **Deploy** GitHub Action | Repo: `caitkoto/wrapped` (public). |
| Database + auth | Supabase (free plan), project ref `xviivlqvllwwlcturyzd` | Postgres + RLS; email + password sign-in. Confirm email, Secure password change and Require current password are OFF (Authentication › Sign In / Providers › Email). |
| Email | None | Wrapped sends no email. Brevo (sign-in codes + invite emails) was retired in 2026.12.13-1 after the account was deleted. |
| Photos | Supabase Storage, public bucket `avatars` (one folder per profile) | Created by migration 004. |
| Keep-alive | `.github/workflows/keepalive.yml` | Pings the DB every 3 days so the free project doesn't pause; monthly heartbeat commit keeps schedules alive. |

**Data access pattern:** the browser uses the public (publishable) key. Every read of someone else's data goes through `security definer` SQL functions (`viewer_list`, `shared_with_me`, `owner_list`, `my_purchases`, etc.) that enforce the secrecy rules. Direct table access is column-limited and RLS-restricted. The project has Supabase's default privileges revoked, so **every new function needs an explicit `grant execute ... to authenticated`** (and `revoke ... from public, anon`).

**Key tables:** `profiles` (people and managed lists), `shares` (owner → viewer email), `items` (incl. `removal_reason`), `purchases`, `item_receipts` (what the person says they got and from whom; no direct access, only through functions; a purchase from the named giver counts as settled and stops counting toward what's left), `list_managers`, `list_seen` (New tags), `list_prefs` (hidden / no-thanks, per viewer). Release bookkeeping lives in the private schema `wrapped_meta.migrations`.

## 4. How changes ship (the workflow)

1. **Preview first.** Every UI change is built in the clickable preview (Claude artifact: https://claude.ai/artifact/XqJXkQwWmHWyNHx8wG4A5v), built by `tools/build_preview.py` from `docs/` + `tests/mock-backend.js` (an in-browser mirror of the database rules with sample data). Cait reviews and gives feedback there. **Don't change real code, the database, or the repo until Cait says it's right** — iterating in real code wastes work.
2. **"Ship it"** = Cait's go-ahead. Then:
   - Bump the version: `python3 tools/bump_version.py <YYYY.MM.DD-N>` (updates `app.js`, `sw.js`, `version.json`; never goes backwards).
   - Add a `WHATS_NEW` entry if there's something to announce (draft it in the preview with the change).
   - Database changes go in a new numbered file in `supabase/migrations/`, and `supabase/schema.sql` is updated to match (fresh installs).
   - Run the tests (below), commit, push to `main`.
3. **Deploy workflow** (`.github/workflows/deploy.yml`): runs `tools/apply_migrations.sh` (each migration exactly once, recorded in `wrapped_meta.migrations`), then publishes `docs/` to Pages. The site only publishes if the database step succeeds.
4. **Cait's local folder must always match GitHub 1:1** (`~/Documents/Projects/Wrapped/wrapped`, a git clone of `caitkoto/wrapped`). This is a standing requirement, not a nice-to-have:
   - **Before pushing any commit**, check that this thread can reach that folder. If it can't, request access to `~/Documents/Projects/Wrapped` in the thread first (and delete permission for it, which git needs to replace files and clear its lock files). Don't push until you have it, unless Cait says to.
   - **After every push**, run `git pull --ff-only` there and confirm `git rev-parse HEAD` equals `origin/main` and `git status` is clean. Tell Cait if it isn't.
   - Never edit, commit or reset in that folder in ways that make it differ from GitHub. Changes go through the repo and get pulled down.

**Access:** Claude pushes via Cait's Callia GitHub user, which is a collaborator on `caitkoto/wrapped` (Claude GitHub app installed on the `caitkoto` account). Pushing publishes to everyone immediately, so only push on an explicit "ship it". The GitHub secret `SUPABASE_DB_URL` holds the **session pooler** connection string (GitHub runners are IPv4-only; the direct connection is IPv6).

## 5. Testing

Run against a local Postgres 16 (see README "For developers"):
- `tests/test_secrecy.py <host> <port> fresh|upgrade` — privacy rules as real signed-in users (222 checks). `upgrade` loads the originally launched schema (`tests/fixtures/schema_v1_live.sql`) plus every migration, i.e. the live database's path.
- `tests/test_api_calls.mjs` — the app's real data-layer code (extracted from `docs/app.js`) through the official supabase-js client, with requests translated to SQL; includes the texted-invite `claim_invite_send` calls (110 checks). `SCHEMA_MODE=upgrade` for the live path.
- Screens are checked with Playwright screenshots of the preview, light and dark.

## 6. Design system

- Palette: midpoint between Cait's "Lithe" app and "Cait Hub" — berry primary `#8C3553` (dark mode `#B05877`), cherry `#9B2D42` (eyebrows, nav indicator, favourites, New tags), plum `#7C3D64` (bought states), butter `#F0E8B1` (selection). Light bg `#F4ECE0`, dark bg `#261B1E`.
- Type: Instrument Serif italic for titles only; DM Sans for everything else.
- Flat panels with hairline borders and tinted header washes; 14px status circles; tinted letter avatars (or photos); bow icon with cherry→plum gradient. Radii: control 9, row 10, panel 14, sheet 18.
- Light and dark follow the system, overridable in Settings. Check both when changing UI.

## 7. Decisions and why

- **Secrecy in the database**, so it holds even if someone pokes at the API.
- **One-directional sharing by email**; invites can go before the person has an account.
- **Sharing management lives in Settings; People is for lists** (plus + Add and the share-back prompt, because that's where people look). "No thanks" removes the prompt; it stays manageable in Settings.
- **"Remove" hides the other person's list on your side** (reversible, they aren't told) rather than deleting their share to you. Revisit a true delete if Wrapped launches more widely.
- **Managed lists:** creator + chosen co-managers; managers see purchases like any shopper; viewers inherit from managers.
- **Linked lists over hand-off (2026.11.28-10):** the person a list is for gets holder rules automatically, rather than a per-co-manager "can see purchases" switch. A switch could be set wrong and spoil a surprise, and the person could already see the list through the keeper's list anyway. Consent both ways: the person accepts the link and approves new co-managers, so nobody can be signed up as someone's keeper without their OK. Removing a keeper is silent and cuts off people who only saw the list through them. Co-managers can't rename the person, change their photo, or clear gifts early (that would give the gift away). Data: `profiles.claim_email` + `link_state` (pending/declined) on the managed list; `list_managers.pending` / `added_by` for co-managers on a real person's list.
- **Passwords instead of emailed codes (2026.12.13-1).** Email delivery was the most fragile part of Wrapped (Gmail SMTP timed out; Brevo needed key-expiry and IP-blocking workarounds, then the account was deleted by mistake). Options weighed: Resend on Tyler's domain (works, keeps codes, needs code change for invites), passkeys (Supabase support still experimental), Google sign-in (parked risks). Chose email + password + texted invites: zero email providers. Trade-off: no reset email, so Cait sets temporary passwords by SQL (README step 4). Passkeys could be added on top once Supabase marks them stable.
- **Invite function deployed by hand** (it rarely changes) instead of giving GitHub a Supabase access token that could manage the whole account.
- **Removal reasons (2026.12.08-1):** the buyer is told, never the holder, because telling the holder "that's a duplicate" would reveal a purchase. Duplicate notices say "elsewhere", never who gave it (viewers never learn who bought what). Notices are in-app only for now; Cait is open to emailing buyers about suspected duplicates or "doesn't want it anymore" later. A buyer whose gift was settled can't overwrite that record by buying again (use an off-list gift).
- **Version scheme** `YYYY.MM.DD-N`; the auto-refresh and What's new popup key off it.

## 8. Accounts and where secrets live

No secrets are in this repo except the **publishable** Supabase key in `docs/config.js`, which is public by design. Never overwrite `docs/config.js` with placeholders.

| Thing | Where |
|---|---|
| Database password / `SUPABASE_DB_URL` | My Drive › DrivePasswordStorage; GitHub repo secret |

## 9. Known gotchas

- New SQL functions need explicit grants (default privileges are revoked on this project).
- `apply_migrations.sh` needs the **session pooler** URL; a password with symbols must be URL-encoded (use letters and numbers).
- **Forgotten password:** run the temporary-password SQL in README step 4 (it sets `password_set: false`, so the app makes them pick their own). In the SQL Editor an `update` without `returning` prints "No rows returned" even when it worked.
- **Don't turn Confirm email or Secure password change back on**: new accounts would wait for an email that never comes, and long-signed-in people couldn't set a password.
- The service worker caches per version; always bump the version or phones may keep old files.
- `.github/` files are fine to edit on GitHub; some local tools refuse to write into `.github` folders.

## 10. How Cait works

- Direct and structured: bullets, explicit tradeoffs, answer first. No time estimates unless asked.
- Preview first; ship only on "ship it".
- Her local Wrapped folder always matches GitHub 1:1: get access to it before pushing, pull after (see section 4).
- **At the start of every Wrapped thread, request access to `~/Documents/Projects/Wrapped` (and delete permission for it) straight away**, so she only has to press Allow. Code lives in GitHub and that folder only; don't add copies of repo files to the claude.ai Project.
- Don't ask her for things you can find yourself; ask once for everything genuinely missing.
- Personal files live in `~/Documents` (this project: `~/Documents/Projects/Wrapped`), never left in Downloads. Credentials go in My Drive › DrivePasswordStorage.
- Never send email or messages on her behalf.

## 11. Ideas for later

- **Joint lists and more than one list per person (parked 2026-11-28; Cait wants normal usage first).** Use case: Cait and Tyler's house wishlist (snow shovel etc.), currently in the Notes app, that neither wants on their personal list; more "special lists for things that pop up" (House, Baby, Cabin). Big architecture decision because today a list = a person (`profiles` row; items hang off `owner_id`). Open questions:
  - **Gifts or a shared to-do list?** If family buys from it (housewarming, Christmas), both owners get holder rules (neither sees purchases) — the reverse of a linked list, and it can reuse that machinery (several holders, no helpers). If it's mostly for the two of them, they want "we bought it" visible between them, which is a separate concept from secret purchases. Possibly both, per list.
  - **Several lists per person:** where they live in the app (Wishlist tab with list switcher? People?), who sees each one (inherit both owners' viewers, or choose per list), and how People, Gifts and New tags group them.
  - **Likely data shape:** a list entity separate from a person (`lists` with `list_owners`), items keyed by list instead of person, with existing profiles migrated to one default list each. Touches every secrecy function and test.

- Email buyers about a suspected duplicate or a wish that's no longer wanted (today it's an in-app Gifts notice only).
- True "remove" that deletes someone's share to you (see Decisions).
- Update the GitHub Actions in `deploy.yml` to Node 24 versions (current ones run with a deprecation warning).
- Re-check the What's new copy whenever features change.
- **Google sign-in (parked 2026-11-28, Cait may revisit).** Feasible and free (Supabase Google provider, personal Google Cloud project, no DB changes). Open risks: iPhone home-screen app may finish a redirect sign-in in Safari instead of the app (prefer Google's in-page button + `signInWithIdToken`, test on a real iPhone); shares are keyed by email, so a Google account with a different email lands in an empty account (keep passwords as fallback); consent screen shows the supabase.co address unless a paid custom domain is added. Less pressing now that sign-in no longer depends on email.

## 12. File map

| Path | What |
|---|---|
| `PROJECT_CONTEXT.md` | This file. Also kept as `claude/PROJECT_CONTEXT.md` in the claude.ai Project (updated on every push). No other repo files belong in the Project; GitHub is the source of truth. |
| `README.md` | Setup guide (steps 1–8), automatic releases, troubleshooting, update log. |
| `docs/` | The app: `index.html`, `app.js`, `styles.css`, `sw.js`, `manifest.webmanifest`, `version.json`, `config.js`, `icons/`. |
| `supabase/schema.sql` | Full current schema for a fresh install. |
| `supabase/migrations/` | Numbered updates for the live database (applied automatically on deploy). |
| `tests/` | Secrecy tests, API-call tests, Supabase stub, launch-schema fixture, preview mock backend. |
| `tools/` | `build_preview.py`, `bump_version.py`, `apply_migrations.sh`. |
| `.github/workflows/` | `deploy.yml` (release), `keepalive.yml` (keep the free DB awake). |
