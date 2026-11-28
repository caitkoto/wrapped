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
psql('apitest', readFileSync(ROOT + 'supabase/schema.sql', 'utf8'));
const mk = (email) => psql('apitest', `insert into auth.users(email) values ('${email}') returning id;`);
const U = { cait: mk('cait@example.com'), sis: mk('sister@example.com') };

const lit = (v) => (v === null || v === undefined ? 'null' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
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
    return JSON.parse(run(`select to_json(public.${fn}(${args}));`));
  }
  const where = filters(u.searchParams);
  if (method === 'GET') return JSON.parse(run(`select coalesce(json_agg(t), '[]') from (select * from public.${path}${where ? ` where ${where}` : ''}) t;`) || '[]');
  if (method === 'POST') { const cols = Object.keys(body); run(`insert into public.${path} (${cols.join(', ')}) values (${cols.map((c) => lit(body[c])).join(', ')});`); return null; }
  if (method === 'PATCH') { run(`update public.${path} set ${Object.entries(body).map(([c, v]) => `${c} = ${lit(v)}`).join(', ')} where ${where};`); return null; }
  if (method === 'DELETE') { run(`delete from public.${path} where ${where};`); return null; }
  throw new Error(`unhandled ${method} ${path}`);
}

function clientFor(uid) {
  const fetch = async (url, init = {}) => {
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
  const sb = createClient('http://localhost:54321', 'test-key', { global: { fetch }, auth: { persistSession: false } });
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
await tryIt('addItem: gift card', () => sis.addItem({ kind: 'gift_card', name: 'Amazon', notes: 'Kindle books', favourite: false, size: null, variant: null, url: null, price: null, price_max: null, quantity: 1 }));
const mine = await tryIt('rpc owner_list', () => sis.rpc('owner_list'));
check('owner_list has all fields the UI reads', mine && ['kind', 'name', 'size', 'variant', 'url', 'price', 'price_max', 'notes', 'quantity', 'favourite', 'received_qty'].every((k) => k in mine[0]));
const sweater = mine?.find((i) => i.name === 'Wool sweater');
const gel = mine?.find((i) => i.name === 'Shower gel');
const card = mine?.find((i) => i.kind === 'gift_card');
await tryIt('updateItem: full edit', () => sis.updateItem(gel.id, { kind: 'item', name: 'Lush Sticky Dates Shower Gel', notes: null, favourite: false, size: null, variant: null, url: null, price: 13, price_max: 28, quantity: 2 }));
await tryIt('updateItem: star toggle', () => sis.updateItem(gel.id, { favourite: true }));

console.log('Buying (exact rpc argument names)');
const list = await tryIt('rpc viewer_list', () => cait.rpc('viewer_list', { p_owner: U.sis }));
check('viewer_list has all fields the UI reads', list && ['kind', 'size', 'variant', 'price_max', 'favourite', 'purchased_qty', 'my_qty', 'my_reveal_at', 'my_amount', 'off_list'].every((k) => k in list[0]));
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
err = null; try { await sis.rpc('clear_received', { p_item: card.id }); } catch (e) { err = e.message; }
check('rpc clear_received reaches the function (refuses gift card)', /not found/i.test(err || ''));
const holder = await tryIt('owner_list after everything', () => sis.rpc('owner_list'));
check('holder still sees nothing bought (reveal is in the future)', holder?.every((i) => i.received_qty === 0));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
