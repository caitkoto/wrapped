import { CONFIG } from './config.js';

// Bump with tools/bump_version.py on every release. Must match docs/version.json.
const APP_VERSION = '2026.11.28-5';

// ---------------------------------------------------------------------------
// Data layer. All secrecy is enforced in the database; this just calls it.
// (window.__WISHLIST_MOCK__ lets the UI be previewed without a backend.)
// ---------------------------------------------------------------------------
const configured = !CONFIG.SUPABASE_URL.includes('YOUR-PROJECT') && !CONFIG.SUPABASE_KEY.startsWith('YOUR-');
let api = window.__WISHLIST_MOCK__;

if (!api && configured) {
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
  const sb = createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });
  const ok = ({ data, error }) => { if (error) throw error; return data; };
  api = {
    async session() { return ok(await sb.auth.getSession()).session; },
    onAuth(cb) { sb.auth.onAuthStateChange((_e, s) => cb(s)); },
    async sendCode(email) { ok(await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true } })); },
    async verifyCode(email, token) { ok(await sb.auth.verifyOtp({ email, token, type: 'email' })); },
    async signOut() { await sb.auth.signOut(); },
    async rpc(fn, args) { return ok(await sb.rpc(fn, args)); },
    async myProfile(uid) { return ok(await sb.from('profiles').select('*').eq('id', uid).single()); },
    async updateProfile(uid, f) { ok(await sb.from('profiles').update(f).eq('id', uid)); },
    async addItem(f) { ok(await sb.from('items').insert(f)); },
    async updateItem(id, f) { ok(await sb.from('items').update(f).eq('id', id)); },
    async addShare(email) { ok(await sb.from('shares').insert({ viewer_email: email })); },
    async removeShare(uid, email) { ok(await sb.from('shares').delete().eq('owner_id', uid).eq('viewer_email', email)); },
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const $app = document.getElementById('app');
const state = { session: null, profile: null, people: [], cache: new Map(), flagToastShown: false };
const APP_ICON = 'icons/icon-192.png';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (v) => {
  if (v == null || v === '') return '';
  const n = Number(v);
  const d = Number.isInteger(n) ? 0 : 2;
  return new Intl.NumberFormat(CONFIG.LOCALE, { style: 'currency', currency: CONFIG.CURRENCY, minimumFractionDigits: d, maximumFractionDigits: d }).format(n);
};
const fmtDate = (d) => new Date(d).toLocaleDateString(CONFIG.LOCALE, { month: 'short', day: 'numeric', year: 'numeric' });
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : null);
const domain = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return 'link'; } };
const errMsg = (e) => (e?.message || String(e)).replace(/^.*?exception:\s*/i, '');
const firstName = (p) => (p?.display_name || p?.email || '').split(' ')[0];
const initial = (p) => esc((p?.display_name || p?.email || '?')[0].toUpperCase());
const isGift = (i) => i.kind === 'gift_card';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const BOW = `<svg viewBox="0 0 30 20" aria-hidden="true"><defs><linearGradient id="bowg" x1="0" x2="1"><stop offset="0" stop-color="#F2B8C6"/><stop offset="1" stop-color="#9B2D42"/></linearGradient></defs>
  <path d="M15 9C10 2 3 2 3 8c0 4 6 4 12 1M15 9c5-7 12-7 12-1 0 4-6 4-12 1M15 9l-4 9M15 9l4 9" fill="none" stroke="url(#bowg)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="15" cy="9" r="2.3" fill="#9B2D42"/></svg>`;

// Theme: 'system' | 'light' | 'dark', remembered on this device.
function getTheme() { try { return localStorage.getItem('wrapped-theme') || 'system'; } catch { return 'system'; } }
function applyTheme(t) {
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  try { localStorage.setItem('wrapped-theme', t); } catch { /* fine */ }
}
applyTheme(getTheme());

const TINTS = ['rose', 'sky', 'sage', 'peach', 'lilac', 'butter'];
const fnv = (str) => { let h = 0x811c9dc5; for (const c of String(str)) { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; } return h; };
const tintFor = (id) => TINTS[(fnv(id) >>> 3) % TINTS.length];
const avatar = (p, id, size = '') => `<span class="av ${size} t-${tintFor(id)}">${initial(p)}</span>`;
const STAR = (on) => `<svg class="star-ic ${on ? 'on' : ''}" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.6l2.6 5.2 5.8.9-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.9z"/></svg>`;
const NOTE_ICON = '<svg class="ic" viewBox="0 0 24 24" aria-label="Has notes"><path d="M4 4h16v12l-4 4H4z"/><path d="M8 9h8M8 13h5"/></svg>';

const BOW_MARK = '<svg viewBox="0 0 30 20" aria-hidden="true"><path d="M15 9C10 2 3 2 3 8c0 4 6 4 12 1M15 9c5-7 12-7 12-1 0 4-6 4-12 1M15 9l-4 9M15 9l4 9" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// The how-it-works guide (onboarding step 2, and the bow button in the nav).
const GUIDE = [
  ['rose', 'mine', 'Wishlist', 'Add things you’d love — size, colour, a link and price. Star the ones you really want.'],
  ['sky', 'tap', 'Their lists', 'Tap something on someone’s list to mark it bought. They never see that it’s been bought, or by whom.'],
  ['lilac', 'cal', 'Reveal dates', 'Pick when a gift is revealed — after Christmas, after their birthday, or any date. Then it shows up on their list as received.'],
  ['butter', 'card', 'Off-list gifts & gift cards', 'Got them something that isn’t on their list? Record it so no one doubles up. Gift cards can come from more than one person.'],
  ['sage', 'family', 'Sharing', 'You choose who sees your wishlist in Settings. Sharing goes one way — they share theirs with you separately.'],
];
const GUIDE_ICONS = {
  tap: '<path d="M20 6L9 17l-5-5"/>',
  cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 11h18"/>',
  card: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/>',
};
const guideHtml = () => `<div class="guide">${GUIDE.map(([tint, ic, title, body]) => `
  <div class="g-step"><span class="g-ic t-${tint}"><svg viewBox="0 0 24 24" aria-hidden="true">${GUIDE_ICONS[ic] || ICONS[ic]}</svg></span>
    <div><b>${title}</b><p>${body}</p></div></div>`).join('')}</div>`;
function openGuide() { openSheet(`How ${CONFIG.APP_NAME} works`, guideHtml(), 'Got it', async () => {}); }

function priceText(i) {
  if (isGift(i)) return 'Any amount';
  if (i.price == null) return '';
  return i.price_max ? `${money(i.price)}–${money(i.price_max)}` : money(i.price);
}

// Price bands. Edit CONFIG.PRICE_BANDS to change the breakpoints.
const BAND_TINTS = ['rose', 'sky', 'lilac', 'peach', 'sage'];
function bandOf(i) {
  if (isGift(i)) return { key: 'z-gift', label: 'Gift cards', order: 99, tint: 'butter' };
  if (i.price == null) return { key: 'y-none', label: 'No price yet', order: 98, tint: 'slate' };
  const b = CONFIG.PRICE_BANDS;
  const p = Number(i.price);
  let k = b.findIndex((x) => p < x);
  if (k === -1) k = b.length;
  const label = k === 0 ? `Under ${money(b[0])}` : k === b.length ? `${money(b[b.length - 1])}+` : `${money(b[k - 1])}–${money(b[k] - 1)}`;
  return { key: `b${k}`, label, order: k, tint: BAND_TINTS[k % BAND_TINTS.length] };
}
function grouped(items, rowFn, rank = () => 0) {
  const groups = new Map();
  for (const i of items) {
    const b = bandOf(i);
    if (!groups.has(b.key)) groups.set(b.key, { ...b, items: [] });
    groups.get(b.key).items.push(i);
  }
  return [...groups.values()].sort((a, b) => a.order - b.order).map((g) => {
    g.items.sort((a, b) => rank(a) - rank(b) || (b.favourite ? 1 : 0) - (a.favourite ? 1 : 0) || (Number(a.price) || 0) - (Number(b.price) || 0) || a.name.localeCompare(b.name));
    return `<section class="panel t-${g.tint}"><header class="ph"><h2>${esc(g.label)}</h2><span class="count">${g.items.length}</span></header>
      <div class="rows">${g.items.map(rowFn).join('')}</div></section>`;
  }).join('');
}

// Second line of a row: size, colour/version, quantity, notes marker.
function versionsText(i) {
  const v = (i.versions || []).map(esc);
  if (!v.length) return '';
  if (i.versions_mode === 'all') return `${v.join(' + ')} (${v.length === 2 ? 'both' : 'all'})`;
  return `${v.slice(0, -1).join(', ')} or ${v[v.length - 1]} (any one)`;
}
const totalQty = (i) => i.total_qty ?? (i.versions ? (i.versions_mode === 'all' ? i.versions.length : 1) : i.quantity);
function detailBits(i) {
  const bits = [];
  if (i.size) bits.push(`Size ${esc(i.size)}`);
  if (i.versions?.length) bits.push(versionsText(i));
  else if (i.variant) bits.push(esc(i.variant));
  if (!isGift(i) && !i.versions && i.quantity > 1) bits.push(`Wants ${i.quantity}`);
  return bits;
}

function normalizeUrl(u) {
  u = (u || '').trim();
  if (!u) return null;
  return /^https?:\/\//i.test(u) ? u : `https://${u}`;
}
function toDateInput(d) {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}
function fromDateInput(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
const numOrNull = (v) => (v === '' || v == null ? null : Number(v));

let toastTimer;
function toast(msg, isErr = false) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = `show ${isErr ? 'err' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), isErr ? 5000 : 2500);
}
async function guard(fn, okMsg) {
  try { await fn(); if (okMsg) toast(okMsg); return true; } catch (e) { toast(errMsg(e), true); return false; }
}

// Bottom sheet with a form. onSubmit(FormData, form) may throw to keep it open.
// opts.danger = { label, ask, run } adds a destructive button above Save.
function openSheet(title, bodyHtml, submitLabel, onSubmit, opts = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.innerHTML = `
    <form class="sheet" novalidate ${opts.kind ? `data-kind="${opts.kind}"` : ''}>
      <div class="grab"></div>
      <div class="sheet-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></div>
      <div class="sheet-body">${bodyHtml}</div>
      <div class="sheet-foot">
        <button type="submit" class="btn primary big">${esc(submitLabel)}</button>
        ${opts.danger ? `<button type="button" class="btn danger" data-danger>${esc(opts.danger.label)}</button>` : ''}
      </div>
    </form>`;
  const close = () => wrap.remove();
  wrap.addEventListener('click', async (e) => {
    if (e.target === wrap || e.target.closest('[data-close]')) return close();
    if (e.target.closest('[data-danger]')) {
      if (opts.danger.ask && !(await askConfirm(opts.danger.ask, opts.danger.label, true))) return;
      if (await guard(opts.danger.run)) close();
    }
  });
  const form = wrap.querySelector('form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    const ok = await guard(() => onSubmit(new FormData(form), form));
    btn.disabled = false;
    if (ok) close();
  });
  document.body.appendChild(wrap);
  return form;
}

// In-app yes/no dialog (resolves true/false).
function askConfirm(message, okLabel = 'OK', danger = false) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'sheet-wrap';
    wrap.innerHTML = `
      <div class="sheet confirm" role="dialog" aria-modal="true">
        <div class="grab"></div>
        <div class="sheet-body"><p>${esc(message)}</p></div>
        <div class="sheet-foot split"><button type="button" class="btn" data-v="0">Cancel</button>
          <button type="button" class="btn ${danger ? 'danger-fill' : 'primary'}" data-v="1">${esc(okLabel)}</button></div>
      </div>`;
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (!b && e.target !== wrap) return;
      wrap.remove();
      resolve(b?.dataset.v === '1');
    });
    document.body.appendChild(wrap);
  });
}

// Read-only text to copy by hand (when the clipboard isn't available).
function showText(title, text) {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.innerHTML = `
    <div class="sheet" role="dialog" aria-modal="true">
      <div class="grab"></div>
      <div class="sheet-head"><h2>${esc(title)}</h2></div>
      <div class="sheet-body"><textarea rows="6" readonly>${esc(text)}</textarea></div>
      <div class="sheet-foot"><button type="button" class="btn primary big" data-close>Done</button></div>
    </div>`;
  wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('[data-close]')) wrap.remove(); });
  document.body.appendChild(wrap);
  wrap.querySelector('textarea').select();
}

// ---------------------------------------------------------------------------
// Reveal-date picker (purchases and off-list gifts)
// ---------------------------------------------------------------------------
function revealOptions(person) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const next = (m, d) => { let x = new Date(today.getFullYear(), m, d); if (x <= today) x = new Date(today.getFullYear() + 1, m, d); return x; };
  const opts = [{ key: 'xmas', label: 'After Christmas', date: next(11, 26) }];
  if (person?.birthday_month && person?.birthday_day) {
    opts.push({ key: 'bday', label: 'After their birthday', date: next(person.birthday_month - 1, person.birthday_day + 1) });
  }
  return opts.sort((a, b) => a.date - b.date);
}
const shortDate = (d) => new Date(d).toLocaleDateString(CONFIG.LOCALE, { month: 'short', day: 'numeric' });

function revealFieldHtml(person, existing, offList = false) {
  const opts = revealOptions(person);
  const ex = existing ? new Date(existing) : null;
  const match = ex && opts.find((o) => toDateInput(o.date) === toDateInput(ex));
  const checked = match ? match.key : ex ? 'custom' : opts[0].key;
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  return `
    <div class="lbl">${offList ? 'When are you giving it?' : 'Keep it a secret until'}</div>
    <div class="picks" role="radiogroup">
      ${opts.map((o) => `
        <label class="pick"><input type="radio" name="reveal" value="${o.key}" data-date="${toDateInput(o.date)}" ${checked === o.key ? 'checked' : ''}>
          <span>${o.label}</span><span class="when">${shortDate(o.date)}</span></label>`).join('')}
      <label class="pick"><input type="radio" name="reveal" value="custom" ${checked === 'custom' ? 'checked' : ''}>
        <span>Pick a date</span>
        <input type="date" name="reveal_custom" min="${toDateInput(new Date())}" value="${ex && checked === 'custom' ? toDateInput(ex) : toDateInput(tomorrow)}"></label>
    </div>
    <p class="hint">${offList ? 'Just for your own gift tracking.' : `${esc(firstName(person))} will see it as received after this date — never who bought it.`}</p>`;
}
function readReveal(fd, form) {
  const choice = fd.get('reveal');
  const s = choice === 'custom' ? fd.get('reveal_custom') : form.querySelector(`input[name=reveal][value="${choice}"]`)?.dataset.date;
  if (!s) throw new Error('Pick a reveal date');
  return fromDateInput(s).toISOString();
}

// ---------------------------------------------------------------------------
// Screens: setup, sign in, onboarding
// ---------------------------------------------------------------------------
function renderNotConfigured() {
  $app.innerHTML = `<div class="center-card"><img class="app-icon" src="${APP_ICON}" alt=""><h1>Almost there</h1>
    <p class="tagline">This app isn't connected to its database yet.</p>
    <p class="muted">Open <code>config.js</code> and paste in your Supabase URL and key (README, step 3).</p></div>`;
}

function renderLogin() {
  $app.innerHTML = `
    <div class="center-card">
      <img class="app-icon" src="${APP_ICON}" alt="">
      <h1>${esc(CONFIG.APP_NAME)}</h1>
      <p class="tagline">Wishlists for the people you love. Surprises stay surprises.</p>
      <form id="email-form">
        <label><span class="lbl">Email</span><input type="email" name="email" autocomplete="email" inputmode="email" required></label>
        <button class="btn primary big block" type="submit">Send me a code</button>
        <p class="hint">No password — we'll email you a sign-in code.</p>
      </form>
      <form id="code-form" hidden>
        <p>We sent a code to <strong id="sent-to"></strong>. It can take a minute — check spam too.</p>
        <label><span class="lbl">Code</span><input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]*" required></label>
        <button class="btn primary big block" type="submit">Sign in</button>
        <button class="btn link block" type="button" id="back">Use a different email</button>
      </form>
    </div>`;
  const ef = $app.querySelector('#email-form');
  const cf = $app.querySelector('#code-form');
  let email = '';
  ef.addEventListener('submit', async (e) => {
    e.preventDefault();
    email = new FormData(ef).get('email').trim().toLowerCase();
    if (!email.includes('@')) return toast('Enter your email', true);
    ef.querySelector('button').disabled = true;
    const ok = await guard(() => api.sendCode(email));
    ef.querySelector('button').disabled = false;
    if (ok) { ef.hidden = true; cf.hidden = false; cf.querySelector('#sent-to').textContent = email; }
  });
  cf.addEventListener('submit', async (e) => {
    e.preventDefault();
    cf.querySelector('button').disabled = true;
    await guard(() => api.verifyCode(email, new FormData(cf).get('code').trim()));
    cf.querySelector('button').disabled = false;
  });
  cf.querySelector('#back').addEventListener('click', () => { cf.hidden = true; ef.hidden = false; });
}

function birthdayFields(p) {
  return `
    <div class="row2">
      <label><span class="lbl">Birthday month</span><select name="bmonth"><option value="">—</option>
        ${MONTHS.map((m, i) => `<option value="${i + 1}" ${p?.birthday_month === i + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
      <label><span class="lbl">Day</span><input name="bday" type="number" min="1" max="31" inputmode="numeric" value="${p?.birthday_day ?? ''}"></label>
    </div>
    <p class="hint" style="margin-top:-6px">Optional. Lets people hide gifts until after your birthday.</p>`;
}
function readBirthday(fd) {
  const m = Number(fd.get('bmonth')) || null;
  const d = Number(fd.get('bday')) || null;
  if ((m && !d) || (!m && d)) throw new Error('Add both the month and day of your birthday, or neither');
  return { birthday_month: m, birthday_day: d };
}

// First-time setup: 1) name + birthday  2) how it works  3) share your list
async function renderOnboarding(step = 1) {
  window.scrollTo(0, 0);
  const dots = `<div class="dots">${[1, 2, 3].map((n) => `<i class="${n <= step ? 'on' : ''}"></i>`).join('')}</div>`;
  if (step === 1) {
    $app.innerHTML = `
      <div class="onb">${dots}
        <img class="app-icon" src="${APP_ICON}" alt="" style="width:56px;height:56px;border-radius:13px;margin-bottom:16px">
        <h1>Welcome to ${esc(CONFIG.APP_NAME)}</h1>
        <p class="lead">Let's set you up. First, who are you?</p>
        <form id="onb" class="grow">
          <label><span class="lbl">Your name</span><input name="name" required maxlength="60" autocomplete="given-name" value="${esc(state.profile.display_name)}"></label>
          ${birthdayFields(state.profile)}
          <div class="foot"><button class="btn primary big block" type="submit">Continue</button></div>
        </form>
      </div>`;
    const f = $app.querySelector('#onb');
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(f);
      const name = fd.get('name').trim();
      if (!name) return toast('Add your name', true);
      if (await guard(async () => {
        const fields = { display_name: name, ...readBirthday(fd) };
        await api.updateProfile(state.session.user.id, fields);
        Object.assign(state.profile, fields);
      })) renderOnboarding(2);
    });
    return;
  }
  if (step === 2) {
    $app.innerHTML = `
      <div class="onb">${dots}
        <h1>How it works</h1>
        <p class="lead">Surprises stay surprises.</p>
        <div class="grow">${guideHtml()}</div>
        <div class="foot"><button class="btn primary big block" data-next>Next</button>
          <p class="hint" style="text-align:center;margin:4px 0 0">You can see this again any time — tap the bow.</p></div>
      </div>`;
    $app.querySelector('[data-next]').addEventListener('click', () => renderOnboarding(3));
    return;
  }
  // Step 3: share. Suggest sharing back with anyone who already shares with you.
  let people = [];
  try { people = await loadPeople(); } catch { /* fine */ }
  const extra = [];
  const render = () => {
    const keepY = window.scrollY;
    $app.innerHTML = `
      <div class="onb">${dots}
        <h1>Share your wishlist</h1>
        <p class="lead">Who should be able to see your wishes?</p>
        <div class="grow">
          ${people.length ? `<div class="lbl">Already sharing with you</div>
            <div class="share-pick">${people.map((p) => `
              <label class="check"><input type="checkbox" name="back" value="${esc(p.email)}" checked>
                ${avatar(p, p.owner_id, 'sm')}<span>${esc(p.display_name || p.email)} <span class="muted small">· share back</span></span></label>`).join('')}</div>` : ''}
          <div class="lbl">Add someone by email</div>
          <form id="add" class="inline-form" style="margin-top:0">
            <input type="email" name="email" placeholder="their@email.com" inputmode="email" aria-label="Email">
            <button class="btn" type="submit">Add</button>
          </form>
          <div class="chips">${extra.map((e, i) => `<span class="chip">${esc(e)}<button type="button" data-rm="${i}" aria-label="Remove ${esc(e)}">✕</button></span>`).join('')}</div>
          <p class="hint">They'll see your wishlist once they sign in with that email. You can change this any time in Settings.</p>
        </div>
        <div class="foot">
          <button class="btn primary big block" data-done>Share and add my first wish</button>
          <button class="btn block" data-skip style="border:0;background:none;color:var(--sub)">Skip for now</button>
        </div>
      </div>`;
    window.scrollTo(0, keepY);
    $app.querySelector('#add').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = new FormData(e.target).get('email').trim().toLowerCase();
      if (!v.includes('@')) return toast('Enter an email', true);
      if (v === state.profile.email) return toast("That's you", true);
      if (!extra.includes(v) && !people.some((p) => p.email === v)) extra.push(v);
      render();
    });
    $app.onclick = async (e) => {
      const rm = e.target.closest('[data-rm]');
      if (rm) { extra.splice(Number(rm.dataset.rm), 1); return render(); }
      if (e.target.closest('[data-skip]')) return finish(false);
      if (e.target.closest('[data-done]')) {
        const back = [...$app.querySelectorAll('input[name=back]:checked')].map((x) => x.value);
        const pending = $app.querySelector('#add input').value.trim().toLowerCase();
        const all = [...new Set([...back, ...extra, ...(pending.includes('@') && pending !== state.profile.email ? [pending] : [])])];
        for (const em of all) { try { await api.addShare(em); } catch { /* already shared */ } }
        if (all.length) toast(`Shared with ${all.length} ${all.length === 1 ? 'person' : 'people'}`);
        finish(true);
      }
    };
  };
  const finish = (addWish) => {
    $app.onclick = null;
    location.hash = '#/mine';
    renderShell();
    if (addWish) setTimeout(() => openItemSheet(), 350);
  };
  render();
}

// ---------------------------------------------------------------------------
// App shell + router
// ---------------------------------------------------------------------------
const ICONS = {
  mine: '<path d="M20 12v9H4v-9M2 7h20v5H2zM12 21V7M12 7H7.5a2.5 2.5 0 1 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 1 0 0-5C13 2 12 7 12 7z"/>',
  family: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
  gifts: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
};
const TABS = [['mine', 'Wishlist'], ['family', 'People'], ['gifts', 'Gifts'], ['settings', 'Settings']];
const TAB_COL = { mine: 0, family: 1, gifts: 3, settings: 4 }; // column 2 is the bow
const svg = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[k]}</svg>`;

function renderShell() {
  const tabLink = ([k, label]) => `<a href="#/${k}" data-tab="${k}">${svg(k)}<span>${label}</span>${k === 'gifts' ? '<i class="dot-badge" hidden></i>' : ''}</a>`;
  $app.innerHTML = `
    <main id="view"></main>
    <nav class="tabbar"><div class="tabs"><i class="ind" aria-hidden="true"></i>
      ${TABS.slice(0, 2).map(tabLink).join('')}
      <button type="button" class="brand" data-guide aria-label="${esc(CONFIG.APP_NAME)}: how it works"><span>${BOW_MARK}</span></button>
      ${TABS.slice(2).map(tabLink).join('')}
    </div></nav>`;
  $app.querySelector('[data-guide]').addEventListener('click', openGuide);
  route();
}

async function route() {
  if (!document.getElementById('view')) return;
  const [, view = 'mine', arg] = (location.hash || '#/mine').split('/');
  document.querySelector('.tabbar .tabs').style.setProperty('--i', TAB_COL[view] ?? 0);
  document.querySelectorAll('.tabbar [data-tab]').forEach((a) => a.classList.toggle('active', a.dataset.tab === view));
  const el = document.getElementById('view');
  try {
    if (view === 'family' && arg) await renderPerson(el, arg);
    else if (view === 'family') await renderFamily(el);
    else if (view === 'gifts') await renderGifts(el);
    else if (view === 'settings') await renderSettings(el);
    else await renderMine(el);
  } catch (e) {
    el.innerHTML = `<div class="empty err">${esc(errMsg(e))}</div>`;
  }
  refreshFlags();
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

async function refreshFlags() {
  try {
    const rows = await api.rpc('my_purchases');
    const n = rows.filter((r) => r.item_removed && !r.removal_seen).length;
    const b = document.querySelector('.tabbar .dot-badge');
    if (b) { b.hidden = !n; b.title = `${n} to look at`; }
    if (n && !state.flagToastShown && !location.hash.startsWith('#/gifts')) {
      state.flagToastShown = true;
      toast(`${n === 1 ? 'An item you bought was' : `${n} items you bought were`} removed from a wishlist — see Gifts`);
    }
  } catch { /* non-critical */ }
}

// ---------------------------------------------------------------------------
// Wishlist (holder view) — never shows unrevealed purchases
// ---------------------------------------------------------------------------
function itemFormHtml(i = {}) {
  const kind = i.kind || 'item';
  return `
    <div class="seg" role="radiogroup">
      <label><input type="radio" name="kind" value="item" ${kind === 'item' ? 'checked' : ''}>Item</label>
      <label><input type="radio" name="kind" value="gift_card" ${kind === 'gift_card' ? 'checked' : ''}>Gift card</label>
    </div>
    <label><span class="lbl only-item">What is it?</span><span class="lbl only-gift">Store</span>
      <input name="name" required maxlength="200" value="${esc(i.name)}" placeholder="e.g. Tangle Teezer Detangler Brush"></label>
    <div class="sv only-item">
      <label><span class="lbl">Size</span><input name="size" maxlength="40" value="${esc(i.size)}" placeholder="e.g. L, EU36"></label>
      <div class="sv-ver">
        <label><span class="lbl">Colour or version</span><input name="version" maxlength="60" value="${esc(i.versions?.[0] ?? i.variant ?? '')}" placeholder="e.g. Mocha Brown"></label>
        <div class="vers">${(i.versions || []).slice(1).map((v, n) => versionInput(v, n + 1)).join('')}</div>
        <button type="button" class="btn text add-ver" data-addver>+ Add another</button>
      </div>
    </div>
    <div class="only-item vers-block">
      <div class="multi-only">
        <div class="seg" role="radiogroup" style="margin:8px 0 4px">
          <label><input type="radio" name="versions_mode" value="all" ${i.versions_mode === 'all' ? 'checked' : ''}>I'd like all of these</label>
          <label><input type="radio" name="versions_mode" value="any" ${i.versions_mode !== 'all' ? 'checked' : ''}>Any one is fine</label>
        </div>
      </div>
    </div>
    <label class="only-item"><span class="lbl">Link</span><input name="url" inputmode="url" value="${esc(i.url)}" placeholder="Paste the product link"></label>
    <div class="row2 only-item">
      <label><span class="lbl">Price</span><input name="price" type="number" step="0.01" min="0" inputmode="decimal" value="${i.price ?? ''}" placeholder="0"></label>
      <label><span class="lbl">Up to (optional)</span><input name="price_max" type="number" step="0.01" min="0" inputmode="decimal" value="${i.price_max ?? ''}" placeholder="For a range"></label>
    </div>
    <label class="only-item single-only"><span class="lbl">How many?</span><input name="quantity" type="number" min="1" max="99" inputmode="numeric" value="${i.quantity ?? 1}"></label>
    <label><span class="lbl">Notes</span><textarea name="notes" maxlength="500" rows="2" placeholder="Promo codes, alternatives, what it's for…">${esc(i.notes)}</textarea></label>
    <label class="check"><input type="checkbox" name="favourite" ${i.favourite ? 'checked' : ''}><span>${STAR(true)} Favourite — I really want this</span></label>`;
}
function versionInput(v, n) {
  return `<div class="ver-row"><input name="version" maxlength="60" value="${esc(v)}" placeholder="${n === 0 ? 'e.g. Mocha Brown' : 'Another colour'}" aria-label="Colour or version ${n + 1}">${n > 0 ? '<button type="button" class="icon-btn" data-rmver aria-label="Remove">✕</button>' : ''}</div>`;
}
function readItemForm(fd) {
  const kind = fd.get('kind') === 'gift_card' ? 'gift_card' : 'item';
  const name = fd.get('name').trim();
  if (!name) throw new Error(kind === 'gift_card' ? 'Which store?' : 'Give it a name');
  const notes = fd.get('notes').trim() || null;
  const favourite = fd.get('favourite') === 'on';
  if (kind === 'gift_card') return { kind, name, notes, favourite, size: null, variant: null, versions: null, versions_mode: 'any', url: null, price: null, price_max: null, quantity: 1 };
  const vers = [...new Set(fd.getAll('version').map((v) => v.trim()).filter(Boolean))];
  if (vers.length > 10) throw new Error('Up to 10 colours or versions');
  const multi = vers.length >= 2;
  const price = numOrNull(fd.get('price'));
  let priceMax = numOrNull(fd.get('price_max'));
  if (priceMax != null && price == null) throw new Error('Add the starting price for the range');
  if (priceMax != null && priceMax <= price) priceMax = null;
  return {
    kind, name, notes, favourite, size: fd.get('size').trim() || null, url: normalizeUrl(fd.get('url')),
    variant: multi ? null : vers[0] || null,
    versions: multi ? vers : null,
    versions_mode: multi && fd.get('versions_mode') === 'all' ? 'all' : 'any',
    price, price_max: priceMax, quantity: multi ? 1 : Math.max(1, Math.min(99, Number(fd.get('quantity')) || 1)),
  };
}
function wireKindToggle(form) {
  const set = () => { form.dataset.kind = form.querySelector('input[name=kind]:checked').value; };
  form.querySelectorAll('input[name=kind]').forEach((r) => r.addEventListener('change', set));
  set();
  // Colour/version list: 2+ filled in shows "all of these / any one" and hides quantity
  const box = form.querySelector('.vers'); // extra colours; the first one sits beside Size
  const all = () => form.querySelectorAll('input[name=version]');
  const sync = () => {
    const filled = [...all()].filter((x) => x.value.trim()).length;
    form.classList.toggle('multi', filled >= 2 || box.children.length >= 1);
  };
  form.addEventListener('input', (e) => { if (e.target.name === 'version') sync(); });
  form.addEventListener('click', (e) => {
    if (e.target.closest('[data-addver]')) {
      if (all().length >= 10) return toast('Up to 10 colours or versions', true);
      box.insertAdjacentHTML('beforeend', versionInput('', all().length));
      box.lastElementChild.querySelector('input').focus();
      sync();
    }
    const rm = e.target.closest('[data-rmver]');
    if (rm) { rm.closest('.ver-row').remove(); sync(); }
  });
  sync();
}

function openItemSheet(item = null, prefill = {}) {
  const form = openSheet(item ? 'Edit wish' : 'New wish', itemFormHtml(item || prefill), item ? 'Save' : 'Add to wishlist', async (fd) => {
    const f = readItemForm(fd);
    if (item) await api.updateItem(item.id, f); else await api.addItem(f);
    toast(item ? 'Saved' : 'Added to your wishlist');
    if ((location.hash || '#/mine').startsWith('#/mine')) route(); else location.hash = '#/mine';
  }, item ? {
    danger: { label: 'Remove from wishlist', ask: `Remove "${item.name}" from your wishlist?`, run: async () => { await api.rpc('remove_item', { p_item: item.id }); toast('Removed'); route(); } },
  } : {});
  wireKindToggle(form);
}

async function renderMine(el) {
  const [items, shares] = await Promise.all([api.rpc('owner_list'), api.rpc('my_shares')]);
  state.cache = new Map(items.map((i) => [i.id, i]));
  const received = items.filter((i) => !isGift(i) && i.received_qty >= totalQty(i));
  const active = items.filter((i) => isGift(i) || i.received_qty < totalQty(i));
  const partial = active.filter((i) => !isGift(i) && i.received_qty > 0);
  // Partly-received wishes show in Received until you clear what arrived (the rest stays on your list)
  const partialNew = partial.filter((i) => i.received_qty > (i.received_seen || 0));
  // What's still wanted on a partly-received wish
  const stillWanted = (i) => {
    if (i.versions?.length && i.versions_mode === 'all') {
      const got = new Set(i.received_versions || []);
      return i.versions.filter((v) => !got.has(v)).map(esc).join(' + ');
    }
    return `${totalQty(i) - i.received_qty} more`;
  };
  const row = (i) => {
    let bits = detailBits(i);
    if (!isGift(i) && i.received_qty) {
      // Show only what's left; what arrived is listed in the Received box above
      bits = bits.filter((b) => b !== versionsText(i) && !b.startsWith('Wants '));
      bits.unshift(`Still wanted: ${stillWanted(i)}`);
    }
    if (isGift(i) && i.notes) bits.push(esc(i.notes));
    else if (i.notes) bits.push(NOTE_ICON);
    return `
      <div class="orow">
        <button type="button" class="star" data-fav="${i.id}" aria-pressed="${!!i.favourite}" aria-label="${i.favourite ? 'Unfavourite' : 'Favourite'} ${esc(i.name)}">${STAR(i.favourite)}</button>
        <button type="button" class="row" data-edit="${i.id}">
          <div class="rmain"><div class="rt">${esc(i.name)}</div>${bits.length ? `<div class="rs">${bits.join(' · ')}</div>` : ''}</div>
          <span class="rp">${esc(priceText(i))}</span>
        </button>
      </div>`;
  };
  el.innerHTML = `
    <header class="page-head"><div><h1>Wishlist</h1>
      <div class="sub">${active.length} wish${active.length === 1 ? '' : 'es'} · ${shares.length ? `shared with ${shares.length} ${shares.length === 1 ? 'person' : 'people'}` : '<a href="#/settings">not shared yet</a>'}</div></div>
      <button class="btn primary pill" data-add>+ Add</button></header>
    ${received.length || partialNew.length ? `
      <section class="panel t-rose">
        <header class="ph"><h2>Received</h2><span class="count">Clear once they're in hand</span></header>
        <div class="rows">${received.map((i) => `
          <div class="row"><div class="rmain"><div class="rt">${esc(i.name)}</div>${i.received_versions?.length ? `<div class="rs">${i.received_versions.map(esc).join(' + ')}</div>` : totalQty(i) > 1 ? `<div class="rs">All ${totalQty(i)}</div>` : ''}</div>
            <button class="btn text" data-clear="${i.id}">Clear</button></div>`).join('')}${partialNew.map((i) => `
          <div class="row"><div class="rmain"><div class="rt">${esc(i.name)}</div>
            <div class="rs" style="white-space:normal">${i.received_versions?.length ? `${i.received_versions.map(esc).join(' + ')} arrived` : `${i.received_qty} of ${totalQty(i)} arrived`} · ${stillWanted(i)} still on your list</div></div>
            <button class="btn text" data-ack="${i.id}">Clear</button></div>`).join('')}</div>
      </section>` : ''}
    ${active.length ? grouped(active, row) : `<div class="empty"><span class="ser">Nothing here yet</span>Tap <strong>+ Add</strong> when you find something you'd love.</div>`}`;

  el.onclick = async (e) => {
    if (e.target.closest('[data-add]')) return openItemSheet();
    const f = e.target.closest('[data-fav]');
    if (f) {
      const item = state.cache.get(f.dataset.fav);
      if (await guard(() => api.updateItem(item.id, { favourite: !item.favourite }))) {
        item.favourite = !item.favourite;
        f.setAttribute('aria-pressed', item.favourite);
        f.innerHTML = STAR(item.favourite);
        toast(item.favourite ? 'Marked as a favourite' : 'Removed from favourites');
      }
      return;
    }
    const ak = e.target.closest('[data-ack]');
    if (ak) { if (await guard(() => api.rpc('ack_received', { p_item: ak.dataset.ack }), 'Cleared')) route(); return; }
    const c = e.target.closest('[data-clear]');
    if (c) { if (await guard(() => api.rpc('clear_received', { p_item: c.dataset.clear }), 'Cleared')) route(); return; }
    const ed = e.target.closest('[data-edit]');
    if (ed) openItemSheet(state.cache.get(ed.dataset.edit));
  };
}

// ---------------------------------------------------------------------------
// People — lists shared with me
// ---------------------------------------------------------------------------
async function loadPeople() { state.people = await api.rpc('shared_with_me'); return state.people; }
const bdayText = (p) => (p.birthday_month && p.birthday_day ? `Birthday ${MONTHS[p.birthday_month - 1].slice(0, 3)} ${p.birthday_day}` : '');

async function renderFamily(el) {
  const people = await loadPeople();
  el.innerHTML = `
    <header class="page-head"><div><h1>People</h1><div class="sub">Lists shared with you</div></div></header>
    ${people.length ? `<section class="panel"><div class="rows">${people.map((p) => `
      <a class="row" href="#/family/${p.owner_id}">
        ${avatar(p, p.owner_id)}
        <div class="rmain"><div class="rt">${esc(p.display_name || p.email)}</div>
          <div class="rs">${[`${p.item_count} wish${p.item_count === 1 ? '' : 'es'}`, bdayText(p)].filter(Boolean).join(' · ')}</div></div>
        <span class="chev" aria-hidden="true">›</span>
      </a>`).join('')}</div></section>`
    : `<div class="empty"><span class="ser">No lists yet</span>Ask people to add <strong>${esc(state.profile.email)}</strong> in their Settings.</div>`}`;
}

async function renderPerson(el, ownerId) {
  if (!state.people.some((p) => p.owner_id === ownerId)) await loadPeople();
  const person = state.people.find((p) => p.owner_id === ownerId);
  if (!person) throw new Error("You don't have access to this list");
  const items = await api.rpc('viewer_list', { p_owner: ownerId });
  state.cache = new Map(items.map((i) => [i.id, i]));
  const name = firstName(person);
  const done = (i) => !isGift(i) && !i.my_qty && (i.purchased_qty >= totalQty(i) || i.off_list);
  const rank = (i) => (done(i) ? 2 : i.my_qty ? 1 : 0);
  const hasFav = items.some((i) => i.favourite && !done(i));
  const when = (d) => (new Date(d) > new Date() ? `secret until ${shortDate(d)}` : `revealed ${shortDate(d)}`);

  const statusText = (i) => {
    if (isGift(i)) {
      const others = i.purchased_qty - (i.my_qty ? 1 : 0);
      if (i.my_qty) return `You're giving ${i.my_amount ? money(i.my_amount) : 'one'} · ${when(i.my_reveal_at)}`;
      return others ? `${others} ${others === 1 ? 'person is' : 'people are'} giving one` : '';
    }
    if (i.off_list && i.my_qty) return `Your off-list gift · ${when(i.my_reveal_at)}`;
    if (i.off_list) return 'Off-list gift · already bought';
    if (i.my_qty && i.my_versions?.length) return `You got ${i.my_versions.join(' + ')} · ${when(i.my_reveal_at)}`;
    if (i.my_qty) return `You bought ${i.quantity > 1 ? i.my_qty : 'this'} · ${when(i.my_reveal_at)}`;
    if (i.purchased_qty >= totalQty(i)) return 'Purchased';
    if (i.purchased_qty) return `${i.purchased_qty} of ${totalQty(i)} bought`;
    return '';
  };
  const circle = (i) => (i.my_qty ? 'mine' : done(i) ? 'done' : isGift(i) ? 'gift' : i.purchased_qty ? 'partial' : '');
  const row = (i) => {
    const st = statusText(i);
    // Once bought (by you or fully), the version list lives in the opened row instead of the summary line.
    const bits = [...(st ? [esc(st)] : []), ...detailBits(i).filter((b) => !(i.versions?.length && (i.my_qty || done(i)) && b === versionsText(i)))];
    if (i.notes) bits.push(NOTE_ICON);
    const link = safeUrl(i.url) ? `<a href="${esc(i.url)}" target="_blank" rel="noopener noreferrer">View on ${esc(domain(i.url))} ↗</a>` : '<span style="margin-right:auto"></span>';
    let acts = '';
    if (i.my_qty) acts = `<button class="btn danger" data-undo="${i.id}">${i.off_list ? 'Delete' : 'Uncheck'}</button><button class="btn" data-buy="${i.id}">Edit gift</button>`;
    else if (!done(i)) acts = `<button class="btn primary" data-buy="${i.id}">${isGift(i) ? 'I’m giving one' : 'I bought this'}</button>`;
    return `
      <div class="item ${done(i) ? 'done' : ''}" data-item="${i.id}">
        <button type="button" class="row" data-toggle="${i.id}" aria-expanded="false">
          <span class="sc ${circle(i)}" aria-hidden="true"></span>
          <div class="rmain"><div class="rt">${i.favourite ? STAR(true) : ''}${esc(i.name)}</div>${bits.length ? `<div class="rs">${bits.join(' · ')}</div>` : ''}</div>
          <span class="rp">${esc(priceText(i))}</span>
        </button>
        <div class="rx">
          ${versionStates(i)}
          ${i.notes ? `<div class="notes">${esc(i.notes)}</div>` : ''}
          <div class="actions">${link}${acts}</div>
        </div>
      </div>`;
  };

  el.innerHTML = `
    <header class="page-head"><div class="who"><a href="#/family" class="back" aria-label="Back">‹</a>
      ${avatar(person, person.owner_id, 'lg')}
      <div><h1>${esc(person.display_name || person.email)}</h1>
        <div class="sub">${[bdayText(person), `Hidden from ${esc(name)}`].filter(Boolean).join(' · ')}${hasFav ? `<br>${STAR(true)} = ${esc(name)} really wants it` : ''}</div></div></div></header>
    ${items.length ? grouped(items, row, rank) : `<div class="empty"><span class="ser">Nothing on ${esc(name)}'s list</span>Check back later.</div>`}
    <button class="btn block dashed" data-offlist>+ Record a gift that's not on ${esc(name)}'s list</button>`;

  el.onclick = async (e) => {
    if (e.target.closest('a')) return;
    const b = e.target.closest('[data-buy]');
    if (b) return openBuy(person, state.cache.get(b.dataset.buy));
    const u = e.target.closest('[data-undo]');
    if (u) {
      const item = state.cache.get(u.dataset.undo);
      const q = item.off_list ? `Delete your off-list gift "${item.name}"?` : `Uncheck "${item.name}"? It will show as available to others again.`;
      if (await askConfirm(q, item.off_list ? 'Delete' : 'Uncheck', true) && await guard(() => api.rpc('unbuy_item', { p_item: item.id }), 'Unchecked')) route();
      return;
    }
    if (e.target.closest('[data-offlist]')) return openOffList(person);
    const t = e.target.closest('[data-toggle]');
    if (t) {
      const it = t.closest('.item');
      const open = !it.classList.contains('open');
      el.querySelectorAll('.item.open').forEach((x) => { x.classList.remove('open'); x.querySelector('[data-toggle]').setAttribute('aria-expanded', 'false'); });
      if (open) { it.classList.add('open'); t.setAttribute('aria-expanded', 'true'); }
    }
  };
}

// For a wish with several versions: which are bought, which are yours, which are still needed.
function versionStates(i) {
  if (!i.versions?.length) return '';
  const mine = new Set(i.my_versions || []);
  const taken = new Set(i.taken_versions || []);
  const anyTaken = i.versions_mode === 'any' && taken.size > 0;
  return `<ul class="ver-states">${i.versions.map((v) => {
    const st = mine.has(v) ? ['mine', 'You got this'] : taken.has(v) ? ['done', 'Bought'] : anyTaken ? ['', 'Not needed'] : ['', i.versions_mode === 'all' ? 'Still needed' : 'Available'];
    return `<li><span class="sc ${st[0]}" aria-hidden="true"></span><span>${esc(v)}</span><span class="muted">${st[1]}</span></li>`;
  }).join('')}</ul>`;
}

function openBuy(person, item) {
  const name = esc(firstName(person));
  const gift = isGift(item);
  const hasVers = !gift && !item.off_list && item.versions?.length;
  const max = gift || hasVers ? 1 : item.quantity - item.purchased_qty + item.my_qty;
  let verField = '';
  if (hasVers) {
    const mine = new Set(item.my_versions || []);
    const takenByOthers = new Set((item.taken_versions || []).filter((v) => !mine.has(v)));
    const all = item.versions_mode === 'all';
    verField = `
      <div class="lbl">${all ? 'Which did you get?' : 'Which one did you get?'}</div>
      <div class="picks ver-picks">${item.versions.map((v, n) => {
        const off = takenByOthers.has(v);
        const checked = mine.has(v) || (!item.my_qty && !all && n === 0 && !off) || (!item.my_qty && all && !off && item.versions.filter((x) => !takenByOthers.has(x)).length === 1);
        return `<label class="pick ${off ? 'off' : ''}"><input type="${all ? 'checkbox' : 'radio'}" name="versions" value="${esc(v)}" ${checked ? 'checked' : ''} ${off ? 'disabled' : ''}>
          <span>${esc(v)}</span><span class="when">${off ? 'Already bought' : ''}</span></label>`;
      }).join('')}</div>
      <p class="hint">${all ? `${name} would like ${item.versions.length === 2 ? 'both' : 'all of these'}. Tick the ones you got.` : `${name} is happy with any one.`}</p>`;
  }
  let fields = '';
  if (gift) {
    fields = `<label><span class="lbl">Amount (optional)</span><input name="amount" type="number" step="0.01" min="0" inputmode="decimal" value="${item.my_amount ?? ''}" placeholder="Just for your records"></label>`;
  } else {
    const others = item.purchased_qty - item.my_qty;
    const listed = item.price != null ? `Listed at ${esc(priceText(item))}${item.quantity > 1 ? ' each' : ''}` : 'No price listed';
    fields = `
      <div class="${max > 1 ? 'row2' : ''}">
        ${max > 1 ? `<label><span class="lbl">How many?</span><input name="qty" type="number" min="1" max="${max}" value="${item.my_qty || 1}" inputmode="numeric"></label>` : ''}
        <label><span class="lbl">What you paid${max > 1 ? ' (total)' : ''}</span><input name="amount" type="number" step="0.01" min="0" inputmode="decimal" value="${item.my_amount ?? ''}" placeholder="${item.price != null ? esc(String(item.price)) : 'Optional'}"></label>
      </div>
      <p class="hint" style="margin-top:-8px">${listed}. Leave blank to use the listed price.${max > 1 && others ? ` ${name} wants ${item.quantity}; ${others} already bought by others.` : max > 1 ? ` ${name} wants ${item.quantity}.` : ''}</p>`;
  }
  const recap = [item.size ? `Size ${esc(item.size)}` : '', hasVers ? '' : esc(item.variant || '')].filter(Boolean).join(' · ');
  const uncheck = item.my_qty ? {
    danger: {
      label: item.off_list ? 'Delete this gift' : gift ? 'Uncheck — I’m not giving this' : 'Uncheck — I didn’t buy this',
      ask: item.off_list ? `Delete your off-list gift "${item.name}"?` : `Uncheck "${item.name}"? It will show as available to others again.`,
      run: async () => { await api.rpc('unbuy_item', { p_item: item.id }); toast('Unchecked'); route(); },
    },
  } : {};
  openSheet(item.my_qty ? 'Edit your gift' : gift ? 'Giving a gift card' : 'Mark as purchased', `
    <p class="item-recap">${esc(item.name)}${recap ? `<br><span class="muted small">${recap}</span>` : ''}</p>
    ${verField}${item.off_list ? '' : fields}${revealFieldHtml(person, item.my_reveal_at, item.off_list)}`,
  'Save', async (fd, form) => {
    const qty = !gift && max > 1 ? Number(fd.get('qty')) : 1;
    if (!(qty >= 1 && qty <= max)) throw new Error(`Enter a number from 1 to ${max}`);
    const versions = hasVers ? fd.getAll('versions') : null;
    if (hasVers && !versions.length) throw new Error('Pick which one you got');
    await api.rpc('buy_item', { p_item: item.id, p_qty: hasVers ? versions.length : qty, p_reveal: readReveal(fd, form), p_amount: numOrNull(fd.get('amount')), p_versions: versions });
    toast(item.my_qty ? 'Gift updated' : gift ? 'Gift card recorded' : 'Marked as purchased');
    route();
  }, uncheck);
}

function openOffList(person) {
  const name = esc(firstName(person));
  openSheet('Off-list gift', `
    <p class="hint" style="margin-top:0">Something you got ${name} that isn't on their list. ${name} never sees these.</p>
    <label><span class="lbl">What did you get?</span><input name="name" required maxlength="200"></label>
    <label><span class="lbl">Link</span><input name="url" inputmode="url" placeholder="Optional"></label>
    <div class="row2">
      <label><span class="lbl">Price</span><input name="price" type="number" step="0.01" min="0" inputmode="decimal"></label>
      <label><span class="lbl">How many?</span><input name="qty" type="number" min="1" max="99" value="1" inputmode="numeric"></label>
    </div>
    <label class="check"><input type="checkbox" name="visible" checked>
      <span>Let others who shop for ${name} see it so no one doubles up (they won't see it's from you)</span></label>
    ${revealFieldHtml(person, null, true)}`,
  'Save gift', async (fd, form) => {
    const n = fd.get('name').trim();
    if (!n) throw new Error('Give it a name');
    await api.rpc('add_off_list_gift', {
      p_owner: person.owner_id, p_name: n, p_url: normalizeUrl(fd.get('url')), p_price: numOrNull(fd.get('price')),
      p_qty: Math.max(1, Number(fd.get('qty')) || 1), p_reveal: readReveal(fd, form), p_visible: fd.get('visible') === 'on',
    });
    toast('Gift recorded');
    route();
  });
}

// ---------------------------------------------------------------------------
// Gifts — everything I've bought, grouped by person
// ---------------------------------------------------------------------------
async function renderGifts(el) {
  const rows = await api.rpc('my_purchases');
  const flags = rows.filter((r) => r.item_removed && !r.removal_seen);
  const byPerson = new Map();
  rows.forEach((r) => { if (!byPerson.has(r.owner_id)) byPerson.set(r.owner_id, { name: r.owner_name, rows: [] }); byPerson.get(r.owner_id).rows.push(r); });
  // What you actually paid if you entered it, otherwise the listed price × quantity.
  const cost = (r) => (r.amount != null ? Number(r.amount) : r.kind === 'gift_card' ? 0 : r.price ? Number(r.price) * r.qty : 0);
  const spend = (list) => list.reduce((s, r) => s + cost(r), 0);
  const now = new Date();
  const secret = rows.filter((r) => !r.item_removed && !r.item_cleared && new Date(r.reveal_at) > now);
  const status = (r) => {
    if (r.item_removed) return 'Removed from their list';
    if (r.item_cleared) return 'Received';
    if (new Date(r.reveal_at) > now) return `Secret until ${shortDate(r.reveal_at)}`;
    return `Revealed ${shortDate(r.reveal_at)}`;
  };
  const circle = (r) => (r.item_removed ? 'partial' : r.item_cleared || new Date(r.reveal_at) <= now ? 'done' : 'mine');

  el.innerHTML = `
    <header class="page-head"><div><h1>Gifts</h1><div class="sub">Everything you've bought, by person</div></div></header>
    ${flags.length ? `<section class="panel t-honey"><header class="ph"><h2>Needs a look</h2></header><div class="rows">${flags.map((r) => `
      <div class="row"><div class="rmain"><div class="rt">${esc(firstName({ display_name: r.owner_name }))} removed “${esc(r.item_name)}”</div>
        <div class="rs" style="white-space:normal">You'd marked ${r.qty > 1 ? `${r.qty} as` : 'it'} purchased. Your record is kept below.</div></div>
        <button class="btn text" data-ack="${r.item_id}">Got it</button></div>`).join('')}</div></section>` : ''}
    ${rows.length ? `
      <section class="panel pad">
        <div class="eyebrow">Tracked so far</div>
        <div class="stat"><span class="big">${money(spend(rows)) || money(0)}</span>
          <span class="muted small">${rows.length} gift${rows.length === 1 ? '' : 's'} · ${byPerson.size} ${byPerson.size === 1 ? 'person' : 'people'}${secret.length ? ` · ${secret.length} still secret` : ''}</span></div>
      </section>
      ${[...byPerson.entries()].map(([oid, g]) => `
        <section class="panel t-${tintFor(oid)}">
          <header class="ph"><div class="who">${avatar({ display_name: g.name }, oid, 'sm')}<h2><a href="#/family/${oid}">${esc(g.name)}</a></h2></div>
            <span class="count">${money(spend(g.rows))}</span></header>
          <div class="rows">${g.rows.map((r) => `
            <button type="button" class="row" data-gift="${r.item_id}"><span class="sc ${circle(r)}" aria-hidden="true"></span>
              <div class="rmain"><div class="rt">${esc(r.item_name)}</div>
                <div class="rs">${[status(r), r.versions?.length ? r.versions.join(' + ') : '', r.qty > 1 && !r.versions?.length ? `× ${r.qty}` : '', r.off_list ? 'Off-list' : '', r.kind === 'gift_card' ? 'Gift card' : ''].filter(Boolean).map(esc).join(' · ')}</div></div>
              <span class="rp">${esc(cost(r) ? money(cost(r)) : '')}</span>
              <span class="chev" aria-hidden="true">›</span></button>`).join('')}</div>
        </section>`).join('')}`
    : `<div class="empty"><span class="ser">No gifts yet</span>When you mark something as purchased, it shows up here.</div>`}`;

  el.onclick = async (e) => {
    if (e.target.closest('a')) return;
    const b = e.target.closest('[data-ack]');
    if (b) { if (await guard(() => api.rpc('ack_removed', { p_item: b.dataset.ack }))) route(); return; }
    const g = e.target.closest('[data-gift]');
    if (g) openGiftEdit(rows.find((r) => r.item_id === g.dataset.gift));
  };
}

// Edit a gift from Gifts: change the reveal date / quantity / amount, or uncheck it.
async function openGiftEdit(r) {
  if (!state.people.some((p) => p.owner_id === r.owner_id)) await loadPeople();
  const person = state.people.find((p) => p.owner_id === r.owner_id);
  let item = null;
  if (person && !r.item_removed && !r.item_cleared) {
    try { item = (await api.rpc('viewer_list', { p_owner: r.owner_id })).find((i) => i.id === r.item_id); } catch { /* list no longer shared */ }
  }
  if (item) return openBuy(person, item);
  // Item is gone from their list (removed, received, or no longer shared): only the record can be cleared.
  const why = r.item_removed ? 'They removed it from their list' : r.item_cleared ? 'They’ve received it' : 'Their list is no longer shared with you';
  openSheet('Your gift', `
    <p class="item-recap">${esc(r.item_name)}<br><span class="muted small">For ${esc(r.owner_name)} · ${why}.</span></p>
    <p class="hint">There's nothing left to change on their side. You can keep it in Gifts or take it out.</p>`,
  'Keep it', async () => {}, {
    danger: { label: 'Remove from Gifts', ask: `Remove "${r.item_name}" from Gifts?`, run: async () => { await api.rpc('unbuy_item', { p_item: r.item_id }); toast('Removed'); route(); } },
  });
}

// ---------------------------------------------------------------------------
// Settings — sharing, profile, appearance
// ---------------------------------------------------------------------------
async function renderSettings(el) {
  const shares = await api.rpc('my_shares');
  const p = state.profile;
  const appUrl = location.href.split('#')[0].split('?')[0];
  const theme = getTheme();
  el.innerHTML = `
    <header class="page-head"><div><h1>Settings</h1></div></header>
    <section class="panel pad">
      <h2>Who can see my wishlist</h2>
      <p class="hint">Only these people can see your wishlist and mark things as bought. Add them by the email they sign in with.</p>
      ${shares.map((s) => `
        <div class="share-row">
          <div class="who">${avatar({ display_name: s.display_name, email: s.viewer_email }, s.viewer_email, 'sm')}
            <div><div>${esc(s.display_name || s.viewer_email)}</div><div class="muted small">${s.display_name ? esc(s.viewer_email) : 'Hasn’t signed in yet'}</div></div></div>
          <button class="btn text danger" data-unshare="${esc(s.viewer_email)}">Remove</button>
        </div>`).join('')}
      <form id="share-form" class="inline-form">
        <input type="email" name="email" placeholder="their@email.com" inputmode="email" required aria-label="Email to share with">
        <button class="btn primary" type="submit">Share</button>
      </form>
      <button class="btn block" data-invite>Copy an invite message</button>
    </section>
    <section class="panel pad">
      <h2>Appearance</h2>
      <div class="seg" role="radiogroup" style="margin:10px 0 0" id="theme-seg">
        ${[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<label><input type="radio" name="theme" value="${v}" ${theme === v ? 'checked' : ''}>${l}</label>`).join('')}
      </div>
    </section>
    <section class="panel pad">
      <div class="profile-head">${avatar(p, state.session.user.id, 'lg')}
        <div><div class="ser">${esc(p.display_name)}</div><div class="muted small">${esc(p.email)}</div></div></div>
      <form id="profile-form">
        <label><span class="lbl">Name</span><input name="name" required maxlength="60" value="${esc(p.display_name)}"></label>
        ${birthdayFields(p)}
        <button class="btn primary big block" type="submit">Save</button>
      </form>
    </section>
    <section class="panel pad">
      <h2>Put it on your home screen</h2>
      <p class="small muted" style="margin:0"><strong>iPhone:</strong> in Safari, tap Share → <em>Add to Home Screen</em>.<br>
      <strong>Android:</strong> in Chrome, tap ⋮ → <em>Add to Home screen</em>.</p>
    </section>
    <button class="btn block" data-signout>Sign out</button>`;

  el.querySelector('#theme-seg').addEventListener('change', (e) => { applyTheme(e.target.value); document.dispatchEvent(new Event('wrapped-theme')); });
  el.querySelector('#share-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = new FormData(e.target).get('email').trim().toLowerCase();
    if (!email.includes('@')) return toast('Enter an email', true);
    if (email === p.email) return toast("That's you", true);
    if (await guard(() => api.addShare(email), 'Shared')) route();
  });
  el.querySelector('#profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    if (await guard(async () => {
      const name = fd.get('name').trim();
      if (!name) throw new Error('Add your name');
      const fields = { display_name: name, ...readBirthday(fd) };
      await api.updateProfile(state.session.user.id, fields);
      Object.assign(state.profile, fields);
    }, 'Saved')) route();
  });
  el.onclick = async (e) => {
    const u = e.target.closest('[data-unshare]');
    if (u && await askConfirm(`Stop sharing your wishlist with ${u.dataset.unshare}?`, 'Stop sharing', true)) {
      if (await guard(() => api.removeShare(state.session.user.id, u.dataset.unshare), 'Removed')) route();
    }
    if (e.target.closest('[data-invite]')) {
      const msg = `I set up ${CONFIG.APP_NAME} for our wishlists: ${appUrl}\nSign in with your email (it sends you a code), then add it to your home screen. Add things you want to your wishlist, and share it with whoever you like in Settings.`;
      try { await navigator.clipboard.writeText(msg); toast('Invite copied — paste it in a text'); } catch { showText('Copy this message', msg); }
    }
    if (e.target.closest('[data-signout]') && await askConfirm('Sign out?', 'Sign out')) await api.signOut();
  };
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
function captureShareTarget() {
  const q = new URLSearchParams(location.search);
  if (!q.has('share_url') && !q.has('share_text') && !q.has('share_title')) return;
  const text = q.get('share_text') || '';
  const url = q.get('share_url') || (text.match(/https?:\/\/\S+/) || [])[0] || '';
  const name = (q.get('share_title') || text.replace(url, '')).trim();
  sessionStorage.setItem('pendingShare', JSON.stringify({ url, name }));
  history.replaceState(null, '', location.pathname + '#/mine');
}

async function onSession(session) {
  const was = state.session?.user?.id;
  state.session = session;
  if (!session) { state.profile = null; state.people = []; return renderLogin(); }
  if (was === session.user.id && (document.getElementById('view') || state.loading)) return; // token refresh / duplicate event
  state.loading = true;
  state.people = [];
  try { state.profile = await api.myProfile(session.user.id); } catch (e) { return toast(errMsg(e), true); } finally { state.loading = false; }
  if (!state.profile.display_name) return renderOnboarding();
  renderShell();
  const pending = sessionStorage.getItem('pendingShare');
  if (pending) { sessionStorage.removeItem('pendingShare'); openItemSheet(null, JSON.parse(pending)); }
}

// ---------------------------------------------------------------------------
// Updates: if a newer version has been published, refresh to it.
// Checked on open, whenever the app comes back to the foreground, and every 30 minutes.
// Never reloads while a sheet is open, so nothing being typed is lost.
// ---------------------------------------------------------------------------
async function checkForUpdate() {
  if (window.__WISHLIST_MOCK__ || state.updating) return;
  let latest;
  try {
    const r = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) return;
    latest = (await r.json()).version;
  } catch { return; }
  if (!latest || latest === APP_VERSION) { try { sessionStorage.removeItem('wrapped-update'); } catch { /* fine */ } return; }
  // Loop guard: if we already reloaded for this version and still got the old one
  // (the host can take a minute to serve new files), wait for the next check.
  try { if (sessionStorage.getItem('wrapped-update') === latest) return; } catch { /* fine */ }
  applyUpdate(latest);
}
async function applyUpdate(latest) {
  if (document.querySelector('.sheet-wrap')) { setTimeout(() => applyUpdate(latest), 3000); return; }
  state.updating = true;
  try { sessionStorage.setItem('wrapped-update', latest); } catch { /* fine */ }
  toast(`Updating ${CONFIG.APP_NAME}…`);
  try { await Promise.all((await caches.keys()).map((k) => caches.delete(k))); } catch { /* fine */ }
  try { await (await navigator.serviceWorker?.getRegistration())?.update(); } catch { /* fine */ }
  await Promise.all(['./', 'index.html', 'app.js', 'styles.css', 'config.js', 'manifest.webmanifest']
    .map((u) => fetch(u, { cache: 'reload' }).catch(() => {})));
  location.reload();
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
setInterval(checkForUpdate, 30 * 60 * 1000);
checkForUpdate();

captureShareTarget();
if (!api) renderNotConfigured();
else {
  api.onAuth((s) => onSession(s));
  onSession(await api.session());
}
