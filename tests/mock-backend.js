// In-browser stand-in for the Supabase backend, for the clickable preview only.
// Mirrors supabase/schema.sql rule for rule, so the preview behaves like the real app.
(() => {
  const DAY = 864e5;
  const KEY = 'wrapped-preview-v11';
  const iso = (ms) => new Date(ms).toISOString();
  const uid = () => Math.random().toString(36).slice(2, 10);

  function seed() {
    const now = Date.now();
    const users = [
      { id: 'u-cait', email: 'cait@example.com', display_name: 'Cait', birthday_month: 4, birthday_day: 9 },
      { id: 'u-mom', email: 'mom@example.com', display_name: 'Mom', birthday_month: 2, birthday_day: 18 },
      { id: 'u-sis', email: 'jenna@example.com', display_name: 'Jenna', birthday_month: 7, birthday_day: 2 },
      // Husbands: on the app to see their wife's list; their own lists are kept for them
      { id: 'u-tyler', email: 'tyler@example.com', display_name: 'Tyler', birthday_month: 6, birthday_day: 12, managers: [{ email: 'cait@example.com' }, { email: 'jenna@example.com', pending: true, added_by: 'u-cait' }] }, // linked: Cait helps keep it; Cait asked to add Jenna
      { id: 'u-jamie', email: 'jamie@example.com', display_name: 'Jamie', birthday_month: 1, birthday_day: 25 },
      { id: 'u-step', email: 'stepmom@example.com', display_name: 'Stepmom', birthday_month: 10, birthday_day: 21 },
      { id: 'u-dad', email: 'dad@example.com', display_name: 'Dad', birthday_month: 8, birthday_day: 30 },
      // A list Cait keeps for someone not on the app
      { id: 'm-ellie', email: null, display_name: 'Ellie', birthday_month: 3, birthday_day: 14, managed_by: 'u-cait', managers: [], claim_email: null },
    ];
    // Passwords (preview only). Cait has none yet, so she sees "Choose a password" like everyone will after the switch.
    users.forEach((u) => { if (u.email && u.id !== 'u-cait') u.password = 'password1'; });
    const shares = [
      ['u-cait', 'mom'], ['u-cait', 'jenna'], ['u-cait', 'stepmom'], ['u-cait', 'tyler'],
      ['u-sis', 'cait'], ['u-sis', 'mom'], ['u-sis', 'stepmom'], ['u-sis', 'jamie'],
      ['u-mom', 'cait'], ['u-mom', 'jenna'],
      ['u-step', 'cait'], ['u-step', 'jenna'],
      ['u-dad', 'cait'],   // Dad added Cait; Cait hasn't shared back yet
    ].map(([o, v], i) => ({ owner_id: o, viewer_email: `${v}@example.com`, created_at: iso(now - 90 * DAY + i) }));
    shares.push({ owner_id: 'u-cait', viewer_email: 'aunt@example.com', invite_name: 'Auntie Jo', invited_at: iso(now - 2 * DAY), created_at: iso(now - 2 * DAY) });
    let t = now - 60 * DAY;
    const it = (owner_id, name, price, extra = {}) => ({
      id: uid(), owner_id, name, favourite: false, size: null, variant: null, versions: null, versions_mode: 'any', url: null, price, price_max: null, notes: null, kind: 'item',
      quantity: 1, created_at: iso((t += 3600e3)), removed_at: null, cleared_at: null, added_by: null, off_list_visible: true, ...extra,
    });
    const gc = (owner_id, name, notes) => it(owner_id, name, null, { kind: 'gift_card', notes });
    const promo = 'Usually promo codes — AF20 usually works';
    const items = {
      // Cait's real list
      c1: it('u-cait', 'Essie Gel Couture Nail Polish', 12, { versions: ['Model Clicks (dark burgundy purple)', 'Sheer Fantasy (sheer light pink)'], versions_mode: 'all' }),
      c2: it('u-cait', 'Tangle Teezer Detangler Brush', 21, { variant: 'Hypnotic Heather' }),
      c3: it('u-cait', 'Lush Sticky Dates Shower Gel', 13, { price_max: 28 }),
      c4: it('u-cait', 'Tree Hut Shea Sugar Scrub', 12, { notes: 'About $12' }),
      c5: it('u-cait', 'r.e.m. beauty Starlet Liquid Eyeshadow', 30, { versions: ['Fembot', 'Horoscope'], versions_mode: 'all' }),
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
      c20: it('u-cait', 'Coach Brooklyn 28 Shoulder Bag', 360, { versions: ['Brass / Maple', 'Brass / Merlot', 'Brass / Black'], versions_mode: 'any', favourite: true }),
      c21: it('u-cait', 'Birkenstock Boston', 205, { size: 'EU36', variant: 'Taupe suede', favourite: true }),
      c22: gc('u-cait', 'Amazon', 'For Kindle books'),
      c23: gc('u-cait', 'Nintendo', 'For games or the Online Membership'),
      c24: it('u-cait', 'Candle', 34, { added_by: 'u-step' }), // off-list from Stepmom — Cait never sees it
      // Sample family lists
      s1: it('u-sis', 'Wool hiking socks', 24.99, { size: 'M', quantity: 2, url: 'https://example.com/socks' }),
      s2: it('u-sis', 'Speckled ceramic mug', 18, { notes: 'The speckled one, not the white' }),
      s3: it('u-sis', 'Pottery class voucher', 85, { url: 'https://example.com/pottery', favourite: true }),
      s4: it('u-sis', 'The Overstory', 25, { variant: 'Paperback', removed_at: iso(now - DAY), removal_reason: 'received', got: [{ qty: 1, from: 'u-cait', at: iso(now - DAY) }] }), // Cait gave it early; Jenna said so
      s5: gc('u-sis', 'Indigo', 'Books, always books'),
      m1: it('u-mom', 'Garden gloves', 30, { removed_at: iso(now - 2 * DAY) }),
      m2: it('u-mom', 'Loose-leaf tea sampler', 40),
      m3: it('u-mom', 'Reading glasses chain', 28, { variant: 'Gold', removed_at: iso(now - DAY), removal_reason: 'unwanted' }), // Mom doesn't want it anymore (Cait bought it)
      t1: it('u-step', 'Salt Fat Acid Heat (cookbook)', 42),
      t2: it('u-step', 'Silk pillowcase', 65, { size: 'Queen', variant: 'Champagne', removed_at: iso(now - DAY), removal_reason: 'received', got: [{ qty: 1, from: 'other', at: iso(now - DAY) }] }), // Stepmom got it elsewhere: Cait's is a likely duplicate
      d1: it('u-dad', 'Cast iron skillet', 60),
      e1: it('m-ellie', 'Wooden train set', 45, { created_by: 'u-cait' }),
      e2: it('m-ellie', 'Picture books', 20, { quantity: 3, notes: 'Anything by Jon Klassen', created_by: 'u-cait' }),
      e3: it('m-ellie', 'Rain boots', 35, { size: 'Toddler 8', variant: 'Yellow', created_by: 'u-cait' }),
      y1: it('u-tyler', 'Merino base layer', 90, { size: 'L', created_by: 'u-cait' }),
      y2: it('u-tyler', 'Bike repair stand', 160, { created_by: 'u-cait', favourite: true }),
      y3: it('u-tyler', 'Hot sauce sampler', 35, { created_by: 'u-cait' }),
      y4: gc('u-tyler', 'Steam', 'For games'),
      // Added to Sister's list since Cait last looked -> "New"
      s6: it('u-sis', 'Linen apron', 48, { variant: 'Rust', created_at: iso(now - 2 * DAY) }),
      s7: it('u-sis', 'Houseplant (pothos)', 22, { created_at: iso(now - DAY) }),
    };
    const p = (item, buyer, qty, revealDays, amount = null, versions = null) => ({ item_id: items[item].id, buyer_id: buyer, qty, amount, versions, reveal_at: iso(now + revealDays * DAY), created_at: iso(now - DAY), removal_seen_at: null });
    const purchases = [
      p('c2', 'u-mom', 1, -1),        // revealed: in Cait's Received box
      p('c1', 'u-sis', 1, -5, null, ['Sheer Fantasy (sheer light pink)']), // revealed: 1 of 2 shades received
      p('c6', 'u-step', 1, 29),       // secret from Cait
      p('c5', 'u-mom', 1, 29, 30, ['Fembot']), // 1 of 2 shades, secret
      p('c22', 'u-sis', 1, 29, 50),   // gift card, secret
      p('c24', 'u-step', 1, 29),      // off-list
      p('s1', 'u-mom', 1, 29),
      p('s2', 'u-cait', 1, 29),
      p('s5', 'u-cait', 1, 29, 40),
      p('m1', 'u-cait', 1, 10),       // Mom removed it after Cait bought it -> flag
      p('t1', 'u-sis', 1, 60),
      p('t2', 'u-cait', 1, 20),
      p('m3', 'u-cait', 1, 20),
      p('s4', 'u-cait', 1, 20, 22),
      p('e1', 'u-mom', 1, 40),        // Mom bought from Ellie's list: Cait (who keeps it) sees it's bought
      p('y2', 'u-mom', 1, 29),        // Mom bought from Tyler's list: Cait sees it; Tyler doesn't
      p('y3', 'u-sis', 1, 29),
    ];
    // Cait last opened Sister's list 5 days ago
    const seen = [{ viewer_id: 'u-cait', owner_id: 'u-sis', seen_at: iso(now - 5 * DAY) }];
    return { users, shares, items: Object.values(items), purchases, seen, me: 'u-cait' };
  }

  let db;
  try { db = JSON.parse(localStorage.getItem(KEY)) || seed(); } catch { db = seed(); }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* preview only */ } };

  const fail = (m) => { throw new Error(m); };
  const me = () => db.me;
  const user = (id) => db.users.find((u) => u.id === id);
  const myEmail = () => user(me())?.email;
  // Managers ("keepers"): the creator of a managed list, its co-managers, or the helpers on a linked list
  // (a real person's own list that others help keep). The person the list is for is never a manager.
  // On a linked list, a new co-manager counts only once the person approves (pending: true until then).
  const keepers = (l) => (l?.managers || []).filter((m) => !m.pending);
  const isManager = (list) => { const l = user(list); return !!(l && list !== me() && (l.managed_by === me() || keepers(l).some((m) => m.email === myEmail()))); };
  const hasKeepers = (list) => { const l = user(list); return !!(l?.managed_by || keepers(l).length); };
  const managerIds = (list) => { const l = user(list); return [l.managed_by, ...keepers(l).map((m) => db.users.find((u) => u.email === m.email)?.id)].filter(Boolean); };
  const sharesTo = (owner, email) => db.shares.some((s) => s.owner_id === owner && s.viewer_email === email);
  const canView = (owner) => owner !== me() && !(user(owner)?.managed_by && user(owner).for_email === myEmail()) && (sharesTo(owner, myEmail()) || isManager(owner)
    || (hasKeepers(owner) && managerIds(owner).some((m) => m !== owner && sharesTo(m, myEmail()))));
  const seenAt = (owner) => (db.seen || []).find((x) => x.viewer_id === me() && x.owner_id === owner)?.seen_at || iso(Date.now() - 7 * DAY);
  const isNew = (i) => !i.added_by && i.created_at > seenAt(i.owner_id) && i.created_by !== me();
  // Link a managed list to the person's own account: their wishes move onto it, and everyone who kept
  // the list stays on as a helper. Holder rules now apply to the person (no purchases, never who).
  const transfer = (list, to) => {
    const l = user(list); const target = user(to);
    const helpers = [user(l.managed_by)?.email, ...keepers(l).map((m) => m.email)].filter((e) => e && e !== target.email);
    target.managers = [...(target.managers || [])];
    helpers.forEach((e) => { if (!target.managers.some((m) => m.email === e)) target.managers.push({ email: e }); });
    db.items.forEach((i) => { if (i.owner_id === list) i.owner_id = to; });
    (db.seen || []).forEach((x) => { if (x.owner_id === list) x.owner_id = to; });
    target.display_name ||= l.display_name;
    if (!target.birthday_month) { target.birthday_month = l.birthday_month; target.birthday_day = l.birthday_day; }
    if (!target.avatar_url && l.avatar_url) target.avatar_url = l.avatar_url;
    db.users = db.users.filter((u) => u.id !== list);
  };
  const keptByName = (p) => (p.managed_by ? user(p.managed_by)?.display_name
    : keepers(p).map((m) => db.users.find((u) => u.email === m.email)?.display_name).filter(Boolean)[0] || null);
  const item = (id) => db.items.find((i) => i.id === id);
  const now = () => Date.now();
  const sum = (arr) => arr.reduce((a, b) => a + b, 0);
  const purchasesOf = (itemId) => db.purchases.filter((p) => p.item_id === itemId);
  const active = (i) => !i.removed_at && !i.cleared_at;
  const byNewest = (a, b) => b.created_at.localeCompare(a.created_at);
  const cap = (i) => (i.versions ? (i.versions_mode === 'all' ? i.versions.length : 1) : i.quantity);
  // Gifts the person says they got ("I got it"), and whose purchase that settles.
  // A partial "I got it" lowers the wished-for quantity itself, so what's left is just the quantity.
  const left = (i) => cap(i);
  const delivered = (p) => (item(p.item_id)?.got || []).some((g) => g.from === p.buyer_id);
  const live = (itemId) => purchasesOf(itemId).filter((p) => !delivered(p));
  // What a buyer is told when the person removes something they'd bought. Never says who else gave it.
  const outcome = (p, i) => {
    if (delivered(p)) return 'delivered';
    if (i.removed_at) {
      if (i.removal_reason === 'unwanted') return 'unwanted';
      if (i.removal_reason === 'received') return (i.got || []).some((g) => g.from) ? 'elsewhere' : 'unsure';
      return 'removed';
    }
    if ((i.got || []).length && sum(live(i.id).map((x) => x.qty)) > left(i)) return 'partial_elsewhere';
    return null;
  };
  const lastChange = (i) => [i.removed_at, ...(i.got || []).map((g) => g.at)].filter(Boolean).sort().at(-1) || '';
  const versOf = (list) => { const v = [...new Set(list.flatMap((p) => p.versions || []))]; return v.length ? v : null; };

  const rpcs = {
    // Records that an invite was texted (the real function also rate-limits).
    claim_invite_send: ({ p_email, p_kind }) => {
      if (p_kind === 'share') { const sh = db.shares.find((x) => x.owner_id === me() && x.viewer_email === p_email); if (!sh) fail('Add them first'); sh.invited_at = iso(now()); }
      return [];
    },
    owner_list: () => db.items.filter((i) => i.owner_id === me() && !i.added_by && active(i)).sort(byNewest).map((i) => ({
      id: i.id, name: i.name, url: i.url, price: i.price, price_max: i.price_max, favourite: !!i.favourite, size: i.size, variant: i.variant,
      versions: i.versions || null, versions_mode: i.versions_mode || 'any', total_qty: left(i), kind: i.kind, notes: i.notes, quantity: i.quantity, created_at: i.created_at,
      received_qty: sum(live(i.id).filter((p) => Date.parse(p.reveal_at) <= now()).map((p) => p.qty)),
      received_versions: versOf(live(i.id).filter((p) => Date.parse(p.reveal_at) <= now())),
      received_seen: i.received_seen || 0,
    })),
    viewer_list: ({ p_owner }) => {
      if (p_owner === me() || !canView(p_owner)) fail("You don't have access to this list");
      return db.items.filter((i) => i.owner_id === p_owner && active(i) && (!i.added_by || i.added_by === me() || i.off_list_visible))
        .sort(byNewest).map((i) => {
          const mine = live(i.id).find((p) => p.buyer_id === me());
          return { id: i.id, name: i.name, url: i.url, price: i.price, price_max: i.price_max, favourite: !!i.favourite, size: i.size, variant: i.variant,
            versions: i.versions || null, versions_mode: i.versions_mode || 'any', total_qty: left(i), taken_versions: versOf(live(i.id)), my_versions: mine?.versions || null,
            kind: i.kind, notes: i.notes, quantity: i.quantity, created_at: i.created_at,
            purchased_qty: sum(live(i.id).map((p) => p.qty)), my_qty: mine?.qty || 0, my_reveal_at: mine?.reveal_at || null, my_amount: mine?.amount ?? null, off_list: !!i.added_by, is_new: isNew(i) };
        });
    },
    shared_with_me: () => db.users.filter((p) => p.id !== me() && canView(p.id))
      .map((p) => {
        const live = db.items.filter((i) => i.owner_id === p.id && !i.added_by && active(i));
        return { owner_id: p.id, display_name: p.display_name, email: p.email, birthday_month: p.birthday_month, birthday_day: p.birthday_day,
          item_count: live.length, new_count: live.filter(isNew).length, managed: !!p.managed_by, i_manage: isManager(p.id),
          linked: !p.managed_by && keepers(p).length > 0, direct: sharesTo(p.id, myEmail()),
          managed_by_name: keptByName(p), shared_back: !!p.email && (sharesTo(me(), p.email) || keepers(user(me())).some((m) => m.email === p.email)), share_back_dismissed: (db.dismissed || []).some((d) => d.user === me() && d.owner === p.id),
          hidden: (db.hidden || []).some((d) => d.user === me() && d.owner === p.id), avatar_url: p.avatar_url || null };
      })
      .sort((a, b) => (a.display_name || a.email).localeCompare(b.display_name || b.email)),
    my_shares: () => db.shares.filter((s) => s.owner_id === me()).map((s) => {
      const u = db.users.find((x) => x.email === s.viewer_email);
      return { viewer_email: s.viewer_email, display_name: u?.display_name || null, joined: !!u, invite_name: s.invite_name || null,
        invited_at: s.invited_at || null, shares_with_me: !!u && sharesTo(u.id, myEmail()), avatar_url: u?.avatar_url || null };
    }),
    hide_list: ({ p_owner, p_hidden }) => {
      db.hidden = (db.hidden || []).filter((d) => !(d.user === me() && d.owner === p_owner));
      if (p_hidden) db.hidden.push({ user: me(), owner: p_owner });
    },
    dismiss_share_back: ({ p_owner }) => { db.dismissed ||= []; if (!db.dismissed.some((d) => d.user === me() && d.owner === p_owner)) db.dismissed.push({ user: me(), owner: p_owner }); },
    mark_seen: ({ p_owner }) => {
      db.seen ||= [];
      const row = db.seen.find((x) => x.viewer_id === me() && x.owner_id === p_owner);
      if (row) row.seen_at = iso(now()); else db.seen.push({ viewer_id: me(), owner_id: p_owner, seen_at: iso(now()) });
    },
    suggested_name: () => db.shares.find((s) => s.viewer_email === myEmail() && s.invite_name)?.invite_name || null,
    create_managed_list: ({ p_name, p_month, p_day }) => {
      if (!p_name?.trim()) fail('Add their name');
      const id = 'm-' + uid();
      db.users.push({ id, email: null, display_name: p_name.trim(), birthday_month: p_month, birthday_day: p_day, managed_by: me(), managers: [], claim_email: null });
      return id;
    },
    update_managed_list: ({ p_list, p_name, p_month, p_day }) => {
      if (!isManager(p_list) || !user(p_list).managed_by) fail("You don't manage this list");
      Object.assign(user(p_list), { display_name: p_name.trim(), birthday_month: p_month, birthday_day: p_day });
    },
    delete_managed_list: ({ p_list }) => {
      if (user(p_list)?.managed_by !== me()) fail('Only the person who created this list can delete it');
      const ids = new Set(db.items.filter((i) => i.owner_id === p_list).map((i) => i.id));
      db.items = db.items.filter((i) => !ids.has(i.id)); db.purchases = db.purchases.filter((p) => !ids.has(p.item_id));
      db.users = db.users.filter((u) => u.id !== p_list);
    },
    add_manager: ({ p_list, p_email }) => {
      const l = user(p_list);
      if (l?.managed_by ? l.managed_by !== me() : !isManager(p_list)) fail('Only the person who created this list can add co-managers');
      if (p_email === myEmail()) fail('You already manage it');
      if (l.email && p_email === l.email) fail(`That's ${l.display_name} — it's already their list`);
      if (l.claim_email && p_email === l.claim_email) fail(`That's who the list is for — they can add wishes once they sign in`);
      l.managers ||= [];
      if (!l.managers.some((m) => m.email === p_email)) l.managers.push(l.managed_by ? { email: p_email } : { email: p_email, pending: true, added_by: me() });
    },
    remove_manager: ({ p_list, p_email }) => {
      const l = user(p_list);
      const self = p_email === myEmail();
      // Managed list: its creator decides. Linked list: the person whose list it is decides; anyone can step away themselves.
      if (l?.managed_by ? (l.managed_by !== me() && !self) : !(p_list === me() || (self && isManager(p_list))
        || (() => { const m = l.managers.find((x) => x.email === p_email); return !!(m?.pending && m.added_by === me()); })())) fail("It's their list — only they can remove a co-manager");
      l.managers = l.managers.filter((m) => m.email !== p_email);
    },
    managed_list_info: ({ p_list }) => {
      if (!isManager(p_list)) fail("You don't manage this list");
      const l = user(p_list);
      const mgr = (m) => { const u = db.users.find((x) => x.email === m.email); return { email: m.email, name: u?.display_name || null, joined: !!u, pending: !!m.pending }; };
      return [{ list_id: l.id, display_name: l.display_name, birthday_month: l.birthday_month, birthday_day: l.birthday_day,
        linked_email: l.managed_by ? null : l.email, for_email: l.for_email || null, link_state: l.link_state || null,
        i_created: l.managed_by ? l.managed_by === me() : true,
        creator_name: l.managed_by ? user(l.managed_by)?.display_name : null, claim_email: l.claim_email || null, avatar_url: l.avatar_url || null,
        managers: (l.managers || []).map(mgr) }];
    },
    // Who helps keep my own list (shown on my Wishlist).
    my_keepers: () => keepers(user(me())).map((m) => { const u = db.users.find((x) => x.email === m.email); return { email: m.email, name: u?.display_name || null, avatar_url: u?.avatar_url || null }; }),
    // Things waiting on me: a list someone keeps for me that they'd like to link, or a new co-manager for my list.
    my_requests: () => {
      const nm = (id) => user(id)?.display_name || user(id)?.email;
      const links = db.users.filter((l) => l.managed_by && l.for_email === myEmail() && l.link_state === 'pending').map((l) => ({
        kind: 'link', list_id: l.id, from_name: nm(l.managed_by), item_count: db.items.filter((i) => i.owner_id === l.id && !i.added_by && active(i)).length }));
      const helpers = (user(me())?.managers || []).filter((m) => m.pending).map((m) => ({
        kind: 'helper', email: m.email, name: db.users.find((u) => u.email === m.email)?.display_name || m.email, from_name: nm(m.added_by) }));
      return [...links, ...helpers];
    },
    answer_request: ({ p_kind, p_list, p_email, p_accept }) => {
      if (p_kind === 'link') {
        const l = user(p_list);
        if (!l?.managed_by || l.for_email !== myEmail() || l.link_state !== 'pending') fail('That request is no longer open');
        if (p_accept) { transfer(p_list, me()); return 'linked'; }
        l.link_state = 'declined'; return 'declined';   // stays theirs, still hidden from me
      }
      const u = user(me()); const m = (u.managers || []).find((x) => x.email === p_email && x.pending);
      if (!m) fail('That request is no longer open');
      if (p_accept) delete m.pending; else u.managers = u.managers.filter((x) => x !== m);
      return p_accept ? 'accepted' : 'declined';
    },
    link_list: ({ p_list, p_email }) => {
      const l = user(p_list); if (l?.managed_by !== me()) fail('Only the person who created this list can link it');
      if (!p_email) { l.for_email = null; l.link_state = null; return 'cancelled'; }
      if (p_email === myEmail() || l.managers.some((m) => m.email === p_email)) fail("That's one of the list's managers — enter the email of the person it's for");
      // Nothing moves until they accept. From now on they can't see this list as a shopper.
      l.for_email = p_email; l.link_state = 'pending';
      return db.users.some((x) => x.email === p_email) ? 'asked' : 'invited';
    },
    buy_item: ({ p_item, p_qty, p_reveal, p_amount, p_versions }) => {
      const i = item(p_item);
      if (!i || !active(i)) fail('This item is no longer on the list');
      if (i.owner_id === me()) fail("You can't buy from your own list");
      if (i.added_by && i.added_by !== me()) fail('Someone already got this as an off-list gift');
      if (!canView(i.owner_id)) fail("You don't have access to this list");
      const gift = i.kind === 'gift_card';
      let qty = gift ? 1 : p_qty;
      let versions = null;
      if (!gift && i.versions) {
        versions = [...new Set(p_versions || [])];
        if (!versions.length) fail('Pick which one you got');
        if (!versions.every((v) => i.versions.includes(v))) fail("That version isn't on the list");
        const taken = versOf(purchasesOf(i.id).filter((p) => p.buyer_id !== me())) || [];
        if (i.versions_mode === 'any') { if (versions.length !== 1) fail('Pick just one'); if (taken.length) fail('Someone already got this'); }
        else if (versions.some((v) => taken.includes(v))) fail(`Someone already got ${versions.filter((v) => taken.includes(v)).join(', ')}`);
        qty = versions.length;
      }
      if (!(qty >= 1)) fail('Quantity must be at least 1');
      if (!gift && !i.versions) {
        const others = sum(live(i.id).filter((p) => p.buyer_id !== me()).map((p) => p.qty));
        if (others + qty > left(i)) fail(`Only ${Math.max(left(i) - others, 0)} left to buy`);
      }
      const amount = p_amount ?? null;
      const mine = live(i.id).find((p) => p.buyer_id === me());
      if (mine) Object.assign(mine, { qty, reveal_at: p_reveal, amount, versions });
      else db.purchases.push({ item_id: i.id, buyer_id: me(), qty, amount, versions, reveal_at: p_reveal, created_at: iso(now()), removal_seen_at: null });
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
        qty: p.qty, amount: p.amount ?? null, kind: i.kind, versions: p.versions || null, reveal_at: p.reveal_at, item_removed: !!i.removed_at, item_cleared: !!i.cleared_at, off_list: !!i.added_by,
        outcome: outcome(p, i), still_wanted: left(i), removal_seen: !!p.removal_seen_at && p.removal_seen_at >= lastChange(i) };
    }).sort((a, b) => a.reveal_at.localeCompare(b.reveal_at)),
    ack_received: ({ p_item }) => {
      const i = item(p_item);
      if (!i || i.owner_id !== me() || i.added_by) fail('Item not found');
      i.received_seen = sum(live(i.id).filter((p) => Date.parse(p.reveal_at) <= now()).map((p) => p.qty));
    },
    ack_removed: ({ p_item }) => { db.purchases.filter((p) => p.item_id === p_item && p.buyer_id === me()).forEach((p) => (p.removal_seen_at = iso(now()))); },
    remove_item: ({ p_item, p_reason, p_from, p_qty }) => {
      const i = item(p_item);
      if (!i || (i.owner_id !== me() && !isManager(i.owner_id)) || i.added_by || i.removed_at) fail('Item not found');
      if (p_reason && !['received', 'unwanted'].includes(p_reason)) fail('Pick a reason');
      const from = p_from || null;
      if (from && !['self', 'other'].includes(from) && !rpcs.list_givers({ p_list: i.owner_id }).some((g) => g.id === from)) fail('Pick who gave it');
      if (p_reason === 'received') {
        const all = left(i);
        const qty = i.versions || i.kind === 'gift_card' ? all : Math.min(Math.max(Number(p_qty) || all, 1), all);
        (i.got ||= []).push({ qty, from, at: iso(now()) });
        if (qty < all) { i.quantity -= qty; return 'partial'; } // the rest stays on the list
      }
      i.removed_at = iso(now()); i.removal_reason = p_reason || null;
      return 'removed';
    },
    // Who could have given something on this list: everyone who can see it (shown alike, so it hints at nothing).
    list_givers: ({ p_list }) => {
      if (p_list !== me() && !isManager(p_list)) fail("You don't have access to this list");
      const was = db.me;
      try {
        return db.users.filter((u) => !u.managed_by && u.id !== p_list && (db.me = u.id, canView(p_list)))
          .map((u) => ({ id: u.id, name: u.display_name || u.email, avatar_url: u.avatar_url || null }))
          .sort((a, b) => a.name.localeCompare(b.name));
      } finally { db.me = was; }
    },
    clear_received: ({ p_item }) => {
      const i = item(p_item);
      const mgr = i && i.owner_id !== me() && isManager(i.owner_id);
      if (!i || (i.owner_id !== me() && !mgr) || i.added_by || !active(i) || i.kind === 'gift_card') fail('Item not found');
      // On a linked list the person clears gifts themselves after the reveal; a helper clearing early would give it away.
      if (mgr && !user(i.owner_id).managed_by) fail('Item not found');
      const got = sum(live(i.id).filter((p) => mgr || Date.parse(p.reveal_at) <= now()).map((p) => p.qty));
      if (got < left(i)) fail("This item hasn't been fully received yet");
      i.cleared_at = iso(now());
    },
  };

  let authCb = () => {};
  const session = () => (db.me ? { user: { id: db.me, email: user(db.me).email, user_metadata: { password_set: !!user(db.me).password } } } : null);
  const wait = () => new Promise((r) => setTimeout(r, 120));

  window.__WISHLIST_MOCK__ = {
    async session() { return session(); },
    onAuth(cb) { authCb = cb; },
    async signIn(email, password) {
      await wait();
      const u = db.users.find((x) => x.email === email);
      if (!u || !u.password || u.password !== password) fail('Invalid login credentials');
      db.me = u.id; save(); renderBar(); authCb(session());
    },
    async signUp(email, password) {
      await wait();
      if (db.users.some((x) => x.email === email)) fail('User already registered');
      if (password.length < 6) fail('Password should be at least 6 characters.');
      const u = { id: 'u-' + uid(), email, password, display_name: null, birthday_month: null, birthday_day: null }; db.users.push(u);
      db.me = u.id; save(); renderBar(); authCb(session());
    },
    async setPassword(password) { await wait(); user(me()).password = password; save(); authCb(session()); },
    async signOut() { db.me = null; save(); renderBar(); authCb(null); },
    async rpc(fn, args) { await wait(); const r = rpcs[fn](args || {}); save(); return structuredClone(r ?? null); },
    async myProfile(id) { return { ...user(id) }; },
    async updateProfile(id, f) { Object.assign(user(id), f); save(); renderBar(); },
    async addItem(f) {
      if (f.owner_id && f.owner_id !== me() && !isManager(f.owner_id)) fail('new row violates row-level security policy');
      db.items.push({ id: uid(), owner_id: me(), created_by: me(), created_at: iso(now()), removed_at: null, cleared_at: null, added_by: null, off_list_visible: true, kind: 'item', favourite: false, size: null, variant: null, versions: null, versions_mode: 'any', notes: null, url: null, price: null, price_max: null, ...f });
      save();
    },
    async updateItem(id, f) {
      const i = item(id); if (!i || (i.owner_id !== me() && !isManager(i.owner_id)) || i.added_by) fail('Item not found');
      // Same as the database trigger: renaming colours in place carries purchases over
      if (f.versions && i.versions && f.versions.length === i.versions.length) {
        purchasesOf(i.id).forEach((p) => { if (p.versions) p.versions = p.versions.map((v) => { const k = i.versions.indexOf(v); return k >= 0 ? f.versions[k] : v; }); });
      }
      Object.assign(i, f); save();
    },
    async setAvatar(profileId, blob) {
      if (profileId !== me() && !(isManager(profileId) && user(profileId).managed_by)) fail("You can't change this photo");
      const url = blob ? await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); }) : null;
      user(profileId).avatar_url = url; save(); return url;
    },
    async addShare(email, name = null) {
      if (email === myEmail()) fail("That's you");
      if (db.shares.some((s) => s.owner_id === me() && s.viewer_email === email)) fail('Already shared with that email');
      db.shares.push({ owner_id: me(), viewer_email: email, invite_name: name || null, created_at: iso(now()) }); save();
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
        <select id="pv-who">${db.users.filter((u) => !u.managed_by).map((u) => `<option value="${u.id}" ${u.id === db.me ? 'selected' : ''}>${(u.display_name || u.email).replace(/</g, '&lt;')}</option>`).join('')}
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
