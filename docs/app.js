import { CONFIG } from './config.js';

// Bump with tools/bump_version.py on every release. Must match docs/version.json.
const APP_VERSION = '2026.12.13-2';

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
    async signIn(email, password) { ok(await sb.auth.signInWithPassword({ email, password })); },
    // New account: no confirmation email (Confirm email is off in Supabase), so this signs them straight in.
    async signUp(email, password) {
      const d = ok(await sb.auth.signUp({ email, password, options: { data: { password_set: true } } }));
      if (!d.session) throw new Error('Account made, but sign-in is waiting on an email check. Ask Cait to turn off Confirm email in Supabase.');
    },
    // Sets (or changes) your password; password_set stops the "choose a password" screen showing again.
    async setPassword(password) { ok(await sb.auth.updateUser({ password, data: { password_set: true } })); },
    async signOut() { await sb.auth.signOut(); },
    async rpc(fn, args) { return ok(await sb.rpc(fn, args)); },
    async myProfile(uid) { return ok(await sb.from('profiles').select('*').eq('id', uid).single()); },
    async updateProfile(uid, f) { ok(await sb.from('profiles').update(f).eq('id', uid)); },
    async addItem(f) { ok(await sb.from('items').insert(f)); },
    async updateItem(id, f) { ok(await sb.from('items').update(f).eq('id', id)); },
    async addShare(email, name = null) { ok(await sb.from('shares').insert({ viewer_email: email, invite_name: name || null })); },
    // Profile photo: upload the (already shrunk) image to Storage, then point the profile at it. null removes it.
    async setAvatar(profileId, blob) {
      let url = null;
      if (blob) {
        const path = `${profileId}/${Date.now()}.jpg`;
        ok(await sb.storage.from('avatars').upload(path, blob, { contentType: 'image/jpeg', cacheControl: '31536000' }));
        url = sb.storage.from('avatars').getPublicUrl(path).data.publicUrl;
      }
      ok(await sb.rpc('set_avatar', { p_profile: profileId, p_url: url }));
      return url;
    },
    async removeShare(uid, email) { ok(await sb.from('shares').delete().eq('owner_id', uid).eq('viewer_email', email)); },
  };
}

// ---------------------------------------------------------------------------
// Speed: lists are cached. Moving between pages shows the last copy instantly,
// then quietly checks the database and redraws only if something changed.
// Any change you make clears the cache so you always see your own edits.
// ---------------------------------------------------------------------------
const READS = new Set(['owner_list', 'my_shares', 'shared_with_me', 'viewer_list', 'my_purchases']);
const NO_INVALIDATE = new Set(['mark_seen', 'suggested_name', 'managed_list_info']);
const qcache = new Map();
const qkey = (fn, args) => `${fn}:${JSON.stringify(args || {})}`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
if (api) {
  const raw = api.rpc.bind(api);
  const fetchInto = (fn, args) => raw(fn, args).then((d) => { qcache.set(qkey(fn, args), d); return d; });
  const read = async (fn, args) => {
    const k = qkey(fn, args);
    if (!qcache.has(k)) return structuredClone(await fetchInto(fn, args));
    const old = qcache.get(k);
    fetchInto(fn, args).then((d) => { if (!same(old, d)) softRefresh(); }).catch(() => {});
    return structuredClone(old);
  };
  const clear = () => qcache.clear();
  api.rpc = (fn, args) => (READS.has(fn) ? read(fn, args)
    : raw(fn, args).finally(() => { if (!NO_INVALIDATE.has(fn)) clear(); }));
  for (const m of ['addItem', 'updateItem', 'addShare', 'removeShare', 'updateProfile', 'setAvatar']) {
    if (!api[m]) continue;
    const f = api[m].bind(api);
    api[m] = (...a) => f(...a).finally(clear);
  }
  // Warm the cache in the background so the first visit to each page is instant too.
  api.prefetch = async () => {
    const tasks = ['owner_list', 'my_shares', 'my_purchases'].map((fn) => (qcache.has(qkey(fn)) ? null : fetchInto(fn).catch(() => {})));
    const people = await (qcache.has(qkey('shared_with_me')) ? qcache.get(qkey('shared_with_me')) : fetchInto('shared_with_me').catch(() => []));
    await Promise.all(tasks);
    for (const p of people || []) {
      const args = { p_owner: p.owner_id };
      if (!qcache.has(qkey('viewer_list', args))) await fetchInto('viewer_list', args).catch(() => {});
    }
  };
  // After opening someone's list, their "N new" count in People drops to 0 without a refetch.
  api.clearNewCount = (owner) => { const l = qcache.get(qkey('shared_with_me')); const p = l?.find((x) => x.owner_id === owner); if (p) p.new_count = 0; };
}
// Redraw the current page with fresh data — unless you're mid-way through something.
function softRefresh() {
  clearTimeout(softRefresh.t);
  softRefresh.t = setTimeout(() => {
    if (document.querySelector('.sheet-wrap') || document.querySelector('#view .item.open')) return;
    route({ soft: true });
  }, 50);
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
// Shared with me by the person themselves (not a list I only see because someone keeps it for them).
const sharedDirect = (p) => !p.managed && p.direct !== false;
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
const photoUrl = (u) => (safeUrl(u) || (/^blob:/.test(u || '') || (window.__WISHLIST_MOCK__ && /^data:image\/jpeg;base64,/.test(u || '')) ? u : null));
const avatar = (p, id, size = '') => (photoUrl(p?.avatar_url)
  ? `<img class="av ${size} photo" src="${esc(p.avatar_url)}" alt="" loading="lazy" decoding="async">`
  : `<span class="av ${size} t-${tintFor(id)}">${initial(p)}</span>`);

// Photo cropper: drag to position, pinch or slide to zoom, inside a circle. Resolves a 320px JPEG, or null if cancelled.
function openCropper(file) {
  return new Promise((resolve) => {
    if (!file?.type?.startsWith('image/')) { toast('Pick a photo', true); return resolve(null); }
    const src = URL.createObjectURL(file);
    const img = new Image();
    img.onerror = () => { toast("That photo couldn't be opened — try a JPEG or PNG", true); resolve(null); };
    img.onload = () => {
      const wrap = document.createElement('div');
      wrap.className = 'sheet-wrap';
      wrap.innerHTML = `
        <div class="sheet" role="dialog" aria-modal="true">
          <div class="grab"></div>
          <div class="sheet-head"><h2>Move and zoom</h2><button type="button" class="icon-btn" data-c="0" aria-label="Cancel">✕</button></div>
          <div class="sheet-body">
            <div class="crop"><img alt="" draggable="false"><i class="crop-mask" aria-hidden="true"></i></div>
            <label class="crop-zoom"><span aria-hidden="true">−</span><input type="range" min="1" max="4" step="0.01" value="1" aria-label="Zoom"><span aria-hidden="true">+</span></label>
          </div>
          <div class="sheet-foot split"><button type="button" class="btn" data-c="0">Cancel</button><button type="button" class="btn primary" data-c="1">Use photo</button></div>
        </div>`;
      document.body.appendChild(wrap);
      const box = wrap.querySelector('.crop');
      const pic = box.querySelector('img');
      const range = wrap.querySelector('input[type=range]');
      pic.src = src;
      const V = box.clientWidth;
      const base = V / Math.min(img.naturalWidth, img.naturalHeight);
      let z = 1, x = (V - img.naturalWidth * base) / 2, y = (V - img.naturalHeight * base) / 2;
      const clamp = () => {
        const s = base * z;
        x = Math.min(0, Math.max(V - img.naturalWidth * s, x));
        y = Math.min(0, Math.max(V - img.naturalHeight * s, y));
      };
      const draw = () => { clamp(); pic.style.transform = `translate(${x}px, ${y}px) scale(${base * z})`; };
      const zoomTo = (nz, cx = V / 2, cy = V / 2) => {   // keep the point under the fingers/centre still
        nz = Math.min(4, Math.max(1, nz));
        const k = nz / z; x = cx - (cx - x) * k; y = cy - (cy - y) * k; z = nz; range.value = z; draw();
      };
      draw();
      const pts = new Map(); let pinch = null;
      box.addEventListener('pointerdown', (e) => { box.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); });
      box.addEventListener('pointermove', (e) => {
        if (!pts.has(e.pointerId)) return;
        const [px, py] = pts.get(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
        if (pts.size === 2) {
          const [[ax, ay], [bx, by]] = [...pts.values()];
          const d = Math.hypot(ax - bx, ay - by); const r = box.getBoundingClientRect();
          if (pinch) zoomTo(z * (d / pinch), (ax + bx) / 2 - r.left, (ay + by) / 2 - r.top);
          pinch = d;
        } else { x += e.clientX - px; y += e.clientY - py; draw(); }
      });
      const up = (e) => { pts.delete(e.pointerId); pinch = null; };
      box.addEventListener('pointerup', up); box.addEventListener('pointercancel', up);
      box.addEventListener('wheel', (e) => { e.preventDefault(); const r = box.getBoundingClientRect(); zoomTo(z * (e.deltaY < 0 ? 1.08 : 0.93), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
      range.addEventListener('input', () => zoomTo(Number(range.value)));
      wrap.addEventListener('click', (e) => {
        const b = e.target.closest('[data-c]');
        if (!b) return;
        wrap.remove();
        if (b.dataset.c !== '1') { URL.revokeObjectURL(src); return resolve(null); }
        const s = base * z;
        const c = Object.assign(document.createElement('canvas'), { width: 320, height: 320 });
        c.getContext('2d').drawImage(img, -x / s, -y / s, V / s, V / s, 0, 0, 320, 320);
        URL.revokeObjectURL(src);
        c.toBlob((blob) => resolve(blob), 'image/jpeg', 0.85);
      });
    };
    img.src = src;
  });
}
// "Add a photo" / "Change photo · Remove" links, and a photo with those links beside it.
const photoLinks = (p) => `<div class="photo-btns"><label class="link-btn">${p.avatar_url ? 'Change photo' : 'Add a photo'}<input type="file" accept="image/*" data-photo hidden></label>
  ${p.avatar_url ? '<span class="muted" aria-hidden="true">·</span><button type="button" class="link-btn danger" data-rmphoto>Remove</button>' : ''}</div>`;
const photoControls = (p, id) => `<div class="photo-ctl">${avatar(p, id, 'xl')}${photoLinks(p)}</div>`;
// onPick(blob) for a new cropped photo; onRemove() to take it away.
function wirePhotoPick(root, onPick, onRemove) {
  root.addEventListener('change', async (e) => {
    if (!e.target.matches('[data-photo]')) return;
    const file = e.target.files[0];
    e.target.value = '';
    const blob = file && await openCropper(file);
    if (blob) onPick(blob);
  });
  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-rmphoto]') && await askConfirm('Remove this photo?', 'Remove', true)) onRemove();
  });
}
function wirePhoto(root, profileId, onDone) {
  wirePhotoPick(root,
    async (blob) => { let url; if (await guard(async () => { url = await api.setAvatar(profileId, blob); }, 'Photo saved')) onDone(url); },
    async () => { if (await guard(() => api.setAvatar(profileId, null), 'Photo removed')) onDone(null); });
}
const STAR = (on) => `<svg class="star-ic ${on ? 'on' : ''}" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.6l2.6 5.2 5.8.9-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.9z"/></svg>`;
const NOTE_ICON = '<svg class="ic" viewBox="0 0 24 24" aria-label="Has notes"><path d="M4 4h16v12l-4 4H4z"/><path d="M8 9h8M8 13h5"/></svg>';

const BOW_MARK = '<svg viewBox="0 0 30 20" aria-hidden="true"><path d="M15 9C10 2 3 2 3 8c0 4 6 4 12 1M15 9c5-7 12-7 12-1 0 4-6 4-12 1M15 9l-4 9M15 9l4 9" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// The how-it-works guide (onboarding step 2, and the bow button in the nav).
const GUIDE = [
  ['rose', 'mine', 'Wishlist', 'Add things you’d love — size, colour, a link and price. Star the ones you really want.'],
  ['sky', 'tap', 'Their lists', 'Tap something on someone’s list to mark it bought. They never see that it’s been bought, or by whom.'],
  ['lilac', 'cal', 'Reveal dates', 'Pick when a gift is revealed — after Christmas, after their birthday, or any date. Then it shows up on their list as received.'],
  ['butter', 'card', 'Off-list gifts & gift cards', 'Got them something that isn’t on their list? Record it so no one doubles up. Gift cards can come from more than one person.'],
  ['sage', 'family', 'People', 'People shows the wishlists you can see. Choose who sees yours in Settings — you text them an invite, and you can share back in one tap.'],
  ['peach', 'mine', 'Lists for someone else', 'Keep a wishlist for a child, or anyone who won’t use the app. Everyone who can see your list can see theirs, and you can hand it over to them later.'],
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

const HELPER = CONFIG.HELPER_NAME || 'Cait';   // who resets forgotten passwords
const authError = (e, mode) => {
  const m = errMsg(e);
  if (/invalid login credentials/i.test(m)) return `That email and password don't match. First time here? Tap “New here? Make an account”.`;
  if (/already registered|already exists/i.test(m)) return `There's already an account for that email — sign in instead. Never set a password? Ask ${HELPER} for a temporary one.`;
  if (/password should be|at least/i.test(m) && mode !== 'in') return 'Use at least 8 characters';
  return m;
};
const passwordRules = (pw, again) => {
  if (pw.length < 8) throw new Error('Use at least 8 characters');
  if (again !== undefined && pw !== again) throw new Error("The two passwords don't match");
};

function renderLogin(mode = 'in') {
  const isNew = mode === 'new';
  $app.innerHTML = `
    <div class="center-card">
      <img class="app-icon" src="${APP_ICON}" alt="">
      <h1>${esc(CONFIG.APP_NAME)}</h1>
      <p class="tagline">Wishlists for the people you love. Surprises stay surprises.</p>
      <form id="auth-form">
        ${isNew ? '<h2 class="auth-h">Make your account</h2><p class="hint" style="margin-top:0">Use the email the person who invited you added.</p>' : ''}
        <label><span class="lbl">Email</span><input type="email" name="email" autocomplete="email" inputmode="email" required></label>
        <label><span class="lbl">${isNew ? 'Choose a password' : 'Password'}</span><input type="password" name="password" autocomplete="${isNew ? 'new-password' : 'current-password'}" required minlength="${isNew ? 8 : 1}"></label>
        ${isNew ? '<label><span class="lbl">Type it again</span><input type="password" name="again" autocomplete="new-password" required></label><p class="hint" style="margin-top:-6px">At least 8 characters.</p>' : ''}
        <button class="btn primary big block" type="submit">${isNew ? 'Make account' : 'Sign in'}</button>
        ${isNew
          ? '<button class="btn link block" type="button" data-mode="in">Already have an account? Sign in</button>'
          : `<button class="btn link block" type="button" data-mode="new">New here? Make an account</button>
             <button class="btn link block" type="button" data-forgot>Forgot your password?</button>
             <p class="hint" id="forgot" hidden>Ask ${esc(HELPER)} to set a temporary password for you. You'll choose your own right after you sign in.</p>`}
      </form>
    </div>`;
  const f = $app.querySelector('#auth-form');
  f.addEventListener('click', (e) => {
    const m = e.target.closest('[data-mode]');
    if (m) { const em = f.elements.email.value; renderLogin(m.dataset.mode); $app.querySelector('#auth-form').elements.email.value = em; return; }
    if (e.target.closest('[data-forgot]')) f.querySelector('#forgot').hidden = false;
  });
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(f);
    const email = fd.get('email').trim().toLowerCase();
    const pw = fd.get('password');
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      if (!email.includes('@')) throw new Error('Enter your email');
      if (isNew) { passwordRules(pw, fd.get('again')); await api.signUp(email, pw); }
      else { if (!pw) throw new Error('Enter your password'); await api.signIn(email, pw); }
    } catch (err) { toast(authError(err, mode), true); }
    btn.disabled = false;
  });
}

// Everyone who signed in with emailed codes (or with a temporary password) picks their own password once.
const needsPassword = (session) => !session.user.user_metadata?.password_set;
function renderSetPassword() {
  $app.innerHTML = `
    <div class="center-card">
      <img class="app-icon" src="${APP_ICON}" alt="">
      <h1>Choose a password</h1>
      <p class="tagline">${esc(CONFIG.APP_NAME)} doesn't email sign-in codes anymore. Pick a password and you'll use it from now on.</p>
      <form id="pw-form">
        <label><span class="lbl">Your email</span><input type="email" name="username" autocomplete="username" value="${esc(state.session.user.email || '')}" readonly></label>
        <label><span class="lbl">New password</span><input type="password" name="password" autocomplete="new-password" required minlength="8"></label>
        <label><span class="lbl">Type it again</span><input type="password" name="again" autocomplete="new-password" required></label>
        <p class="hint" style="margin-top:-6px">At least 8 characters. Your phone can save it for you.</p>
        <button class="btn primary big block" type="submit">Save password</button>
        <button class="btn link block" type="button" data-out>Sign out</button>
      </form>
    </div>`;
  const f = $app.querySelector('#pw-form');
  f.querySelector('[data-out]').addEventListener('click', () => api.signOut());
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(f);
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    // On success the auth listener reopens the app with the updated account.
    if (await guard(async () => { passwordRules(fd.get('password'), fd.get('again')); await api.setPassword(fd.get('password')); }, 'Password saved')) return;
    btn.disabled = false;
  });
}

function openChangePassword() {
  openSheet('Change password', `
    <input type="email" name="username" autocomplete="username" value="${esc(state.profile.email || '')}" style="display:none">
    <label><span class="lbl">New password</span><input type="password" name="password" autocomplete="new-password" required minlength="8"></label>
    <label><span class="lbl">Type it again</span><input type="password" name="again" autocomplete="new-password" required></label>
    <p class="hint">At least 8 characters.</p>`,
  'Save password', async (fd) => {
    passwordRules(fd.get('password'), fd.get('again'));
    await api.setPassword(fd.get('password'));
    toast('Password changed');
  });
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

// First-time setup: 1) you (name, photo, birthday)  2) how it works  3) home screen  4) share your list
const ONB_STEPS = 4;
let installPrompt = null;   // Android/Chrome: lets us show a real "Install" button
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; });
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const phoneKind = () => (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? 'ios'
  : /Android/i.test(navigator.userAgent) ? 'android' : 'ios');
const SHARE_IC = '<svg class="inline-ic" viewBox="0 0 24 24" aria-label="Share"><path d="M12 3v12M8 7l4-4 4 4M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>';
const PLUS_IC = '<svg class="inline-ic" viewBox="0 0 24 24" aria-label="Add"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8v8M8 12h8"/></svg>';
const DOTS_IC = '<svg class="inline-ic" viewBox="0 0 24 24" aria-label="Menu"><circle cx="12" cy="5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="19" r="1.6"/></svg>';
function homeScreenSteps(kind) {
  const steps = kind === 'android'
    ? [['Open this page in <b>Chrome</b>.', ''], [`Tap the menu ${DOTS_IC} at the top right.`, ''], ['Tap <b>Add to Home screen</b> (or <b>Install app</b>), then <b>Install</b>.', '']]
    : [['Open this page in <b>Safari</b>.', ''], [`Tap Share ${SHARE_IC} at the bottom of the screen.`, ''], [`Scroll down and tap <b>Add to Home Screen</b> ${PLUS_IC}, then <b>Add</b>.`, '']];
  return `<ol class="hs-steps">${steps.map(([t], n) => `<li><span class="hs-n">${n + 1}</span><span>${t}</span></li>`).join('')}</ol>`;
}

async function renderOnboarding(step = 1) {
  window.scrollTo(0, 0);
  const dots = `<div class="dots">${Array.from({ length: ONB_STEPS }, (_, n) => `<i class="${n + 1 <= step ? 'on' : ''}"></i>`).join('')}</div>`;
  if (step === 1) {
    if (!state.profile.display_name && state.suggested == null) {
      try { state.suggested = (await api.rpc('suggested_name')) || ''; } catch { state.suggested = ''; }
    }
    const pending = state.pendingPhoto ? { avatar_url: state.pendingPhotoUrl } : { avatar_url: state.profile.avatar_url };
    const shown = { ...state.profile, display_name: state.profile.display_name || state.suggested || 'You', ...pending };
    $app.innerHTML = `
      <div class="onb">${dots}
        <h1>Welcome to ${esc(CONFIG.APP_NAME)}</h1>
        <p class="lead">Let's set you up. First, who are you?</p>
        <form id="onb" class="grow">
          <div class="onb-photo">${avatar(shown, state.session.user.id, 'xl')}${photoLinks(pending)}</div>
          <label><span class="lbl">Your name</span><input name="name" required maxlength="60" autocomplete="given-name" value="${esc(state.profile.display_name || state.suggested || '')}"></label>
          ${birthdayFields(state.profile)}
          <div class="foot"><button class="btn primary big block" type="submit">Continue</button></div>
        </form>
      </div>`;
    const f = $app.querySelector('#onb');
    const keep = () => { const fd = new FormData(f); state.suggested = fd.get('name'); };
    wirePhotoPick(f, (blob) => {
      keep();
      state.pendingPhoto = blob;
      state.pendingPhotoUrl = URL.createObjectURL(blob);
      renderOnboarding(1);
    }, () => { keep(); state.pendingPhoto = null; state.pendingPhotoUrl = null; state.profile.avatar_url = null; renderOnboarding(1); });
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(f);
      const name = fd.get('name').trim();
      if (!name) return toast('Add your name', true);
      f.querySelector('[type=submit]').disabled = true;
      const ok = await guard(async () => {
        const fields = { display_name: name, ...readBirthday(fd) };
        await api.updateProfile(state.session.user.id, fields);
        Object.assign(state.profile, fields);
        if (state.pendingPhoto) {
          state.profile.avatar_url = await api.setAvatar(state.session.user.id, state.pendingPhoto);
          state.pendingPhoto = null;
        }
      });
      f.querySelector('[type=submit]').disabled = false;
      if (ok) renderOnboarding(2);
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
  if (step === 3) {
    let kind = phoneKind();
    const draw = () => {
      const done = isStandalone();
      $app.innerHTML = `
        <div class="onb">${dots}
          <h1>Put it on your home screen</h1>
          <p class="lead">${done ? 'You’re all set — you opened Wrapped from your home screen.' : 'So Wrapped opens like an app, one tap away.'}</p>
          <div class="grow">
            ${done ? '' : `
              <div class="seg" role="radiogroup" id="hs-kind">
                <label><input type="radio" name="hs" value="ios" ${kind === 'ios' ? 'checked' : ''}>iPhone</label>
                <label><input type="radio" name="hs" value="android" ${kind === 'android' ? 'checked' : ''}>Android</label>
              </div>
              ${kind === 'android' && installPrompt ? '<button class="btn primary big block" data-install style="margin-bottom:14px">Install Wrapped</button>' : ''}
              ${homeScreenSteps(kind)}
              <p class="hint">After that, open ${esc(CONFIG.APP_NAME)} from the new icon. You may need to sign in once more there.</p>`}
          </div>
          <div class="foot"><button class="btn primary big block" data-next>${done ? 'Next' : 'Done — next'}</button>
            ${done ? '' : '<button class="btn block" data-next style="border:0;background:none;color:var(--sub)">I’ll do it later</button>'}</div>
        </div>`;
      $app.querySelector('#hs-kind')?.addEventListener('change', (e) => { kind = e.target.value; draw(); });
      $app.querySelectorAll('[data-next]').forEach((b) => b.addEventListener('click', () => renderOnboarding(4)));
      $app.querySelector('[data-install]')?.addEventListener('click', async () => {
        installPrompt.prompt();
        const r = await installPrompt.userChoice.catch(() => null);
        installPrompt = null;
        if (r?.outcome === 'accepted') toast('Installed — find Wrapped on your home screen');
        draw();
      });
    };
    draw();
    return;
  }
  // Step 4: share. Suggest sharing back with anyone who already shares with you.
  let people = [];
  try { people = (await loadPeople()).filter((p) => sharedDirect(p) && !p.hidden); } catch { /* fine */ }
  const extra = [];
  const render = () => {
    const keepY = window.scrollY;
    $app.innerHTML = `
      <div class="onb">${dots}
        <h1>Share your wishlist</h1>
        <p class="lead">Who should be able to see your wishes?</p>
        <div class="grow">
          <div class="lbl">Added you</div>
          ${people.length ? `<p class="hint" style="margin-top:0">These people already share their wishlist with you. Tick who should see yours.</p>
            <div class="share-pick">${people.map((p) => `
              <label class="check"><input type="checkbox" name="back" value="${esc(p.email)}" checked>
                ${avatar(p, p.owner_id, 'sm')}<span>${esc(p.display_name || p.email)} <span class="muted small">· shared their list with you</span></span></label>`).join('')}</div>`
            : `<div class="onb-empty">No one has added <strong>${esc(state.profile.email)}</strong> yet. When someone does, they'll show up in People, where you can share yours back in one tap.</div>`}
          <div class="lbl">Add someone by email</div>
          <form id="add" class="inline-form" style="margin-top:0">
            <input type="email" name="email" placeholder="their@email.com" inputmode="email" aria-label="Email">
            <button class="btn" type="submit">Add</button>
          </form>
          <div class="chips">${extra.map((e, i) => `<span class="chip">${esc(e)}<button type="button" data-rm="${i}" aria-label="Remove ${esc(e)}">✕</button></span>`).join('')}</div>
          <p class="hint">Next you can text them an invite. You can add more people any time from Settings.</p>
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
        const fresh = [];
        for (const em of all) {
          try { await api.addShare(em); } catch { continue; /* already shared */ }
          if (!back.includes(em)) fresh.push(em); // people already sharing with you are on the app
        }
        if (all.length) toast(`Shared with ${all.length} ${all.length === 1 ? 'person' : 'people'}`);
        if (fresh.length) await textInvite(fresh.length === 1 ? fresh[0] : '');
        finish(true);
      }
    };
  };
  const finish = (addWish) => {
    $app.onclick = null;
    markSeen();
    location.hash = '#/mine';
    renderShell();
    if (addWish) setTimeout(() => openItemSheet(), 350);
  };
  render();
}

// ---------------------------------------------------------------------------
// What's new: shown once per device after an update with notes. Add an entry here
// (newest first) whenever a release has something people should know about.
// ---------------------------------------------------------------------------
const WHATS_NEW = [
  { version: '2026.12.13-1', title: 'New in Wrapped', items: [
    ['sky', 'spark', 'Sign in with a password', 'No more waiting for a code in your email. Sign in with your email and a password, and your phone can remember it. Change it any time in Settings.'],
    ['sage', 'family', 'Invites by text', 'When you add someone, Wrapped opens a text with the invite ready to send.'],
  ] },
  { version: '2026.12.08-1', title: 'New in Wrapped', items: [
    ['rose', 'mine', 'Got it, or changed your mind?', 'When you remove a wish, say whether you got it or just don’t want it anymore. If you got it, you can say who it was from. Whoever bought it gets a heads-up if theirs might be a duplicate. You still never see what’s been bought.'],
  ] },
  { version: '2026.11.28-11', title: 'New in Wrapped', items: [
    ['peach', 'mine', 'Lists for someone on Wrapped', 'Making a list for someone who’s already in your People? Pick them when you create it and they’re asked to accept it right away. No email to type.'],
  ] },
  { version: '2026.11.28-10', title: 'New in Wrapped', items: [
    ['peach', 'mine', 'Link a list to its person', 'If someone you keep a list for is on Wrapped, link it to their account. They can add and edit wishes. You keep helping and still see what’s bought, and they never do.'],
    ['sage', 'family', 'You decide who keeps your list', 'If someone keeps a list for you, you’ll be asked to accept it first. Anyone new who wants to help keep it needs your OK, and you can remove anyone from Manage on your Wishlist.'],
  ] },
  { version: '2026.11.28-9', title: 'New in Wrapped', items: [
    ['sage', 'family', 'Easier sharing', 'Tap + Add in People to share your wishlist. They get an invite by email or text, and when someone adds you, you can share yours back in one tap.'],
    ['peach', 'mine', 'Lists for someone else', 'Keep a wishlist for a child, or anyone not on the app. Everyone who sees your list sees theirs too. Start one at the bottom of People.'],
    ['rose', 'spark', 'New tags', 'Wishes added since you last looked at someone’s list are marked New, and People shows how many.'],
    ['sky', 'photo', 'Profile photos', 'Add a photo in Settings so people see your face instead of a letter.'],
  ] },
];
const SEEN_KEY = 'wrapped-seen-version';
const getSeen = () => { try { return localStorage.getItem(SEEN_KEY); } catch { return APP_VERSION; } };
const markSeen = () => { try { localStorage.setItem(SEEN_KEY, APP_VERSION); } catch { /* fine */ } };
const NEW_ICONS = {
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6"/>',
  photo: '<rect x="3" y="5" width="18" height="15" rx="3"/><circle cx="12" cy="12.5" r="3.5"/><path d="M8 5l1.5-2h5L16 5"/>',
};
function maybeShowWhatsNew() {
  const seen = getSeen();
  if (seen === APP_VERSION) return;
  // Everything newer than what this device last saw (first time with this feature: just the latest).
  const notes = WHATS_NEW.filter((n) => (seen ? n.version > seen : n === WHATS_NEW[0]) && n.version <= APP_VERSION);
  markSeen();
  if (!notes.length) return;
  const items = notes.flatMap((n) => n.items).slice(0, 6);
  state.whatsNew = true;   // hold other pop-up messages until this is closed
  setTimeout(() => openSheet(notes[0].title, `
    <div class="guide">${items.map(([tint, ic, title, body]) => `
      <div class="g-step"><span class="g-ic t-${tint}"><svg viewBox="0 0 24 24" aria-hidden="true">${NEW_ICONS[ic] || GUIDE_ICONS[ic] || ICONS[ic]}</svg></span>
        <div><b>${title}</b><p>${body}</p></div></div>`).join('')}</div>`, 'Got it', async () => {}, { kind: 'whats-new' }), 400);
  const wait = setInterval(() => {   // once it's closed, let other messages through again
    if (!document.querySelector('form[data-kind="whats-new"]') && Date.now() - started > 600) { clearInterval(wait); state.whatsNew = false; refreshFlags(); }
  }, 400);
  const started = Date.now();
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
  const tabLink = ([k, label]) => `<a href="#/${k}" data-tab="${k}">${svg(k)}<span>${label}</span>${k === 'gifts' || k === 'family' || k === 'mine' ? '<i class="dot-badge" hidden></i>' : ''}</a>`;
  $app.innerHTML = `
    <main id="view"></main>
    <nav class="tabbar"><div class="tabs"><i class="ind" aria-hidden="true"></i>
      ${TABS.slice(0, 2).map(tabLink).join('')}
      <button type="button" class="brand" data-guide aria-label="${esc(CONFIG.APP_NAME)}: how it works"><span>${BOW_MARK}</span></button>
      ${TABS.slice(2).map(tabLink).join('')}
    </div></nav>`;
  $app.querySelector('[data-guide]').addEventListener('click', openGuide);
  route();
  setTimeout(() => api.prefetch?.(), 700);
  maybeShowWhatsNew();
}

let routeSeq = 0;
const SKELETON = (title) => `<header class="page-head"><div><h1>${esc(title)}</h1><div class="sub">&nbsp;</div></div></header>
  <div class="skel"></div><div class="skel short"></div><div class="skel"></div>`;
async function route(opts = {}) {
  const view0 = document.getElementById('view');
  if (!view0) return;
  const seq = ++routeSeq;
  const [, view = 'mine', arg] = (location.hash || '#/mine').split('/');
  document.querySelector('.tabbar .tabs').style.setProperty('--i', TAB_COL[view] ?? 0);
  document.querySelectorAll('.tabbar [data-tab]').forEach((a) => a.classList.toggle('active', a.dataset.tab === view));
  // Draw into a fresh container; swap it in when ready (a slow page never overwrites a newer one).
  const el = document.createElement('div');
  const slow = opts.soft ? null : setTimeout(() => {
    if (seq !== routeSeq) return;
    const title = { family: arg ? '' : 'People', gifts: 'Gifts', settings: 'Settings' }[view] ?? 'Wishlist';
    view0.replaceChildren(Object.assign(document.createElement('div'), { innerHTML: SKELETON(title) }));
    window.scrollTo(0, 0);
  }, 90);
  try {
    if (view === 'family' && arg) await renderPerson(el, arg);
    else if (view === 'family') await renderFamily(el);
    else if (view === 'gifts') await renderGifts(el);
    else if (view === 'settings') await renderSettings(el);
    else await renderMine(el);
  } catch (e) {
    el.innerHTML = `<div class="empty err">${esc(errMsg(e))}</div>`;
  }
  clearTimeout(slow);
  if (seq !== routeSeq) return;
  const y = window.scrollY;
  view0.replaceChildren(el);
  window.scrollTo(0, opts.soft ? y : 0);
  if (!opts.soft) refreshFlags();
}
window.addEventListener('hashchange', () => route());

async function refreshFlags() {
  try {
    const [rows, people, reqs] = await Promise.all([api.rpc('my_purchases'), api.rpc('shared_with_me'), api.rpc('my_requests').catch(() => [])]);
    const mb = document.querySelector('.tabbar [data-tab=mine] .dot-badge');
    if (mb) { mb.hidden = !reqs.length; mb.title = `${reqs.length} waiting on you`; }
    const n = rows.filter(needsLook).length;
    const b = document.querySelector('.tabbar [data-tab=gifts] .dot-badge');
    if (b) { b.hidden = !n; b.title = `${n} to look at`; }
    // Someone shares with you but can't see yours (and you haven't said no thanks): a dot on People.
    const back = people.filter((p) => sharedDirect(p) && !p.hidden && !p.shared_back && !p.share_back_dismissed).length;
    const sb = document.querySelector('.tabbar [data-tab=family] .dot-badge');
    if (sb) { sb.hidden = !back; sb.title = `${back} ${back === 1 ? 'person shares' : 'people share'} with you but can't see your list`; }
    if (n && !state.flagToastShown && !location.hash.startsWith('#/gifts') && !state.whatsNew && !document.querySelector('.sheet-wrap')) {
      state.flagToastShown = true;
      toast(`${n === 1 ? 'A gift you bought needs' : `${n} gifts you bought need`} a look — see Gifts`);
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
    <label class="check"><input type="checkbox" name="favourite" ${i.favourite ? 'checked' : ''}><span>${STAR(true)} Favourite — really wanted</span></label>`;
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

// forPerson: a list I keep for someone else (the item goes on their list, not mine).
function openItemSheet(item = null, prefill = {}, forPerson = null) {
  const whose = forPerson ? `${firstName(forPerson)}'s list` : 'your wishlist';
  const form = openSheet(item ? 'Edit wish' : 'New wish', itemFormHtml(item || prefill), item ? 'Save' : `Add to ${forPerson ? whose : 'wishlist'}`, async (fd) => {
    const f = readItemForm(fd);
    if (item) await api.updateItem(item.id, f); else await api.addItem(forPerson ? { ...f, owner_id: forPerson.owner_id } : f);
    toast(item ? 'Saved' : `Added to ${whose}`);
    const home = forPerson ? `#/family/${forPerson.owner_id}` : '#/mine';
    if ((location.hash || '#/mine') === home) route(); else location.hash = home;
  }, item ? {
    danger: { label: `Remove from ${forPerson ? whose : 'wishlist'}`, run: () => openRemoveSheet(item, forPerson) },
  } : {});
  wireKindToggle(form);
}

// Removing a wish asks why. "Got it" can say who gave it, which tells whoever bought it whether theirs
// was the one (received early) or a likely duplicate. Nothing about purchases ever shows on this side:
// the sheet and the confirmation look the same whatever was bought.
async function openRemoveSheet(item, forPerson = null) {
  const listId = forPerson ? forPerson.owner_id : state.session.user.id;
  const them = forPerson ? esc(firstName(forPerson)) : null;
  const givers = await api.rpc('list_givers', { p_list: listId }).catch(() => []);
  const all = totalQty(item);
  const multi = !isGift(item) && !item.versions?.length && all > 1;
  const pick = (name, value, label, checked = false) =>
    `<label class="pick"><input type="radio" name="${name}" value="${value}" ${checked ? 'checked' : ''}><span>${label}</span></label>`;
  const me = state.session.user.id;
  const form = openSheet(`Remove ${forPerson ? `from ${them}'s list` : 'from your wishlist'}`, `
    <p class="item-recap">${esc(item.name)}</p>
    <div class="lbl">Why are you removing it?</div>
    <div class="picks" role="radiogroup">
      ${pick('why', 'received', forPerson ? `${them} got it` : 'I got it')}
      ${pick('why', 'unwanted', forPerson ? `${them} doesn't want it anymore` : "I don't want it anymore")}
    </div>
    <div data-show="received" hidden>
      ${multi ? `<label><span class="lbl">How many did ${forPerson ? 'they' : 'you'} get?</span>
        <input name="qty" type="number" min="1" max="${all}" value="${all}" inputmode="numeric"></label>` : ''}
      <div class="lbl">Who gave it to ${forPerson ? them : 'you'}? <span class="muted">Optional</span></div>
      <div class="picks" role="radiogroup">
        ${givers.map((g) => pick('from', g.id, g.id === me ? 'You' : esc(firstName({ display_name: g.name })))).join('')}
        ${pick('from', 'self', forPerson ? `${them} bought it` : 'I bought it myself')}
        ${pick('from', 'other', 'Someone else')}
        ${pick('from', '', 'Skip', true)}
      </div>
      <p class="hint">If someone else had bought it too, they'll get a heads-up that theirs may be a duplicate. ${forPerson ? 'Nobody is told who gave it.' : "You won't see anything about what's been bought."}</p>
    </div>
    <p class="hint" data-show="unwanted" hidden>It comes off ${forPerson ? `${them}'s list` : 'your list'}. If anyone had bought it, they'll get a heads-up so they can return or exchange it.</p>`,
  'Remove', async (fd) => {
    const why = fd.get('why');
    if (!why) throw new Error('Pick why you’re removing it');
    const qty = multi && why === 'received' ? Math.min(Math.max(Number(fd.get('qty')) || all, 1), all) : null;
    const res = await api.rpc('remove_item', { p_item: item.id, p_reason: why, p_from: why === 'received' ? fd.get('from') || null : null, p_qty: qty });
    toast(why === 'unwanted' ? 'Removed' : res === 'partial' ? `Marked ${qty} as received · ${all - qty} still on the list` : 'Marked as received');
    route();
  });
  const sync = () => {
    const why = form.querySelector('input[name=why]:checked')?.value;
    form.querySelectorAll('[data-show]').forEach((el) => { el.hidden = el.dataset.show !== why; });
    const q = Number(form.querySelector('input[name=qty]')?.value);
    form.querySelector('[type=submit]').textContent = why === 'received' ? (multi && q && q < all ? `Mark ${q} as received` : 'Mark as received') : 'Remove';
  };
  form.addEventListener('change', sync);
  form.addEventListener('input', sync);
}

// The people who help keep your own list: you decide who stays.
function openMyKeepers(keepers) {
  const form = openSheet('Who keeps your list', `
    <p class="hint" style="margin-top:0">They can add and edit your wishes and see what's been bought (never by whom). Anyone who can see their lists can see yours.</p>
    <div class="mgr-list">${keepers.map((k) => `
      <div class="share-row"><div class="who">${avatar({ display_name: k.name, email: k.email, avatar_url: k.avatar_url }, k.email, 'sm')}
        <div><div>${esc(k.name || k.email)}</div><div class="muted small">Helps keep it</div></div></div>
        <button type="button" class="btn text danger" data-rmkeeper="${esc(k.email)}">Remove</button></div>`).join('')}</div>
    <p class="hint">Removing someone isn't announced. People who only see your list through them won't see it anymore. Share your list with them in Settings if you want them to keep it.</p>`,
  'Done', async () => {});
  form.addEventListener('click', async (e) => {
    const rm = e.target.closest('[data-rmkeeper]');
    if (!rm) return;
    const k = keepers.find((x) => x.email === rm.dataset.rmkeeper);
    const n = firstName({ display_name: k.name, email: k.email });
    if (await askConfirm(`Remove ${n}? ${n} won't be able to edit your list or see what's been bought from it.`, 'Remove', true)
      && await guard(() => api.rpc('remove_manager', { p_list: state.session.user.id, p_email: k.email }), `${n} no longer helps keep your list`)) {
      form.closest('.sheet-wrap').remove(); route();
    }
  });
}

async function renderMine(el) {
  const [items, shares, keepers, requests] = await Promise.all([api.rpc('owner_list'), api.rpc('my_shares'),
    api.rpc('my_keepers').catch(() => []), api.rpc('my_requests').catch(() => [])]);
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
      <div class="sub">${active.length} wish${active.length === 1 ? '' : 'es'} · ${shares.length ? `<a href="#/settings">shared with ${shares.length} ${shares.length === 1 ? 'person' : 'people'}</a>` : keepers.length ? `kept with ${esc(firstName({ display_name: keepers[0].name, email: keepers[0].email }))}${keepers.length > 1 ? ` +${keepers.length - 1}` : ''}` : '<a href="#/settings">not shared yet</a>'}</div></div>
      <button class="btn primary pill" data-add>+ Add</button></header>
    ${keepers.length ? (() => {
      const names = keepers.map((k) => esc(firstName({ display_name: k.name, email: k.email })));
      const who = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
      return `<div class="nudge keep-note"><span><strong>${who}</strong> ${names.length > 1 ? 'help' : 'helps'} keep this list, so you might see wishes you didn't add. Anyone who can see ${names.length > 1 ? 'their lists' : `${names[0]}'s list`} can see yours. You still won't see what's been bought until it's revealed.</span>
        <button class="btn" data-keepers>Manage</button></div>`;
    })() : ''}
    ${requests.length ? `
      <section class="panel t-butter"><header class="ph"><h2>Waiting on you</h2><span class="count">${requests.length}</span></header>
        <div class="rows">${requests.map((r) => r.kind === 'link' ? `
          <div class="row req"><div class="rmain"><div class="rt">${esc(firstName({ display_name: r.from_name }))} keeps a list for you</div>
            <div class="rs wrap">${r.item_count} wish${r.item_count === 1 ? '' : 'es'}. Accept to make it your Wishlist: ${esc(firstName({ display_name: r.from_name }))} keeps helping and still sees what's bought. You won't.</div></div>
            <div class="req-acts"><button class="btn text muted-btn" data-req="link" data-list="${r.list_id}" data-ok="0">No thanks</button>
            <button class="btn primary" data-req="link" data-list="${r.list_id}" data-ok="1">Accept</button></div></div>` : `
          <div class="row req"><div class="rmain"><div class="rt">Let ${esc(firstName({ display_name: r.name }))} help keep your list?</div>
            <div class="rs wrap">${esc(firstName({ display_name: r.from_name }))} asked. ${esc(firstName({ display_name: r.name }))} could add and edit your wishes and see what's been bought (never by whom), and anyone who can see ${esc(firstName({ display_name: r.name }))}'s list could see yours.</div></div>
            <div class="req-acts"><button class="btn text muted-btn" data-req="helper" data-email="${esc(r.email)}" data-ok="0">No thanks</button>
            <button class="btn primary" data-req="helper" data-email="${esc(r.email)}" data-ok="1">Accept</button></div></div>`).join('')}</div>
      </section>` : ''}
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
    if (e.target.closest('[data-keepers]')) return openMyKeepers(keepers);
    const rq = e.target.closest('[data-req]');
    if (rq) {
      const r = rq.dataset.req === 'link' ? requests.find((x) => x.kind === 'link' && x.list_id === rq.dataset.list) : requests.find((x) => x.kind === 'helper' && x.email === rq.dataset.email);
      const ok = rq.dataset.ok === '1';
      const from = firstName({ display_name: r.from_name });
      if (r.kind === 'link' && !ok && !(await askConfirm(`Say no thanks? ${from} keeps the list, and you still won't see it or what's been bought from it.`, 'No thanks'))) return;
      const msg = r.kind === 'link' ? (ok ? `It's your Wishlist now. ${from} still helps keep it.` : 'Okay. You can still add your own wishes here.')
        : ok ? `${firstName({ display_name: r.name })} can help keep your list now` : 'Okay';
      if (await guard(() => api.rpc('answer_request', { p_kind: r.kind, p_list: r.list_id || null, p_email: r.email || null, p_accept: ok }), msg)) { refreshFlags(); route(); }
      return;
    }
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
// People — lists shared with me, who can see mine, and lists I manage
// ---------------------------------------------------------------------------
async function loadPeople() { state.people = await api.rpc('shared_with_me'); return state.people; }
const bdayText = (p) => (p.birthday_month && p.birthday_day ? `Birthday ${MONTHS[p.birthday_month - 1].slice(0, 3)} ${p.birthday_day}` : '');
const appUrl = () => location.href.split('#')[0].split('?')[0];
const newPill = (n) => (n ? `<span class="new-pill">${n === true ? 'New' : `${n} new`}</span>` : '');

// Invites go out as a text from your own phone (Wrapped doesn't send email).
// kind: 'share' (you shared your list) | 'manager' (helping keep someone's list) | 'handoff' (a list you made for them).
const signInLine = (email) => `Sign in with ${email || 'your email'}. The first time, tap “New here? Make an account” and choose a password.`;
const inviteMessage = (email = '', kind = 'share', listName = '') => {
  const url = appUrl();
  if (kind === 'manager') return `I added you as a co-manager of ${listName}'s wishlist on ${CONFIG.APP_NAME}, so you can add and edit wishes too: ${url}\n${signInLine(email)}`;
  if (kind === 'handoff') return `I've been keeping a wishlist for you on ${CONFIG.APP_NAME} and would love to make it yours: ${url}\n${signInLine(email)} You'll be asked to accept it — everything on it comes with you, and gifts stay a surprise.`;
  return `I added you on ${CONFIG.APP_NAME}, a wishlist app: ${url}\n${signInLine(email)} You'll see my list under People, and can share yours back from Settings.`;
};
// Marks them as invited (shown in Settings). Best effort: never blocks the text itself.
const noteInvited = (email, kind, list) => { if (email) api.rpc('claim_invite_send', { p_email: email, p_kind: kind, p_list: list }).catch(() => {}); };

// Text an invite: the phone's share sheet (Messages, WhatsApp…), else a new text, else copy.
async function textInvite(email = '', kind = 'share', list = null, listName = '') {
  const text = inviteMessage(email, kind, listName);
  noteInvited(email, kind, list);
  if (navigator.share) {
    try { await navigator.share({ text }); return true; } catch (e) { if (e?.name === 'AbortError') return false; }
  }
  if (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent)) { location.href = `sms:?&body=${encodeURIComponent(text)}`; return true; }
  try { await navigator.clipboard.writeText(text); toast('Invite copied — paste it in a text'); } catch { showText('Copy this message', text); }
  return true;
}
const INVITE_HOW = (name = 'how') => `
  <div class="lbl">Text them an invite?</div>
  <div class="seg" role="radiogroup" style="margin-bottom:6px">
    <label><input type="radio" name="${name}" value="text" checked>Yes, now</label>
    <label><input type="radio" name="${name}" value="none">Not now</label>
  </div>`;
async function sendInviteBy(how, email) {
  toast('Added');
  if (how === 'text') await textInvite(email);
}

// Share your wishlist with someone new. onAdded(email) lets other flows (co-managers) continue.
function openAddPerson(prefill = {}, onAdded = null) {
  openSheet('Add a person', `
    <p class="hint" style="margin-top:0">They'll be able to see your wishlist. When they sign in, you'll show up in their People so they can share theirs back.</p>
    <label><span class="lbl">Their email</span><input type="email" name="email" inputmode="email" autocomplete="off" required value="${esc(prefill.email || '')}" placeholder="The one they'll sign in with"></label>
    <label><span class="lbl">Their name (optional)</span><input name="name" maxlength="60" value="${esc(prefill.name || '')}" placeholder="So you know who's who before they join"></label>
    ${INVITE_HOW()}`,
  'Add', async (fd) => {
    const email = fd.get('email').trim().toLowerCase();
    if (!email.includes('@')) throw new Error('Enter their email');
    if (email === state.profile.email) throw new Error("That's you");
    try { await api.addShare(email, fd.get('name').trim()); } catch (e) {
      if (/duplicate|already/i.test(errMsg(e))) throw new Error('You already share your wishlist with that email');
      throw e;
    }
    await sendInviteBy(fd.get('how'), email);
    if (onAdded) onAdded(email); else route();
  });
}

// Everyone you're connected to, both directions, merged into one list (Settings › People).
async function loadConnections() {
  const [people, shares, keepers] = await Promise.all([loadPeople(), api.rpc('my_shares'), api.rpc('my_keepers').catch(() => [])]);
  const byEmail = new Map();
  for (const s of shares) byEmail.set(s.viewer_email, { email: s.viewer_email, name: s.display_name || s.invite_name, avatar_url: s.avatar_url,
    joined: s.joined, iShare: true, theyShare: s.shares_with_me, invited_at: s.invited_at });
  for (const p of people.filter((x) => sharedDirect(x) && x.email)) {
    const c = byEmail.get(p.email) || { email: p.email, iShare: false };
    byEmail.set(p.email, { ...c, name: p.display_name || c.name, avatar_url: p.avatar_url, joined: true, theyShare: true, owner_id: p.owner_id, hidden: p.hidden });
  }
  // People who help keep your list already see it (and what's bought), so there's nothing to share with them.
  for (const k of keepers) { const c = byEmail.get(k.email); if (c) c.keeps = true; }
  // Lists kept by someone else that you've hidden: listed so you can bring them back.
  for (const p of people.filter((x) => !sharedDirect(x) && !x.i_manage && x.hidden)) {
    byEmail.set(`list:${p.owner_id}`, { email: `list:${p.owner_id}`, kept: true, name: p.display_name, avatar_url: p.avatar_url, joined: true, theyShare: true, owner_id: p.owner_id, hidden: true, keptBy: p.managed_by_name });
  }
  return [...byEmail.values()].sort((a, b) => (b.theyShare && !b.iShare) - (a.theyShare && !a.iShare) || (a.name || a.email).localeCompare(b.name || b.email));
}
const connStatus = (c) => (c.keeps && !c.iShare ? 'Helps keep your list' : c.kept ? `Kept by ${firstName({ display_name: c.keptBy })} · hidden from your People`
  : !c.joined ? 'Invited · hasn’t signed in yet'
  : c.hidden ? (c.iShare ? 'Sees your list · theirs is hidden' : 'Their list is hidden')
  : c.iShare && c.theyShare ? 'You share with each other'
  : c.iShare ? 'Sees your list · hasn’t shared theirs' : 'Can’t see your list yet');

function openConnection(c) {
  const who = c.name || c.email;
  const first = esc(firstName({ display_name: who }));
  const hide = (on) => api.rpc('hide_list', { p_owner: c.owner_id, p_hidden: on });
  const both = c.iShare && c.theyShare && !c.hidden;
  const form = openSheet(who, `
    <div class="conn-head">${avatar({ display_name: c.name, email: c.email, avatar_url: c.avatar_url }, c.owner_id || c.email, 'lg')}
      <div>${c.kept ? '' : `<div class="muted small">${esc(c.email)}</div>`}<div class="small">${esc(connStatus(c))}</div></div></div>
    <div class="conn-acts">
      ${c.iShare || c.kept || c.keeps ? '' : `<button type="button" class="btn primary block" data-sharemine>Share my wishlist with ${first}</button>`}
      ${c.iShare && !c.joined ? `<button type="button" class="btn block" data-retext>Text an invite</button>` : ''}
      ${c.theyShare ? (c.hidden
        ? `<button type="button" class="btn block" data-unhide>Show ${first}’s list in People again</button>`
        : `<button type="button" class="btn block" data-hide>Hide ${first}’s list from People</button>`) : ''}
      ${both ? `<button type="button" class="btn block danger-text" data-stopmine>Stop sharing my wishlist only</button>` : ''}
      ${c.keeps ? `<button type="button" class="btn block danger-text" data-stopkeeper>Stop ${first} keeping my list</button>` : ''}
    </div>
    ${c.theyShare && !c.hidden ? `<p class="hint">Hiding is just for you — ${first} isn’t told, and you can bring the list back here any time.</p>` : ''}`,
  'Done', async () => {}, both ? {
    danger: { label: `Remove ${who}`, ask: `Remove ${who}? They stop seeing your wishlist, and their list is hidden from your People. ${who} isn't told.`,
      run: async () => { await api.removeShare(state.session.user.id, c.email); await hide(true); toast(`${who} removed`); route(); } },
  } : c.iShare ? {
    danger: { label: 'Stop sharing my wishlist', ask: `Stop sharing your wishlist with ${who}?`, run: async () => { await api.removeShare(state.session.user.id, c.email); toast('Removed'); route(); } },
  } : {});
  const done = (msg) => { form.closest('.sheet-wrap').remove(); toast(msg); route(); };
  form.addEventListener('click', async (e) => {
    if (e.target.closest('[data-sharemine]') && await guard(() => api.addShare(c.email))) done(`${firstName({ display_name: who })} can see your wishlist now`);
    if (e.target.closest('[data-retext]')) textInvite(c.email);
    if (e.target.closest('[data-stopkeeper]') && await askConfirm(`Remove ${who}? ${who} won't be able to edit your list or see what's been bought from it.`, 'Remove', true)
      && await guard(() => api.rpc('remove_manager', { p_list: state.session.user.id, p_email: c.email }))) done(`${firstName({ display_name: who })} no longer helps keep your list`);
    if (e.target.closest('[data-hide]') && await guard(() => hide(true))) done(`${firstName({ display_name: who })}’s list is hidden`);
    if (e.target.closest('[data-unhide]') && await guard(() => hide(false))) done(`${firstName({ display_name: who })}’s list is back in People`);
    if (e.target.closest('[data-stopmine]') && await askConfirm(`Stop sharing your wishlist with ${who}? You'll still see theirs.`, 'Stop sharing', true)
      && await guard(() => api.removeShare(state.session.user.id, c.email))) done('Removed');
  });
}

// A list for someone else. Pick someone already in your People (they're asked to accept, and it becomes
// their Wishlist), or make one for someone not on the app (optionally with their email for later).
async function openNewManaged() {
  const linkedAlready = new Set((state.people || []).filter((p) => p.i_manage && p.linked && p.email).map((p) => p.email));
  const conns = (await loadConnections()).filter((c) => c.joined && !c.kept && c.email && !linkedAlready.has(c.email));
  const onApp = conns.length > 0;
  const form = openSheet('A list for someone else', `
    <div class="lbl">Who's it for?</div>
    <div class="seg" role="radiogroup">
      <label><input type="radio" name="who" value="app" ${onApp ? 'checked' : ''}>Someone on ${esc(CONFIG.APP_NAME)}</label>
      <label><input type="radio" name="who" value="off" ${onApp ? '' : 'checked'}>Not on ${esc(CONFIG.APP_NAME)}</label>
    </div>
    <div data-pane="app" ${onApp ? '' : 'hidden'}>
      <p class="hint" style="margin-top:0">For a partner who's on ${esc(CONFIG.APP_NAME)} but won't keep their own list. They're asked to accept. Once they do, it's their Wishlist: they can add wishes too, but never see what's been bought. You keep it up to date and see what's bought (never by whom), and everyone who can see your list can see theirs.</p>
      ${conns.length ? `<div class="picks">${conns.map((c) => `
        <label class="pick person-pick"><input type="radio" name="person" value="${esc(c.email)}">
          ${avatar({ display_name: c.name, email: c.email, avatar_url: c.avatar_url }, c.owner_id || c.email, 'sm')}<span>${esc(c.name || c.email)}</span></label>`).join('')}</div>`
        : '<p class="hint">No one in your People yet.</p>'}
      <p class="hint">Not listed? Add them to your People first.</p>
      <button type="button" class="btn block" data-newperson>+ Add someone new</button>
    </div>
    <div data-pane="off" ${onApp ? 'hidden' : ''}>
      <p class="hint" style="margin-top:0">For a child, or anyone not on ${esc(CONFIG.APP_NAME)}. You keep it up to date. Everyone who can see your wishlist can see this one too, and you see what's been bought (never by whom).</p>
      <label><span class="lbl">Their name</span><input name="name" maxlength="60" placeholder="e.g. Ellie"></label>
      ${birthdayFields({}).replace('your birthday', 'their birthday')}
      <label><span class="lbl">Their email (optional)</span><input type="email" name="email" inputmode="email" autocomplete="off" placeholder="If they might join one day"></label>
      <p class="hint" style="margin-top:-6px">If they sign up with it, they're asked to accept the list as their own. Until then, they can't see it or what's been bought from it.</p>
    </div>`,
  'Create list', async (fd) => {
    let id, name, email = null;
    if (fd.get('who') === 'app') {
      email = fd.get('person');
      if (!email) throw new Error('Pick who it’s for');
      const c = conns.find((x) => x.email === email);
      name = (c?.name || email.split('@')[0]).trim();
      id = await api.rpc('create_managed_list', { p_name: name, p_month: null, p_day: null });
    } else {
      name = fd.get('name').trim();
      if (!name) throw new Error('Add their name');
      email = fd.get('email').trim().toLowerCase() || null;
      if (email && !email.includes('@')) throw new Error('Check their email');
      if (email && email === state.profile.email) throw new Error("That's you");
      const b = readBirthday(fd);
      id = await api.rpc('create_managed_list', { p_name: name, p_month: b.birthday_month, p_day: b.birthday_day });
    }
    const first = firstName({ display_name: name });
    if (email) {
      let r;
      try { r = await api.rpc('link_list', { p_list: id, p_email: email }); }
      catch (e) { toast(`${first}'s list is ready, but asking them didn't work: ${errMsg(e)}. Try again from Manage.`, true); }
      if (r === 'asked') toast(`${first}'s list is ready. They'll be asked to accept it on their Wishlist.`);
      else if (r === 'invited') { toast(`${first}'s list is ready. Text them so they can accept it.`); await textInvite(email, 'handoff', id); }
    } else toast(`${first}'s list is ready — add their first wish`);
    await loadPeople();
    location.hash = `#/family/${id}`;
  });
  const panes = form.querySelectorAll('[data-pane]');
  form.addEventListener('change', (e) => {
    if (e.target.name !== 'who') return;
    panes.forEach((p) => { p.hidden = p.dataset.pane !== e.target.value; });
  });
  form.addEventListener('click', (e) => {
    if (!e.target.closest('[data-newperson]')) return;
    form.closest('.sheet-wrap').remove();
    openAddPerson({}, () => openNewManaged());
  });
}

// People: just the lists — theirs, and the ones you keep. Who-sees-what lives in Settings.
async function renderFamily(el) {
  const people = (await loadPeople()).filter((p) => !p.hidden);
  const managing = people.filter((p) => p.i_manage);
  const theirs = people.filter((p) => !p.i_manage);
  const personRow = (p) => `
    <a class="row" href="#/family/${p.owner_id}">
      ${avatar(p, p.owner_id)}
      <div class="rmain"><div class="rt">${esc(p.display_name || p.email)}${newPill(p.new_count)}</div>
        <div class="rs">${[`${p.item_count} wish${p.item_count === 1 ? '' : 'es'}`,
          p.i_manage ? (p.linked ? `Linked to ${esc(firstName(p))}’s account` : p.managed ? 'Not on the app' : '')
            : p.managed ? `Kept by ${esc(firstName({ display_name: p.managed_by_name }))}`
            : p.linked && !p.direct ? `${esc(firstName({ display_name: p.managed_by_name }))} helps keep it` : '',
          bdayText(p)].filter(Boolean).join(' · ')}</div></div>
      <span class="chev" aria-hidden="true">›</span>
    </a>`;
  const shareBack = people.filter((p) => sharedDirect(p) && !p.shared_back && !p.share_back_dismissed);
  el.innerHTML = `
    <header class="page-head"><div><h1>People</h1><div class="sub">Wishlists you can see</div></div>
      <button class="btn primary pill" data-addperson>+ Add</button></header>
    ${shareBack.length ? `
      <section class="panel t-butter"><header class="ph"><h2>Added you</h2><span class="count">Share yours back?</span></header>
        <div class="rows">${shareBack.map((p) => `
          <div class="row">${avatar(p, p.owner_id, 'sm')}
            <div class="rmain"><div class="rt">${esc(p.display_name || p.email)}</div></div>
            <button class="btn text muted-btn" data-noshare="${p.owner_id}">No thanks</button>
            <button class="btn primary" data-shareback="${esc(p.email)}">Share mine</button></div>`).join('')}</div></section>` : ''}
    ${theirs.length ? `<section class="panel t-sky"><header class="ph"><h2>Their lists</h2><span class="count">${theirs.length}</span></header>
        <div class="rows">${theirs.map(personRow).join('')}</div></section>`
      : `<div class="empty"><span class="ser">No lists yet</span>When someone shares their wishlist with <strong>${esc(state.profile.email)}</strong>, it shows up here. To share yours, go to <a href="#/settings">Settings</a>.</div>`}
    ${managing.length ? `<section class="panel t-lilac"><header class="ph"><h2>Lists you keep</h2><span class="count">You see what’s bought</span></header>
        <div class="rows">${managing.map(personRow).join('')}</div></section>` : ''}
    <button class="btn block dashed" data-newmanaged>+ Make a list for someone else (a child, a partner…)</button>`;
  el.onclick = async (e) => {
    if (e.target.closest('[data-newmanaged]')) return guard(() => openNewManaged());
    if (e.target.closest('[data-addperson]')) return openAddPerson();
    const sb = e.target.closest('[data-shareback]');
    if (sb) { sb.disabled = true; if (await guard(() => api.addShare(sb.dataset.shareback), 'Shared — they can see your wishlist now')) route(); else sb.disabled = false; return; }
    const no = e.target.closest('[data-noshare]');
    if (no && await guard(() => api.rpc('dismiss_share_back', { p_owner: no.dataset.noshare }), 'Okay — you can share yours any time from Settings')) route();
  };
}

// Pick a co-manager from the people you're connected to (on the app). Not there? Add them first.
async function openPickManager(info, done) {
  const taken = new Set([...(info.managers || []).map((m) => m.email), state.profile.email]);
  const options = (await loadConnections()).filter((c) => !taken.has(c.email));
  const name = esc(firstName(info));
  const form = openSheet('Add a co-manager', `
    <p class="hint" style="margin-top:0">They'll be able to add and edit ${name}'s wishes. Anyone who can see their wishlist can see ${name}'s too.${info.linked_email ? ` ${name} approves it first.` : ''}</p>
    ${options.length ? `<div class="picks">${options.map((c, n) => `
      <label class="pick person-pick"><input type="radio" name="mgr" value="${esc(c.email)}">
        ${avatar({ display_name: c.name, email: c.email, avatar_url: c.avatar_url }, c.email, 'sm')}<span>${esc(c.name || c.email)}</span><span class="when">${c.joined ? '' : 'Not signed in yet'}</span></label>`).join('')}</div>`
      : '<p class="hint">There’s no one to pick yet.</p>'}
    <p class="hint">Not listed? Add them as a person first, then text them an invite.</p>
    <button type="button" class="btn block" data-newperson>+ Add someone new</button>`,
  options.length ? 'Add co-manager' : 'Close', async (fd) => {
    const em = fd.get('mgr');
    if (!em) { if (options.length) throw new Error('Pick someone'); return; }
    await api.rpc('add_manager', { p_list: info.list_id, p_email: em });
    if (info.linked_email) { toast(`Asked ${firstName(info)} to approve`); done(); return; }
    toast('Co-manager added');
    await textInvite(em, 'manager', info.list_id, info.display_name);
    done();
  });
  form.addEventListener('click', (e) => {
    if (!e.target.closest('[data-newperson]')) return;
    form.closest('.sheet-wrap').remove();
    openAddPerson({}, () => openPickManager(info, done));
  });
}

// Manage a list you keep for someone: details, co-managers, who it's for, delete.
async function openManage(person) {
  const info = (await api.rpc('managed_list_info', { p_list: person.owner_id }))[0];
  if (info.linked_email) return openManageLinked(person, info);
  const name = esc(firstName(info));
  const managers = info.managers || [];
  const form = openSheet(`${info.display_name}'s list`, `
    ${photoControls(info, info.list_id)}
    <label><span class="lbl">Name</span><input name="name" required maxlength="60" value="${esc(info.display_name)}"></label>
    ${birthdayFields(info).replace('your birthday', 'their birthday')}
    <div class="lbl">Kept by</div>
    <div class="mgr-list">
      <div class="share-row"><div class="who">${avatar({ display_name: info.creator_name }, info.creator_name, 'sm')}<div><div>${esc(info.i_created ? 'You' : info.creator_name)}</div><div class="muted small">Created the list</div></div></div></div>
      ${managers.map((m) => `
        <div class="share-row"><div class="who">${avatar({ display_name: m.name, email: m.email }, m.email, 'sm')}
          <div><div>${esc(m.email === state.profile.email ? 'You' : m.name || m.email)}</div><div class="muted small">${m.joined ? 'Co-manager' : 'Co-manager · hasn’t signed in yet'}</div></div></div>
          ${info.i_created ? `<button type="button" class="btn text danger" data-rmmgr="${esc(m.email)}">Remove</button>` : ''}</div>`).join('')}
    </div>
    ${info.i_created ? `
      <button type="button" class="btn block" data-addmgr style="margin-top:6px">+ Add a co-manager</button>
      <p class="hint">Co-managers can add and edit wishes and see what's bought. Anyone who can see a co-manager's list can see this one too.</p>
      <div class="lbl" style="margin-top:14px">Who's this list for?</div>
      ${info.link_state === 'pending' ? `
        <p class="hint" style="margin-top:0">Waiting for <strong>${esc(info.for_email)}</strong> to accept. Until then, nothing changes for you, and ${name} can't see this list or what's been bought from it.</p>
        <div class="split-btns"><button type="button" class="btn" data-resendlink>Text them again</button><button type="button" class="btn" data-cancellink>Cancel request</button></div>`
      : info.link_state === 'declined' ? `
        <p class="hint" style="margin-top:0">${name} said no thanks. The list stays with you, and ${name} (<strong>${esc(info.for_email)}</strong>) still can't see it or what's been bought from it.</p>
        <div class="split-btns"><button type="button" class="btn" data-relink>Ask again</button><button type="button" class="btn" data-cancellink>Forget the email</button></div>`
      : `<p class="hint" style="margin-top:0">If ${name} is on ${esc(CONFIG.APP_NAME)} (or will be), enter the email they sign in with. ${name} is asked to accept. Then it becomes ${name}'s own Wishlist: they can add and edit wishes, but they never see what's been bought or by whom. You${managers.length ? ' and your co-managers' : ''} keep managing it and still see what's bought. From the moment you ask, ${name} can't see this list as a shopper.</p>
        <div class="inline-form" style="margin-top:0">
          <input type="email" name="link" placeholder="${name}'s email" inputmode="email" aria-label="${name}'s email">
          <button class="btn" type="button" data-link>Link</button>
        </div>`}` : ''}`,
  'Save', async (fd) => {
    const n = fd.get('name').trim();
    if (!n) throw new Error('Add their name');
    const b = readBirthday(fd);
    await api.rpc('update_managed_list', { p_list: info.list_id, p_name: n, p_month: b.birthday_month, p_day: b.birthday_day });
    toast('Saved'); await loadPeople(); route();
  }, info.i_created ? {
    danger: { label: 'Delete this list', ask: `Delete ${info.display_name}'s list? Their wishes go, and so do people's records of gifts bought from it.`, run: async () => { await api.rpc('delete_managed_list', { p_list: info.list_id }); toast('Deleted'); location.hash = '#/family'; } },
  } : {});
  const reopen = async () => { form.closest('.sheet-wrap').remove(); await loadPeople(); openManage(state.people.find((p) => p.owner_id === info.list_id) || person); };
  wirePhoto(form, info.list_id, () => { reopen(); route({ soft: true }); });
  form.addEventListener('click', async (e) => {
    if (e.target.closest('[data-addmgr]')) openPickManager(info, reopen);
    const rm = e.target.closest('[data-rmmgr]');
    if (rm && await askConfirm(`Remove ${rm.dataset.rmmgr} as a co-manager?`, 'Remove', true)
      && await guard(() => api.rpc('remove_manager', { p_list: info.list_id, p_email: rm.dataset.rmmgr }), 'Removed')) reopen();
    if (e.target.closest('[data-link]')) {
      const em = form.elements.link.value.trim().toLowerCase();
      if (!em.includes('@')) return toast(`Enter ${firstName(info)}'s email`, true);
      if (!(await askConfirm(`Ask ${em} to accept this list? If they do, it becomes ${firstName(info)}'s own Wishlist. They can add and edit wishes but won't see what's been bought or by whom. You keep managing it.`, 'Ask'))) return;
      let result;
      if (!(await guard(async () => { result = await api.rpc('link_list', { p_list: info.list_id, p_email: em }); }))) return;
      if (result === 'asked') toast(`Asked. ${firstName(info)} will see it on their Wishlist.`);
      else { toast('Set. They can accept once they sign in.'); await textInvite(em, 'handoff', info.list_id); }
      reopen();
    }
    if (e.target.closest('[data-resendlink]')) textInvite(info.for_email, 'handoff', info.list_id);
    if (e.target.closest('[data-relink]') && await guard(() => api.rpc('link_list', { p_list: info.list_id, p_email: info.for_email }), `Asked ${firstName(info)} again`)) reopen();
    if (e.target.closest('[data-cancellink]') && await askConfirm(`Cancel? ${firstName(info)} will be able to see this list again, including what's been bought from it, if they can see your list.`, 'Cancel request', true)
      && await guard(() => api.rpc('link_list', { p_list: info.list_id, p_email: '' }), 'Cancelled')) reopen();
  });
}

// A list linked to the person's own account, that you help keep.
async function openManageLinked(person, info) {
  const name = esc(firstName(info));
  const others = (info.managers || []).filter((m) => m.email !== state.profile.email && !m.pending);
  const waiting = (info.managers || []).filter((m) => m.pending);
  const form = openSheet(`${info.display_name}'s list`, `
    <div class="conn-head">${avatar(person, info.list_id, 'lg')}
      <div><div class="small">Linked to ${name}'s account</div><div class="muted small">${esc(info.linked_email)}</div></div></div>
    <p class="hint">${name} can add and edit wishes here and keeps their own name, photo and birthday up to date. Gifts stay a surprise: ${name} never sees what's been bought or by whom.</p>
    <div class="lbl">Kept by</div>
    <div class="mgr-list">
      <div class="share-row"><div class="who">${avatar(state.profile, state.session.user.id, 'sm')}<div><div>You</div><div class="muted small">Helps keep it</div></div></div></div>
      ${others.map((m) => `
        <div class="share-row"><div class="who">${avatar({ display_name: m.name, email: m.email }, m.email, 'sm')}
          <div><div>${esc(m.name || m.email)}</div><div class="muted small">Helps keep it</div></div></div></div>`).join('')}
      ${waiting.map((m) => `
        <div class="share-row"><div class="who">${avatar({ display_name: m.name, email: m.email }, m.email, 'sm')}
          <div><div>${esc(m.name || m.email)}</div><div class="muted small">Waiting for ${name} to approve</div></div></div>
          <button type="button" class="btn text danger" data-rmmgr="${esc(m.email)}">Cancel</button></div>`).join('')}
    </div>
    <button type="button" class="btn block" data-addmgr style="margin-top:6px">+ Add a co-manager</button>
    <p class="hint">${name} approves new co-managers and can remove anyone. Everyone who keeps it can add and edit wishes and see what's bought. Anyone who can see their lists can see ${name}'s too.</p>`,
  'Done', async () => {}, {
    danger: { label: 'Stop managing this list', ask: `Stop managing ${info.display_name}'s list? It stays ${firstName(info)}'s. You'll only see it if ${firstName(info)} shares it with you${others.length ? ' or through another co-manager' : ''}.`,
      run: async () => { await api.rpc('remove_manager', { p_list: info.list_id, p_email: state.profile.email }); toast('You no longer manage it'); location.hash = '#/family'; } },
  });
  const reopen = async () => { form.closest('.sheet-wrap').remove(); await loadPeople(); openManage(state.people.find((p) => p.owner_id === info.list_id) || person); };
  form.addEventListener('click', async (e) => {
    if (e.target.closest('[data-addmgr]')) openPickManager({ ...info, managers: [...(info.managers || []), { email: info.linked_email }] }, reopen);
    const rm = e.target.closest('[data-rmmgr]');
    if (rm && await askConfirm(`Cancel the request for ${rm.dataset.rmmgr}?`, 'Cancel request', true)
      && await guard(() => api.rpc('remove_manager', { p_list: info.list_id, p_email: rm.dataset.rmmgr }), 'Cancelled')) reopen();
  });
}

async function renderPerson(el, ownerId) {
  if (!state.people.some((p) => p.owner_id === ownerId)) await loadPeople();
  const person = state.people.find((p) => p.owner_id === ownerId);
  if (!person) throw new Error("You don't have access to this list");
  const [items, linkInfo] = await Promise.all([api.rpc('viewer_list', { p_owner: ownerId }),
    person.i_manage && person.managed ? api.rpc('managed_list_info', { p_list: ownerId }).then((r) => r[0]).catch(() => null) : null]);
  // Keep New tags for the rest of this visit to the app, even though the list is now marked as seen.
  const sticky = (state.sticky ||= {})[ownerId] ||= new Set();
  items.forEach((i) => { if (i.is_new) sticky.add(i.id); i.is_new = sticky.has(i.id); });
  if (items.some((i) => i.is_new) || person.new_count) api.rpc('mark_seen', { p_owner: ownerId }).then(() => { person.new_count = 0; api.clearNewCount?.(ownerId); }).catch(() => {});
  state.cache = new Map(items.map((i) => [i.id, i]));
  const name = firstName(person);
  const keep = person.i_manage;   // I keep this list for them: edit wishes, see what's bought
  const done = (i) => !isGift(i) && !i.my_qty && (i.purchased_qty >= totalQty(i) || i.off_list);
  const rank = (i) => (done(i) ? 2 : i.my_qty ? 1 : 0);
  const hasFav = items.some((i) => i.favourite && !done(i));
  const newCount = items.filter((i) => i.is_new).length;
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
    if (keep && !i.off_list) acts += `<button class="btn" data-medit="${i.id}">Edit</button>`;
    if (keep && !person.linked && !i.off_list && !isGift(i) && i.purchased_qty >= totalQty(i)) acts += `<button class="btn" data-mclear="${i.id}">Given — clear it</button>`;
    if (i.my_qty) acts += `<button class="btn danger" data-undo="${i.id}">${i.off_list ? 'Delete' : 'Uncheck'}</button><button class="btn" data-buy="${i.id}">Edit gift</button>`;
    else if (!done(i)) acts += `<button class="btn primary" data-buy="${i.id}">${isGift(i) ? 'I’m giving one' : 'I bought this'}</button>`;
    return `
      <div class="item ${done(i) ? 'done' : ''}" data-item="${i.id}">
        <button type="button" class="row" data-toggle="${i.id}" aria-expanded="false">
          <span class="sc ${circle(i)}" aria-hidden="true"></span>
          <div class="rmain"><div class="rt">${i.favourite ? STAR(true) : ''}${esc(i.name)}${newPill(i.is_new)}</div>${bits.length ? `<div class="rs">${bits.join(' · ')}</div>` : ''}</div>
          <span class="rp">${esc(priceText(i))}</span>
        </button>
        <div class="rx">
          ${versionStates(i)}
          ${i.notes ? `<div class="notes">${esc(i.notes)}</div>` : ''}
          <div class="actions">${link}${acts}</div>
        </div>
      </div>`;
  };
  const subBits = [bdayText(person),
    keep ? (person.linked ? `Linked to ${esc(name)}’s account · you see what’s bought, ${esc(name)} doesn’t`
      : linkInfo?.link_state === 'pending' ? `Waiting for ${esc(name)} to accept · you see what’s bought`
      : linkInfo?.link_state === 'declined' ? `${esc(name)} said no thanks · you see what’s bought`
      : 'Kept by you · you see what’s bought')
      : person.managed ? `Kept by ${esc(firstName({ display_name: person.managed_by_name }))}`
      : person.linked && !person.direct ? `Hidden from ${esc(name)} · ${esc(firstName({ display_name: person.managed_by_name }))} helps keep it` : `Hidden from ${esc(name)}`,
    newCount ? `${newCount} new since you last looked` : ''];

  el.innerHTML = `
    <header class="page-head"><div class="who"><a href="#/family" class="back" aria-label="Back">‹</a>
      ${avatar(person, person.owner_id, 'lg')}
      <div><h1>${esc(person.display_name || person.email)}</h1>
        <div class="sub">${subBits.filter(Boolean).join(' · ')}${hasFav ? `<br>${STAR(true)} = ${esc(name)} really wants it` : ''}</div></div></div>
      ${keep ? '<button class="btn primary pill" data-madd>+ Add</button>' : ''}</header>
    ${keep ? `<button class="btn block" data-manage style="margin:-4px 0 14px">Manage ${esc(name)}'s list</button>` : ''}
    ${sharedDirect(person) && !person.shared_back && !person.share_back_dismissed ? `<div class="nudge"><span>${esc(name)} can’t see your wishlist yet.</span><button class="btn primary" data-shareback>Share mine</button></div>` : ''}
    ${items.length ? grouped(items, row, rank) : `<div class="empty"><span class="ser">Nothing on ${esc(name)}'s list</span>${keep ? 'Tap <strong>+ Add</strong> to add their first wish.' : 'Check back later.'}</div>`}
    <button class="btn block dashed" data-offlist>+ Record a gift that's not on ${esc(name)}'s list</button>
    ${keep ? '' : `<button class="btn block link-foot" data-hidelist>Hide ${esc(name)}'s list from People</button>`}`;

  el.onclick = async (e) => {
    if (e.target.closest('a')) return;
    if (e.target.closest('[data-hidelist]')) {
      if (await askConfirm(`Hide ${name}'s list from your People? ${name} isn't told. You can bring it back in Settings › Sharing.`, 'Hide')
        && await guard(() => api.rpc('hide_list', { p_owner: ownerId, p_hidden: true }), `${name}'s list is hidden`)) location.hash = '#/family';
      return;
    }
    if (e.target.closest('[data-madd]')) return openItemSheet(null, {}, person);
    if (e.target.closest('[data-manage]')) return guard(() => openManage(person));
    const sbk = e.target.closest('[data-shareback]');
    if (sbk) { sbk.disabled = true; if (await guard(() => api.addShare(person.email), `${name} can see your wishlist now`)) route(); else sbk.disabled = false; return; }
    const me = e.target.closest('[data-medit]');
    if (me) return openItemSheet(state.cache.get(me.dataset.medit), {}, person);
    const mc = e.target.closest('[data-mclear]');
    if (mc) { if (await guard(() => api.rpc('clear_received', { p_item: mc.dataset.mclear }), 'Cleared from the list')) route(); return; }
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
// What happened to a gift after the person changed their list. Never says who else gave something.
const needsLook = (r) => r.outcome && r.outcome !== 'delivered' && !r.removal_seen;
function giftNotice(r) {
  const n = esc(firstName({ display_name: r.owner_name })); const x = `“${esc(r.item_name)}”`;
  return {
    elsewhere: [`${n} already got ${x} elsewhere`, 'You’d marked it purchased, so yours may be a duplicate. You might want to return or exchange it.'],
    unsure: [`${n} marked ${x} as received`, 'They didn’t say who it was from. If you haven’t given yours yet, it may be a duplicate.'],
    unwanted: [`${n} doesn’t want ${x} anymore`, 'You’d marked it purchased. If you can, return or exchange it.'],
    partial_elsewhere: [`${n} already got some of ${x}`, `Only ${r.still_wanted} still wanted, and you’d marked ${r.qty}. Check you’re not doubling up.`],
    removed: [`${n} removed ${x}`, `You'd marked ${r.qty > 1 ? `${r.qty} as` : 'it'} purchased. Your record is kept below.`],
  }[r.outcome];
}

async function renderGifts(el) {
  const [rows] = await Promise.all([api.rpc('my_purchases'), state.people.length ? null : loadPeople().catch(() => {})]);
  const flags = rows.filter(needsLook);
  const byPerson = new Map();
  rows.forEach((r) => { if (!byPerson.has(r.owner_id)) byPerson.set(r.owner_id, { name: r.owner_name, rows: [] }); byPerson.get(r.owner_id).rows.push(r); });
  // What you actually paid if you entered it, otherwise the listed price × quantity.
  const cost = (r) => (r.amount != null ? Number(r.amount) : r.kind === 'gift_card' ? 0 : r.price ? Number(r.price) * r.qty : 0);
  const spend = (list) => list.reduce((s, r) => s + cost(r), 0);
  const now = new Date();
  const secret = rows.filter((r) => !r.item_removed && !r.item_cleared && r.outcome !== 'delivered' && new Date(r.reveal_at) > now);
  const status = (r) => {
    if (r.outcome === 'delivered') return 'They got it from you';
    if (r.outcome === 'elsewhere') return 'Possible duplicate';
    if (r.outcome === 'unsure') return 'They marked it received';
    if (r.outcome === 'unwanted') return 'No longer wanted';
    if (r.item_removed) return 'Removed from their list';
    if (r.item_cleared) return 'Received';
    if (new Date(r.reveal_at) > now) return `Secret until ${shortDate(r.reveal_at)}`;
    return `Revealed ${shortDate(r.reveal_at)}`;
  };
  const circle = (r) => (r.outcome === 'delivered' ? 'done' : r.item_removed ? 'partial' : r.item_cleared || new Date(r.reveal_at) <= now ? 'done' : 'mine');

  el.innerHTML = `
    <header class="page-head"><div><h1>Gifts</h1><div class="sub">Everything you've bought, by person</div></div></header>
    ${flags.length ? `<section class="panel t-honey"><header class="ph"><h2>Needs a look</h2></header><div class="rows">${flags.map((r) => `
      <div class="row"><div class="rmain"><div class="rt" style="white-space:normal">${giftNotice(r)[0]}</div>
        <div class="rs" style="white-space:normal">${giftNotice(r)[1]}</div></div>
        <button class="btn text" data-ack="${r.item_id}">Got it</button></div>`).join('')}</div></section>` : ''}
    ${rows.length ? `
      <section class="panel pad">
        <div class="eyebrow">Tracked so far</div>
        <div class="stat"><span class="big">${money(spend(rows)) || money(0)}</span>
          <span class="muted small">${rows.length} gift${rows.length === 1 ? '' : 's'} · ${byPerson.size} ${byPerson.size === 1 ? 'person' : 'people'}${secret.length ? ` · ${secret.length} still secret` : ''}</span></div>
      </section>
      ${[...byPerson.entries()].map(([oid, g]) => `
        <section class="panel t-${tintFor(oid)}">
          <header class="ph"><div class="who">${avatar(state.people.find((x) => x.owner_id === oid) || { display_name: g.name }, oid, 'sm')}<h2><a href="#/family/${oid}">${esc(g.name)}</a></h2></div>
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
  if (person && !r.item_removed && !r.item_cleared && r.outcome !== 'delivered') {
    try { item = (await api.rpc('viewer_list', { p_owner: r.owner_id })).find((i) => i.id === r.item_id); } catch { /* list no longer shared */ }
  }
  if (item) return openBuy(person, item);
  // Item is gone from their list (removed, received, or no longer shared): only the record can be cleared.
  const why = r.outcome === 'delivered' ? 'They said they got it from you'
    : r.outcome === 'elsewhere' ? 'They already got it elsewhere, so yours may be a duplicate'
    : r.outcome === 'unsure' ? 'They marked it received without saying who from'
    : r.outcome === 'unwanted' ? 'They don’t want it anymore'
    : r.item_removed ? 'They removed it from their list' : r.item_cleared ? 'They’ve received it' : 'Their list is no longer shared with you';
  openSheet('Your gift', `
    <p class="item-recap">${esc(r.item_name)}<br><span class="muted small">For ${esc(r.owner_name)} · ${why}.</span></p>
    <p class="hint">There's nothing left to change on their side. You can keep it in Gifts or take it out.</p>`,
  'Keep it', async () => {}, {
    danger: { label: 'Remove from Gifts', ask: `Remove "${r.item_name}" from Gifts?`, run: async () => { await api.rpc('unbuy_item', { p_item: r.item_id }); toast('Removed'); route(); } },
  });
}

// ---------------------------------------------------------------------------
// Settings — profile, appearance (sharing lives in People)
// ---------------------------------------------------------------------------
async function renderSettings(el) {
  const p = state.profile;
  const conns = await loadConnections();
  const theme = getTheme();
  el.innerHTML = `
    <header class="page-head"><div><h1>Settings</h1></div></header>
    <section class="panel pad">
      <div class="profile-head">${avatar(p, state.session.user.id, 'xl')}
        <div><div class="ser">${esc(p.display_name)}</div><div class="muted small">${esc(p.email)}</div>${photoLinks(p)}</div></div>
      <form id="profile-form">
        <label><span class="lbl">Name</span><input name="name" required maxlength="60" value="${esc(p.display_name)}"></label>
        ${birthdayFields(p)}
        <button class="btn primary big block" type="submit">Save</button>
      </form>
    </section>
    <section class="panel t-sage">
      <header class="ph"><h2>Sharing</h2><button class="btn pill small-btn" data-addperson>+ Add a person</button></header>
      <div class="rows">${conns.length ? conns.map((c) => `
        <div class="row conn">
          <button type="button" class="conn-main" data-conn="${esc(c.email)}">
            ${avatar({ display_name: c.name, email: c.email, avatar_url: c.avatar_url }, c.email, 'sm')}
            <div class="rmain"><div class="rt">${esc(c.name || c.email)}</div><div class="rs">${esc(connStatus(c))}</div></div>
          </button>
          ${c.iShare || c.keeps ? '<span class="chev" aria-hidden="true">›</span>' : `<button class="btn primary" data-sharemine="${esc(c.email)}">Share mine</button>`}
        </div>`).join('') : `<div class="row"><div class="rmain"><div class="rs" style="white-space:normal">Your wishlist isn't shared with anyone yet. Tap <strong>+ Add a person</strong>.</div></div></div>`}</div>
    </section>
    <section class="panel pad">
      <h2>Appearance</h2>
      <div class="seg" role="radiogroup" style="margin:10px 0 0" id="theme-seg">
        ${[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<label><input type="radio" name="theme" value="${v}" ${theme === v ? 'checked' : ''}>${l}</label>`).join('')}
      </div>
    </section>
    <section class="panel pad">
      <h2>Put it on your home screen</h2>
      <p class="small muted" style="margin:0"><strong>iPhone:</strong> in Safari, tap Share → <em>Add to Home Screen</em>.<br>
      <strong>Android:</strong> in Chrome, tap ⋮ → <em>Add to Home screen</em>.</p>
    </section>
    <section class="panel pad">
      <h2>Password</h2>
      <p class="small muted" style="margin:0 0 10px">You sign in with ${esc(p.email)} and your password.</p>
      <button class="btn block" data-changepw>Change password</button>
    </section>
    <button class="btn block" data-signout>Sign out</button>`;

  wirePhoto(el, state.session.user.id, (url) => { p.avatar_url = url; route(); });
  el.querySelector('#theme-seg').addEventListener('change', (e) => { applyTheme(e.target.value); document.dispatchEvent(new Event('wrapped-theme')); });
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
    if (e.target.closest('[data-addperson]')) return openAddPerson();
    const sm = e.target.closest('[data-sharemine]');
    if (sm) { sm.disabled = true; if (await guard(() => api.addShare(sm.dataset.sharemine), 'Shared — they can see your wishlist now')) route(); else sm.disabled = false; return; }
    const cn = e.target.closest('[data-conn]');
    if (cn) return openConnection(conns.find((c) => c.email === cn.dataset.conn));
    if (e.target.closest('[data-changepw]')) return openChangePassword();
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
  if (needsPassword(session)) return renderSetPassword();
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
