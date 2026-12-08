// Replays the app's real data-layer code (copied out of docs/app.js at runtime) through the
// official Supabase client. Each HTTP request the client makes is translated into the SQL
// PostgREST would run and executed against a local Postgres as the signed-in user, so wrong
// function names, argument names or column permissions fail here the same way they would live.
//
// Usage: node tests/test_api_calls.mjs <pg-socket-dir> <port>   (needs @supabase/supabase-js)
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const [, , HOST, PORT] = process.argv;
const ROOT = new URL('..', import.meta.url).pathname;
const require = createRequire(process.env.SUPABASE_JS_FROM || import.meta.url);
const { createClient } = require('@supabase/supabase-js');

const psql = (db, sql, role = null, uid = null) => {
  const pre = role ? `set role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false) \\gset\n` : '';
  return execFileSync('psql', ['-h', HOST, '-p', PORT, '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1', '-qtAX'],
    { input: pre + sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
};

// Fresh database with the Supabase stub + schema
psql('postgres', 'drop database if exists apitest; create database apitest;');
psql('apitest', readFileSync(ROOT + 'tests/supabase_stub.sql', 'utf8'));
if (process.env.SCHEMA_MODE === 'upgrade') {
  psql('apitest', readFileSync(ROOT + 'tests/fixtures/schema_v1_live.sql', 'utf8'));
  for (const f of ['002_versions.sql', '003_received_and_renames.sql', '004_people_managed_new.sql', '005_hide_and_no_thanks.sql', '006_linked_lists.sql', '007_removal_reasons.sql']) psql('apitest', readFileSync(ROOT + 'supabase/migrations/' + f, 'utf8'));
} else psql('apitest', readFileSync(ROOT + 'supabase/schema.sql', 'utf8'));
console.log(`Schema: ${process.env.SCHEMA_MODE || 'fresh'}`);
const mk = (email) => psql('apitest', `insert into auth.users(email) values ('${email}') returning id;`);
const U = { cait: mk('cait@example.com'), sis: mk('sister@example.com'), ty: mk('tyler@example.com') };

const lit = (v) => (v === null || v === undefined ? 'null'
  : Array.isArray(v) ? `ARRAY[${v.map(lit).join(', ')}]::text[]`   // PostgREST turns JSON arrays into Postgres arrays
  : typeof v === 'number' || typeof v === 'boolean' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const filters = (qs) => [...qs.entries()].filter(([k]) => !['select', 'columns'].includes(k))
  .map(([k, v]) => `${k} = ${lit(v.replace(/^eq\./, ''))}`).join(' and ');

// Translate one PostgREST request into SQL and run it as the current user.
function handle(method, url, body, uid) {
  const u = new URL(url);
  const path = u.pathname.replace(/^\/rest\/v1\//, '');
  const run = (sql) => psql('apitest', sql, 'authenticated', uid);
  if (path.startsWith('rpc/')) {
    const fn = path.slice(4);
    const args = Object.entries(body || {}).map(([k, v]) => `${k} => ${lit(v)}`).join(', ');
    const isSet = psql('apitest', `select proretset or prorettype = 'record'::regtype from pg_proc where proname = '${fn}' and pronamespace = 'public'::regnamespace`) === 't';
    const isVoid = psql('apitest', `select prorettype = 'void'::regtype from pg_proc where proname = '${fn}' and pronamespace = 'public'::regnamespace`) === 't';
    if (isSet) return JSON.parse(run(`select coalesce(json_agg(t), '[]') from public.${fn}(${args}) t;`) || '[]');
    if (isVoid) { run(`select public.${fn}(${args});`); return null; }
    return JSON.parse(run(`select to_json(public.${fn}(${args}));`) || 'null');
  }
  const where = filters(u.searchParams);
  if (method === 'GET') return JSON.parse(run(`select coalesce(json_agg(t), '[]') from (select * from public.${path}${where ? ` where ${where}` : ''}) t;`) || '[]');
  if (method === 'POST') { const cols = Object.keys(body); run(`insert into public.${path} (${cols.join(', ')}) values (${cols.map((c) => lit(body[c])).join(', ')});`); return null; }
  if (method === 'PATCH') { run(`update public.${path} set ${Object.entries(body).map(([c, v]) => `${c} = ${lit(v)}`).join(', ')} where ${where};`); return null; }
  if (method === 'DELETE') { run(`delete from public.${path} where ${where};`); return null; }
  throw new Error(`unhandled ${method} ${path}`);
}

// The send-invite Edge Function, run in Node with a pretend Brevo.
const fnSrc = readFileSync(ROOT + 'supabase/functions/send-invite/index.ts', 'utf8');
const fnPath = '/tmp/send-invite-test.mjs';
(await import('node:fs')).writeFileSync(fnPath, fnSrc);
const { handle: inviteFn } = await import(fnPath + '?t=' + Date.now());
const ENV = { SUPABASE_URL: 'https://test.supabase.co', SUPABASE_ANON_KEY: 'test-key', BREVO_API_KEY: 'xkeysib-test', INVITE_FROM_EMAIL: 'wrapped@example.com', APP_URL: 'https://cait.github.io/wrapped/' };
const outbox = [];

function clientFor(uid) {
  const fetch = async (url, init = {}) => {
    if (String(url).includes('/functions/v1/send-invite')) {
      const req = new Request(String(url), { method: init.method || 'POST', headers: init.headers, body: init.body });
      return inviteFn(req, ENV, async (u, i) => {
        if (u.startsWith('https://api.brevo.com/')) { outbox.push({ headers: i.headers, ...JSON.parse(i.body) }); return new Response('{"messageId":"x"}', { status: 201 }); }
        return fetch(u, i);   // the function's database call, as this same signed-in person
      });
    }
    if (String(url).includes('/storage/v1/object/')) return new Response(JSON.stringify({ Key: 'avatars/x' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    try {
      const body = init.body ? JSON.parse(init.body) : null;
      let data = handle(init.method || 'GET', String(url), body, uid);
      const accept = new Headers(init.headers).get('Accept') || '';
      if (accept.includes('vnd.pgrst.object') && Array.isArray(data)) data = data[0] ?? null;
      return new Response(data === null ? null : JSON.stringify(data), { status: data === null ? 204 : 200, headers: { 'Content-Type': 'application/json' } });
    } catch (e) {
      const msg = (e.stderr || e.message || '').toString().split('\n').find((l) => l.includes('ERROR')) || String(e);
      return new Response(JSON.stringify({ message: msg.replace(/^.*ERROR:\s*/, ''), code: 'P0001' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
  };
  const sb = createClient('https://test.supabase.co', 'test-key', { global: { fetch }, auth: { persistSession: false } });
  // The app's real data layer, copied out of docs/app.js
  const src = readFileSync(ROOT + 'docs/app.js', 'utf8');
  const block = src.slice(src.indexOf('  const ok = ({ data, error })'), src.indexOf('\n  };\n}', src.indexOf('  api = {')) + 5);
  return new Function('sb', `${block.replace('api = {', 'return {')}`)(sb);
}

let pass = 0, fail = 0;
const check = (label, cond) => { cond ? pass++ : fail++; console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}`); };
const tryIt = async (label, fn) => { try { const r = await fn(); check(label, true); return r; } catch (e) { check(`${label} — ${e.message}`, false); return null; } };

const cait = clientFor(U.cait);
const sis = clientFor(U.sis);
const future = new Date(Date.now() + 30 * 864e5).toISOString();

console.log('Profile + sharing');
await tryIt('myProfile (select … single)', () => cait.myProfile(U.cait));
await tryIt('updateProfile name + birthday', () => cait.updateProfile(U.cait, { display_name: 'Cait', birthday_month: 4, birthday_day: 9 }));
await tryIt('updateProfile (sister)', () => sis.updateProfile(U.sis, { display_name: 'Sister', birthday_month: null, birthday_day: null }));
await tryIt('addShare', () => sis.addShare('cait@example.com'));
await tryIt('addShare back', () => cait.addShare('sister@example.com'));
await tryIt('addShare pending invite', () => sis.addShare('friend@example.com'));
const shares = await tryIt('rpc my_shares', () => sis.rpc('my_shares'));
check('my_shares returns 2 rows', shares?.length === 2);
await tryIt('removeShare', () => sis.removeShare(U.sis, 'friend@example.com'));
const people = await tryIt('rpc shared_with_me', () => cait.rpc('shared_with_me'));
check('Cait sees Sister', people?.[0]?.display_name === 'Sister');

console.log('Wishlist (the exact objects the item form produces)');
await tryIt('addItem: full item', () => sis.addItem({ kind: 'item', name: 'Wool sweater', notes: 'AF20 works', favourite: true, size: 'L', variant: 'Dark Coffee Stripe', url: 'https://example.com/s', price: 99, price_max: null, quantity: 1 }));
await tryIt('addItem: price range', () => sis.addItem({ kind: 'item', name: 'Shower gel', notes: null, favourite: false, size: null, variant: null, url: null, price: 13, price_max: 28, quantity: 2 }));
await tryIt('addItem: two colours, want both', () => sis.addItem({ kind: 'item', name: 'Nail polish', notes: null, favourite: false, size: null, variant: null, versions: ['Model Clicks', 'Sheer Fantasy'], versions_mode: 'all', url: null, price: 12, price_max: null, quantity: 1 }));
await tryIt('addItem: three colours, any one', () => sis.addItem({ kind: 'item', name: 'Shoulder bag', notes: null, favourite: true, size: null, variant: null, versions: ['Maple', 'Merlot', 'Black'], versions_mode: 'any', url: null, price: 360, price_max: null, quantity: 1 }));
await tryIt('addItem: gift card', () => sis.addItem({ kind: 'gift_card', name: 'Amazon', notes: 'Kindle books', favourite: false, size: null, variant: null, url: null, price: null, price_max: null, quantity: 1 }));
const mine = await tryIt('rpc owner_list', () => sis.rpc('owner_list'));
check('owner_list has all fields the UI reads', mine && ['kind', 'name', 'size', 'variant', 'versions', 'versions_mode', 'total_qty', 'url', 'price', 'price_max', 'notes', 'quantity', 'favourite', 'received_qty', 'received_versions', 'received_seen'].every((k) => k in mine[0]));
const polish = mine?.find((i) => i.name === 'Nail polish');
const bag = mine?.find((i) => i.name === 'Shoulder bag');
check('versions saved with their mode', polish?.versions?.length === 2 && polish.versions_mode === 'all' && polish.total_qty === 2 && bag?.total_qty === 1);
const sweater = mine?.find((i) => i.name === 'Wool sweater');
const gel = mine?.find((i) => i.name === 'Shower gel');
const card = mine?.find((i) => i.kind === 'gift_card');
await tryIt('updateItem: full edit', () => sis.updateItem(gel.id, { kind: 'item', name: 'Lush Sticky Dates Shower Gel', notes: null, favourite: false, size: null, variant: null, url: null, price: 13, price_max: 28, quantity: 2 }));
await tryIt('updateItem: star toggle', () => sis.updateItem(gel.id, { favourite: true }));

console.log('Buying (exact rpc argument names)');
const list = await tryIt('rpc viewer_list', () => cait.rpc('viewer_list', { p_owner: U.sis }));
check('viewer_list has all fields the UI reads', list && ['kind', 'size', 'variant', 'versions', 'versions_mode', 'total_qty', 'taken_versions', 'my_versions', 'price_max', 'favourite', 'purchased_qty', 'my_qty', 'my_reveal_at', 'my_amount', 'off_list'].every((k) => k in list[0]));
await tryIt('rpc buy_item one of two colours', () => cait.rpc('buy_item', { p_item: polish.id, p_qty: 1, p_reveal: future, p_amount: null, p_versions: ['Sheer Fantasy'] }));
await tryIt('rpc buy_item any-one version', () => cait.rpc('buy_item', { p_item: bag.id, p_qty: 1, p_reveal: future, p_amount: 340, p_versions: ['Merlot'] }));
const after = await tryIt('viewer_list after version buys', () => cait.rpc('viewer_list', { p_owner: U.sis }));
check('my versions come back', after?.find((i) => i.id === polish.id)?.my_versions?.[0] === 'Sheer Fantasy' && after?.find((i) => i.id === bag.id)?.my_versions?.[0] === 'Merlot');
await tryIt('rpc buy_item with price paid', () => cait.rpc('buy_item', { p_item: sweater.id, p_qty: 1, p_reveal: future, p_amount: 79.2 }));
await tryIt('rpc buy_item, blank price', () => cait.rpc('buy_item', { p_item: gel.id, p_qty: 2, p_reveal: future, p_amount: null }));
await tryIt('rpc buy_item gift card', () => cait.rpc('buy_item', { p_item: card.id, p_qty: 1, p_reveal: future, p_amount: 50 }));
await tryIt('rpc add_off_list_gift', () => cait.rpc('add_off_list_gift', { p_owner: U.sis, p_name: 'Candle', p_url: null, p_price: 34, p_qty: 1, p_reveal: future, p_visible: true }));
const gifts = await tryIt('rpc my_purchases', () => cait.rpc('my_purchases'));
check('my_purchases has amount + kind', gifts?.some((g) => Number(g.amount) === 79.2) && gifts?.some((g) => g.kind === 'gift_card'));
let err = null; try { await sis.rpc('buy_item', { p_item: gel.id, p_qty: 1, p_reveal: future, p_amount: null }); } catch (e) { err = e.message; }
check(`friendly error comes through ("${err}")`, /own list/.test(err || ''));

console.log('Editing, removing, clearing');
await tryIt('rpc unbuy_item (uncheck)', () => cait.rpc('unbuy_item', { p_item: gel.id }));
await tryIt('rpc remove_item', () => sis.rpc('remove_item', { p_item: sweater.id }));
await tryIt('rpc ack_removed', () => cait.rpc('ack_removed', { p_item: sweater.id }));
const givers = await tryIt('rpc list_givers', () => sis.rpc('list_givers', { p_list: U.sis }));
check('list_givers returns people who can see the list', givers?.some((g) => g.id === U.cait && g.name));
const removed = await tryIt('rpc remove_item with reason + giver', () => sis.rpc('remove_item', { p_item: bag.id, p_reason: 'received', p_from: U.cait, p_qty: null }));
check('remove_item answers removed', removed === 'removed');
const told = await tryIt('my_purchases after "got it from you"', () => cait.rpc('my_purchases'));
check('buyer sees it was received from them', told?.find((g) => g.item_id === bag.id)?.outcome === 'delivered');
await tryIt('rpc ack_received', () => sis.rpc('ack_received', { p_item: polish.id }));
await tryIt('updateItem: rename colours in place', () => sis.updateItem(polish.id, { versions: ['Model Clicks (dark)', 'Sheer Fantasy (pink)'] }));
err = null; try { await sis.rpc('clear_received', { p_item: card.id }); } catch (e) { err = e.message; }
check('rpc clear_received reaches the function (refuses gift card)', /not found/i.test(err || ''));
const holder = await tryIt('owner_list after everything', () => sis.rpc('owner_list'));
check('holder still sees nothing bought (reveal is in the future)', holder?.every((i) => i.received_qty === 0));

console.log('People hub, invites, photos (exact calls the app makes)');
await tryIt('addShare with a name', () => cait.addShare('aunt@example.com', 'Auntie Jo'));
const ms = await tryIt('rpc my_shares (new fields)', () => cait.rpc('my_shares'));
check('my_shares has invite_name, shares_with_me, avatar_url', ms && ['invite_name', 'invited_at', 'shares_with_me', 'avatar_url'].every((k) => k in ms[0]));
await tryIt('sendInvite (Edge Function → database check → Brevo)', () => cait.sendInvite('aunt@example.com'));
const mail = outbox.at(-1);
check('email: to, subject, sender, reply-to', mail?.to?.[0]?.email === 'aunt@example.com' && mail.to[0].name === 'Auntie Jo'
  && mail.subject === 'Cait added you on Wrapped' && mail.sender.email === 'wrapped@example.com' && mail.replyTo?.email === 'cait@example.com');
check('email link comes from APP_URL', mail?.htmlContent.includes('https://cait.github.io/wrapped/') && mail.headers['api-key'] === 'xkeysib-test');
err = null; try { await cait.sendInvite('aunt@example.com'); } catch (e) { err = e.message; }
check(`resend straight away is refused ("${err}")`, /already sent/.test(err || ''));
err = null; try { await cait.sendInvite('stranger@example.com'); } catch (e) { err = e.message; }
check(`can't email someone you haven't added ("${err}")`, /Add them first/.test(err || ''));
check('no email went out for refused invites', outbox.length === 1);
const swm = await tryIt('rpc shared_with_me (new fields)', () => cait.rpc('shared_with_me'));
check('shared_with_me has new_count, managed, i_manage, shared_back, avatar_url', swm && ['new_count', 'managed', 'i_manage', 'managed_by_name', 'shared_back', 'avatar_url'].every((k) => k in swm[0]));
await tryIt('rpc mark_seen', () => cait.rpc('mark_seen', { p_owner: U.sis }));
await tryIt('rpc dismiss_share_back', () => cait.rpc('dismiss_share_back', { p_owner: U.sis }));
await tryIt('rpc hide_list', () => cait.rpc('hide_list', { p_owner: U.sis, p_hidden: true }));
const hid = await tryIt('shared_with_me has hidden + share_back_dismissed', () => cait.rpc('shared_with_me'));
check('hidden flags come back', hid?.[0]?.hidden === true && hid[0].share_back_dismissed === true);
await tryIt('rpc hide_list (show again)', () => cait.rpc('hide_list', { p_owner: U.sis, p_hidden: false }));
await tryIt('rpc suggested_name', () => sis.rpc('suggested_name'));
const url = await tryIt('setAvatar (upload + save)', () => cait.setAvatar(U.cait, new Blob(['x'], { type: 'image/jpeg' })));
check('photo URL is the public Storage URL', url === `https://test.supabase.co/storage/v1/object/public/avatars/${U.cait}/` + url?.split('/').pop());
await tryIt('setAvatar null (remove)', () => cait.setAvatar(U.cait, null));

console.log('Lists you keep for someone else');
const kid = await tryIt('rpc create_managed_list', () => cait.rpc('create_managed_list', { p_name: 'Ellie', p_month: 3, p_day: 14 }));
await tryIt('addItem onto the kept list', () => cait.addItem({ kind: 'item', name: 'Train set', notes: null, favourite: false, size: null, variant: null, versions: null, versions_mode: 'any', url: null, price: 45, price_max: null, quantity: 1, owner_id: kid }));
const kl = await tryIt('rpc viewer_list on it (is_new field)', () => cait.rpc('viewer_list', { p_owner: kid }));
check('kept list item comes back, not new to its maker', kl?.[0]?.name === 'Train set' && kl[0].is_new === false);
await tryIt('updateItem on the kept list', () => cait.updateItem(kl[0].id, { price: 50 }));
await tryIt('rpc update_managed_list', () => cait.rpc('update_managed_list', { p_list: kid, p_name: 'Ellie B', p_month: 3, p_day: 14 }));
await tryIt('rpc add_manager', () => cait.rpc('add_manager', { p_list: kid, p_email: 'sister@example.com' }));
await tryIt('sendInvite manager', () => cait.sendInvite('sister@example.com', 'manager', kid));
check('co-manager email subject', /help keep Ellie B's wishlist/.test(outbox.at(-1)?.subject || ''));
const info = await tryIt('rpc managed_list_info', () => cait.rpc('managed_list_info', { p_list: kid }));
check('managed_list_info has what the sheet reads', info && ['list_id', 'display_name', 'i_created', 'creator_name', 'managers', 'for_email', 'link_state', 'linked_email', 'avatar_url'].every((k) => k in info[0]) && info[0].managers[0].email === 'sister@example.com');
await tryIt('setAvatar on a kept list', () => cait.setAvatar(kid, new Blob(['x'], { type: 'image/jpeg' })));
await tryIt('rpc remove_manager', () => cait.rpc('remove_manager', { p_list: kid, p_email: 'sister@example.com' }));
const asked = await tryIt('rpc link_list (not on the app yet)', () => cait.rpc('link_list', { p_list: kid, p_email: 'ellie@example.com' }));
check('link to someone not on the app = invited', asked === 'invited');
await tryIt('sendInvite handoff', () => cait.sendInvite('ellie@example.com', 'handoff', kid));
check('link email subject', outbox.at(-1)?.subject === 'Cait set up your wishlist on Wrapped');
check('link email asks them to accept', /accept/i.test(outbox.at(-1)?.textContent || outbox.at(-1)?.htmlContent || ''));
await tryIt('rpc link_list cancel', () => cait.rpc('link_list', { p_list: kid, p_email: '' }));
await tryIt('rpc clear_received reaches managers', async () => { try { await cait.rpc('clear_received', { p_item: kl[0].id }); } catch (e) { if (!/fully received/.test(e.message)) throw e; } });
await tryIt('rpc delete_managed_list', () => cait.rpc('delete_managed_list', { p_list: kid }));

console.log('Linked lists');
const ty = clientFor(U.ty);
const tl = await tryIt('create a list for Tyler', () => cait.rpc('create_managed_list', { p_name: 'Tyler', p_month: null, p_day: null }));
await tryIt('addItem onto it', () => cait.addItem({ kind: 'item', name: 'Bike stand', notes: null, favourite: false, size: null, variant: null, versions: null, versions_mode: 'any', url: null, price: 160, price_max: null, quantity: 1, owner_id: tl }));
check('link to someone on the app = asked', (await tryIt('rpc link_list', () => cait.rpc('link_list', { p_list: tl, p_email: 'tyler@example.com' }))) === 'asked');
const reqs = await tryIt('rpc my_requests', () => ty.rpc('my_requests'));
check('request has what the Wishlist reads', reqs?.[0]?.kind === 'link' && reqs[0].list_id === tl && reqs[0].from_name === 'Cait' && reqs[0].item_count === 1);
check('answer_request accept', (await tryIt('rpc answer_request', () => ty.rpc('answer_request', { p_kind: 'link', p_list: tl, p_email: null, p_accept: true }))) === 'linked');
const tyItems = await tryIt('owner_list after linking', () => ty.rpc('owner_list'));
check('the wishes are on his Wishlist', tyItems?.[0]?.name === 'Bike stand');
const kp = await tryIt('rpc my_keepers', () => ty.rpc('my_keepers'));
check('my_keepers has what the note reads', kp?.[0]?.email === 'cait@example.com' && 'name' in kp[0] && 'avatar_url' in kp[0]);
const cp = await tryIt('shared_with_me has linked + direct', () => cait.rpc('shared_with_me'));
const trow = cp?.find((r) => r.owner_id === U.ty);
check('Cait sees it as a list she keeps', trow && trow.linked === true && trow.direct === false && trow.i_manage === true);
const li = await tryIt('managed_list_info on a linked list', () => cait.rpc('managed_list_info', { p_list: U.ty }));
check('linked_email comes back', li?.[0]?.linked_email === 'tyler@example.com');
await tryIt('add_manager on a linked list (asks Tyler)', () => cait.rpc('add_manager', { p_list: U.ty, p_email: 'sister@example.com' }));
const r2 = await tryIt('helper request', () => ty.rpc('my_requests'));
check('helper request has what the Wishlist reads', r2?.[0]?.kind === 'helper' && r2[0].email === 'sister@example.com' && r2[0].from_name === 'Cait');
await tryIt('answer_request helper accept', () => ty.rpc('answer_request', { p_kind: 'helper', p_list: null, p_email: 'sister@example.com', p_accept: true }));
await tryIt('Tyler removes a co-manager', () => ty.rpc('remove_manager', { p_list: U.ty, p_email: 'sister@example.com' }));
check('only Cait keeps it now', (await ty.rpc('my_keepers'))?.length === 1);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
