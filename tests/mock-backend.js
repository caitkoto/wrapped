// In-browser stand-in for the Supabase backend, for the clickable preview only.
// Mirrors supabase/schema.sql rule for rule, so the preview behaves like the real app.
(() => {
  const DAY = 864e5;
  const KEY = 'wrapped-preview-v3';
  const iso = (ms) => new Date(ms).toISOString();
  const uid = () => Math.random().toString(36).slice(2, 10);

  function seed() {
    const now = Date.now();
    const users = [
      { id: 'u-cait', email: 'cait@example.com', display_name: 'Cait', birthday_month: 4, birthday_day: 9 },
      { id: 'u-mom', email: 'mom@example.com', display_name: 'Mom', birthday_month: 2, birthday_day: 18 },
      { id: 'u-sis', email: 'sister@example.com', display_name: 'Sister', birthday_month: 7, birthday_day: 2 },
      { id: 'u-step', email: 'stepmom@example.com', display_name: 'Stepmom', birthday_month: 10, birthday_day: 21 },
    ];
    const shares = [
      ['u-cait', 'mom'], ['u-cait', 'sister'], ['u-cait', 'stepmom'],
      ['u-sis', 'cait'], ['u-sis', 'mom'], ['u-sis', 'stepmom'],
      ['u-mom', 'cait'], ['u-mom', 'sister'],
      ['u-step', 'cait'], ['u-step', 'sister'],
    ].map(([o, v], i) => ({ owner_id: o, viewer_email: `${v}@example.com`, created_at: iso(now - 90 * DAY + i) }));
    let t = now - 60 * DAY;
    const it = (owner_id, name, price, extra = {}) => ({
      id: uid(), owner_id, name, favourite: false, size: null, variant: null, url: null, price, price_max: null, notes: null, kind: 'item',
      quantity: 1, created_at: iso((t += 3600e3)), removed_at: null, cleared_at: null, added_by: null, off_list_visible: true, ...extra,
    });
    const gc = (owner_id, name, notes) => it(owner_id, name, null, { kind: 'gift_card', notes });
    const promo = 'Usually promo codes — AF20 usually works';
    const items = {
      // Cait's real list
      c1: it('u-cait', 'Essie Gel Couture Nail Polish', 12, { variant: 'Step 1 in Model Clicks (dark burgundy purple) and Sheer Fantasy (sheer light pink)', quantity: 2 }),
      c2: it('u-cait', 'Tangle Teezer Detangler Brush', 21, { variant: 'Hypnotic Heather' }),
      c3: it('u-cait', 'Lush Sticky Dates Shower Gel', 13, { price_max: 28 }),
      c4: it('u-cait', 'Tree Hut Shea Sugar Scrub', 12, { notes: 'About $12' }),
      c5: it('u-cait', 'r.e.m. beauty Starlet Liquid Eyeshadow', 30, { variant: 'Fembot and Horoscope', quantity: 2 }),
      c6: it('u-cait', 'House Robe', 35, { size: 'XL', variant: 'Brown' }),
      c7: it('u-cait', 'Westman Atelier Baby Cheeks Blush Stick', 65, { variant: 'Mimi', favourite: true }),
      c8: it('u-cait', 'Ole Henriksen Pout Preserve Lip Treatment', 32, { variant: 'Chai Drizzle' }),
      c9: it('u-cait', 'Rhode Pocket Pair Lip + Cheek Set', 55, { variant: 'Mauve Pair' }),
      c10: it('u-cait', 'Anker Soundcore 2 Portable Bluetooth Speaker', 70, { variant: 'Mocha Brown', notes: 'Often on sale' }),
      c11: it('u-cait', 'The Great Divide – Noah Kahan vinyl', 70, { variant: 'Rust', favourite: true }),
      c12: it('u-cait', 'Stick Season (We’ll All Be Here Forever) – Noah Kahan vinyl', 97, { variant: 'Dark Olive' }),
      c13: it('u-cait', 'A&F Buffalo Bills Sunday Shrunken Cardigan', 105, { size: 'L', notes: promo }),
      c14: it('u-cait', 'A&F Wool Blend Roll Neck Crew Sweater', 99, { size: 'L', variant: 'Dark Coffee Stripe', notes: promo }),
      c15: it('u-cait', 'YSL Black Opium Over Red', 124, { notes: 'From $124 depending on size' }),
      c16: it('u-cait', '100% Cotton Sheet Set', 110, { size: 'King', variant: 'Cornflower Blue' }),
      c17: it('u-cait', 'Gap 100% Cotton Rollneck Sweater', 102, { size: 'L', variant: 'Blue stripe', notes: 'Usually promo codes' }),
      c18: it('u-cait', 'Gap Cotton Blend Fringe Shawl Cardigan', 109, { size: 'M/L', variant: 'Medium cool brown heather', notes: 'Usually promo codes' }),
      c19: it('u-cait', 'Nintendo Joy-Con 2 (L)/(R)', 124, { variant: 'Light Purple / Light Green' }),
      c20: it('u-cait', 'Coach Brooklyn 28 Shoulder Bag', 360, { variant: 'Brass / Maple', notes: 'Or Brass / Merlot, or Brass / Black', favourite: true }),
      c21: it('u-cait', 'Birkenstock Boston', 205, { size: 'EU36', variant: 'Taupe suede', favourite: true }),
      c22: gc('u-cait', 'Amazon', 'For Kindle books'),
      c23: gc('u-cait', 'Nintendo', 'For games or the Online Membership'),
      c24: it('u-cait', 'Candle', 34, { added_by: 'u-step' }), // off-list from Stepmom — Cait never sees it
      // Sample family lists
      s1: it('u-sis', 'Wool hiking socks', 24.99, { size: 'M', quantity: 2, url: 'https://example.com/socks' }),
      s2: it('u-sis', 'Speckled ceramic mug', 18, { notes: 'The speckled one, not the white' }),
      s3: it('u-sis', 'Pottery class voucher', 85, { url: 'https://example.com/pottery', favourite: true }),
      s4: it('u-sis', 'The Overstory', 25, { variant: 'Paperback' }),
      s5: gc('u-sis', 'Indigo', 'Books, always books'),
      m1: it('u-mom', 'Garden gloves', 30, { removed_at: iso(now - 2 * DAY) }),
      m2: it('u-mom', 'Loose-leaf tea sampler', 40),
      m3: it('u-mom', 'Reading glasses chain', 28, { variant: 'Gold' }),
      t1: it('u-step', 'Salt Fat Acid Heat (cookbook)', 42),
      t2: it('u-step', 'Silk pillowcase', 65, { size: 'Queen', variant: 'Champagne' }),
    };
    const p = (item, buyer, qty, revealDays, amount = null) => ({ item_id: items[item].id, buyer_id: buyer, qty, amount, reveal_at: iso(now + revealDays * DAY), created_at: iso(now - DAY), removal_seen_at: null });
    const purchases = [
      p('c2', 'u-mom', 1, -1),        // revealed: in Cait's Received box
      p('c1', 'u-sis', 1, -5),        // revealed: 1 of 2 received
      p('c6', 'u-step', 1, 29),       // secret from Cait
      p('c22', 'u-sis', 1, 29, 50),   // gift card, secret
      p('c24', 'u-step', 1, 29),      // off-list
      p('s1', 'u-mom', 1, 29),
      p('s2', 'u-cait', 1, 29),
      p('s5', 'u-cait', 1, 29, 40),
      p('m1', 'u-cait', 1, 10),       // Mom removed it after Cait bought it -> flag
      p('t1', 'u-sis', 1, 60),
    ];
    return { users, shares, items: Object.values(items), purchases, me: 'u-cait' };
  }

  let db;
  try { db = JSON.parse(localStorage.getItem(KEY)) || seed(); } catch { db = seed(); }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* preview only */ } };

  const fail = (m) => { throw new Error(m); };
  const me = () => db.me;
  const user = (id) => db.users.find((u) => u.id === id);
  const myEmail = () => user(me())?.email;
  const canView = (owner) => db.shares.some((s) => s.owner_id === owner && s.viewer_email === myEmail());
  const item = (id) => db.items.find((i) => i.id === id);
  const now = () => Date.now();
  const sum = (arr) => arr.reduce((a, b) => a + b, 0);
  const purchasesOf = (itemId) => db.purchases.filter((p) => p.item_id === itemId);
  const active = (i) => !i.removed_at && !i.cleared_at;
  const byNewest = (a, b) => b.created_at.localeCompare(a.created_at);

  const rpcs = {
    owner_list: () => db.items.filter((i) => i.owner_id === me() && !i.added_by && active(i)).sort(byNewest).map((i) => ({
      id: i.id, name: i.name, url: i.url, price: i.price, price_max: i.price_max, favourite: !!i.favourite, size: i.size, variant: i.variant, kind: i.kind, notes: i.notes, quantity: i.quantity, created_at: i.created_at,
      received_qty: sum(purchasesOf(i.id).filter((p) => Date.parse(p.reveal_at) <= now()).map((p) => p.qty)),
    })),
    viewer_list: ({ p_owner }) => {
      if (p_owner === me() || !canView(p_owner)) fail("You don't have access to this list");
      return db.items.filter((i) => i.owner_id === p_owner && active(i) && (!i.added_by || i.added_by === me() || i.off_list_visible))
        .sort(byNewest).map((i) => {
          const mine = purchasesOf(i.id).find((p) => p.buyer_id === me());
          return { id: i.id, name: i.name, url: i.url, price: i.price, price_max: i.price_max, favourite: !!i.favourite, size: i.size, variant: i.variant, kind: i.kind, notes: i.notes, quantity: i.quantity, created_at: i.created_at,
            purchased_qty: sum(purchasesOf(i.id).map((p) => p.qty)), my_qty: mine?.qty || 0, my_reveal_at: mine?.reveal_at || null, my_amount: mine?.amount ?? null, off_list: !!i.added_by };
        });
    },
    shared_with_me: () => db.shares.filter((s) => s.viewer_email === myEmail()).map((s) => user(s.owner_id)).filter(Boolean)
      .map((p) => ({ owner_id: p.id, display_name: p.display_name, email: p.email, birthday_month: p.birthday_month, birthday_day: p.birthday_day,
        item_count: db.items.filter((i) => i.owner_id === p.id && !i.added_by && active(i)).length }))
      .sort((a, b) => (a.display_name || a.email).localeCompare(b.display_name || b.email)),
    my_shares: () => db.shares.filter((s) => s.owner_id === me()).map((s) => {
      const u = db.users.find((x) => x.email === s.viewer_email);
      return { viewer_email: s.viewer_email, display_name: u?.display_name || null, joined: !!u };
    }),
    buy_item: ({ p_item, p_qty, p_reveal, p_amount }) => {
      const i = item(p_item);
      if (!i || !active(i)) fail('This item is no longer on the list');
      if (i.owner_id === me()) fail("You can't buy from your own list");
      if (i.added_by && i.added_by !== me()) fail('Someone already got this as an off-list gift');
      if (!canView(i.owner_id)) fail("You don't have access to this list");
      const gift = i.kind === 'gift_card';
      const qty = gift ? 1 : p_qty;
      if (!(qty >= 1)) fail('Quantity must be at least 1');
      if (!gift) {
        const others = sum(purchasesOf(i.id).filter((p) => p.buyer_id !== me()).map((p) => p.qty));
        if (others + qty > i.quantity) fail(`Only ${Math.max(i.quantity - others, 0)} left to buy`);
      }
      const amount = p_amount ?? null;
      const mine = purchasesOf(i.id).find((p) => p.buyer_id === me());
      if (mine) Object.assign(mine, { qty, reveal_at: p_reveal, amount });
      else db.purchases.push({ item_id: i.id, buyer_id: me(), qty, amount, reveal_at: p_reveal, created_at: iso(now()), removal_seen_at: null });
    },
    unbuy_item: ({ p_item }) => {
      db.items = db.items.filter((i) => !(i.id === p_item && i.added_by === me()));
      db.purchases = db.purchases.filter((p) => !(p.item_id === p_item && p.buyer_id === me()) && item(p.item_id));
    },
    add_off_list_gift: ({ p_owner, p_name, p_url, p_price, p_qty, p_reveal, p_visible }) => {
      if (p_owner === me()) fail("That's your own list");
      if (!canView(p_owner)) fail("You don't have access to this list");
      const id = uid();
      db.items.push({ id, owner_id: p_owner, name: p_name, url: p_url || null, price: p_price, price_max: null, favourite: false, size: null, variant: null, kind: 'item', notes: null, quantity: p_qty,
        created_at: iso(now()), removed_at: null, cleared_at: null, added_by: me(), off_list_visible: p_visible !== false });
      db.purchases.push({ item_id: id, buyer_id: me(), qty: p_qty, amount: null, reveal_at: p_reveal, created_at: iso(now()), removal_seen_at: null });
      return id;
    },
    my_purchases: () => db.purchases.filter((p) => p.buyer_id === me()).map((p) => {
      const i = item(p.item_id); const o = user(i.owner_id);
      return { item_id: i.id, item_name: i.name, item_url: i.url, price: i.price, owner_id: o.id, owner_name: o.display_name || o.email,
        qty: p.qty, amount: p.amount ?? null, kind: i.kind, reveal_at: p.reveal_at, item_removed: !!i.removed_at, removal_seen: !!p.removal_seen_at, item_cleared: !!i.cleared_at, off_list: !!i.added_by };
    }).sort((a, b) => a.reveal_at.localeCompare(b.reveal_at)),
    ack_removed: ({ p_item }) => { db.purchases.filter((p) => p.item_id === p_item && p.buyer_id === me()).forEach((p) => (p.removal_seen_at = iso(now()))); },
    remove_item: ({ p_item }) => {
      const i = item(p_item);
      if (!i || i.owner_id !== me() || i.added_by || i.removed_at) fail('Item not found');
      i.removed_at = iso(now());
    },
    clear_received: ({ p_item }) => {
      const i = item(p_item);
      if (!i || i.owner_id !== me() || i.added_by || !active(i) || i.kind === 'gift_card') fail('Item not found');
      const got = sum(purchasesOf(i.id).filter((p) => Date.parse(p.reveal_at) <= now()).map((p) => p.qty));
      if (got < i.quantity) fail("This item hasn't been fully received yet");
      i.cleared_at = iso(now());
    },
  };

  let authCb = () => {};
  const session = () => (db.me ? { user: { id: db.me } } : null);
  const wait = () => new Promise((r) => setTimeout(r, 120));

  window.__WISHLIST_MOCK__ = {
    async session() { return session(); },
    onAuth(cb) { authCb = cb; },
    async sendCode(email) { await wait(); if (!email.includes('@')) fail('Enter a valid email'); },
    async verifyCode(email, code) {
      await wait();
      if (!/^\d{6}$/.test(code)) fail('Token has expired or is invalid');
      let u = db.users.find((x) => x.email === email);
      if (!u) { u = { id: 'u-' + uid(), email, display_name: null, birthday_month: null, birthday_day: null }; db.users.push(u); }
      db.me = u.id; save(); renderBar(); authCb(session());
    },
    async signOut() { db.me = null; save(); renderBar(); authCb(null); },
    async rpc(fn, args) { await wait(); const r = rpcs[fn](args || {}); save(); return structuredClone(r ?? null); },
    async myProfile(id) { return { ...user(id) }; },
    async updateProfile(id, f) { Object.assign(user(id), f); save(); renderBar(); },
    async addItem(f) {
      db.items.push({ id: uid(), owner_id: me(), created_at: iso(now()), removed_at: null, cleared_at: null, added_by: null, off_list_visible: true, kind: 'item', favourite: false, size: null, variant: null, notes: null, url: null, price: null, price_max: null, ...f });
      save();
    },
    async updateItem(id, f) { const i = item(id); if (!i || i.owner_id !== me() || i.added_by) fail('Item not found'); Object.assign(i, f); save(); },
    async addShare(email) {
      if (email === myEmail()) fail("That's you");
      if (db.shares.some((s) => s.owner_id === me() && s.viewer_email === email)) fail('Already shared with that email');
      db.shares.push({ owner_id: me(), viewer_email: email, created_at: iso(now()) }); save();
    },
    async removeShare(_u, email) { db.shares = db.shares.filter((s) => !(s.owner_id === me() && s.viewer_email === email)); save(); },
  };

  // ---- Preview toolbar: switch person, fast-forward time, reset ----
  function renderBar() {
    const bar = document.getElementById('preview-bar');
    if (!bar) return;
    bar.innerHTML = `
      <span class="pv-label">Preview</span>
      <label class="pv-who">As
        <select id="pv-who">${db.users.map((u) => `<option value="${u.id}" ${u.id === db.me ? 'selected' : ''}>${(u.display_name || u.email).replace(/</g, '&lt;')}</option>`).join('')}
          ${db.me ? '' : '<option selected disabled>Signed out</option>'}</select></label>
      <button type="button" id="pv-theme" title="Cycle System → Light → Dark">${themeLabel()}</button>
      <button type="button" id="pv-ff" title="Moves every reveal date 30 days earlier">+30 days</button>
      <button type="button" id="pv-reset">Reset</button>`;
    bar.querySelector('#pv-who').onchange = (e) => { db.me = e.target.value; save(); location.hash = '#/mine'; authCb(session()); };
    bar.querySelector('#pv-theme').onclick = () => {
      const order = ['system', 'light', 'dark'];
      const next = order[(order.indexOf(curTheme()) + 1) % 3];
      if (next === 'system') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = next;
      try { localStorage.setItem('wrapped-theme', next); } catch { /* preview only */ }
      renderBar();
      if (location.hash.startsWith('#/settings')) window.dispatchEvent(new HashChangeEvent('hashchange'));
    };
    bar.querySelector('#pv-ff').onclick = () => {
      db.purchases.forEach((p) => (p.reveal_at = iso(Date.parse(p.reveal_at) - 30 * DAY)));
      save(); window.dispatchEvent(new HashChangeEvent('hashchange'));
      flash('Jumped 30 days ahead — reveal dates that have passed now show as received');
    };
    bar.querySelector('#pv-reset').onclick = () => {
      db = seed(); save(); renderBar(); location.hash = '#/mine'; authCb(session());
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    };
  }
  function curTheme() { try { return localStorage.getItem('wrapped-theme') || 'system'; } catch { return document.documentElement.dataset.theme || 'system'; } }
  function themeLabel() { return { system: 'Theme: System', light: 'Theme: Light', dark: 'Theme: Dark' }[curTheme()]; }
  document.addEventListener('wrapped-theme', () => renderBar());
  function flash(msg) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg; t.className = 'show';
    setTimeout(() => (t.className = ''), 3500);
  }
  document.addEventListener('DOMContentLoaded', renderBar);
  if (document.readyState !== 'loading') renderBar();
})();
