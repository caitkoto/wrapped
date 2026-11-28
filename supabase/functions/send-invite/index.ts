// @ts-nocheck  (plain JavaScript inside a .ts file: runs as-is on Supabase, and in Node for tests)
// Wrapped — send-invite Edge Function.
// Emails "<name> added you on Wrapped" through Brevo's email API.
//
// Deploy: Supabase > Edge Functions > Deploy a new function > Via Editor,
// name it send-invite, paste this whole file, Deploy.
// Secrets (Edge Functions > Secrets):
//   BREVO_API_KEY      your Brevo API key (not the SMTP key)
//   INVITE_FROM_EMAIL  the sender you verified in Brevo
//   APP_URL            https://<you>.github.io/wrapped/
//
// Safety: the database decides whether an invite is allowed. This function only
// passes the signed-in person's own token to claim_invite_send(), which checks that
// they really added this email, rate-limits resends, and returns the names to use.
// The link in the email always comes from APP_URL, never from the request.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const first = (s) => String(s || '').split(' ')[0];

export function inviteEmail({ kind, inviter_name, invitee_name, list_name, invitee_joined }, appUrl) {
  const who = first(inviter_name) || 'Someone';
  const hi = invitee_name ? `Hi ${first(invitee_name)},` : 'Hi,';
  let subject, lines;
  if (kind === 'manager') {
    subject = `${who} asked you to help keep ${list_name}'s wishlist on Wrapped`;
    lines = [`${who} keeps a wishlist for ${list_name} on Wrapped and has added you as a co-manager, so you can add and edit wishes too.`];
  } else if (kind === 'handoff') {
    subject = `${who} set up your wishlist on Wrapped`;
    lines = [`${who} has been keeping a wishlist for you on Wrapped and would like to make it yours.`,
      `Sign in with this email address and you'll be asked to accept it. If you do, it becomes your own list: everything on it comes with you, ${who} keeps helping with it, and what people buy you stays a surprise.`];
  } else {
    subject = `${who} added you on Wrapped`;
    lines = [`${who} shared their wishlist with you on Wrapped, so you can see what they'd love and quietly mark things as bought. They never see who got what.`,
      invitee_joined ? `Open Wrapped and you'll find ${who} under People. You can share your list back from there.`
        : `Sign in with this email address (no password: it sends you a code). ${who} will be under People, and you can share your own wishlist back from there.`];
  }
  const text = `${hi}\n\n${lines.join('\n\n')}\n\nOpen Wrapped: ${appUrl}\n\nTip: once it's open, add it to your home screen (iPhone: Share > Add to Home Screen).`;
  const html = `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:16px;line-height:24px;color:#331E28;max-width:520px">
    <p style="font-family:Georgia,serif;font-style:italic;font-size:26px;line-height:32px;margin:0 0 16px">Wrapped</p>
    <p>${esc(hi)}</p>${lines.map((l) => `<p>${esc(l)}</p>`).join('')}
    <p style="margin:24px 0"><a href="${esc(appUrl)}" style="background:#8C3553;color:#FFF6EC;padding:12px 20px;border-radius:9px;text-decoration:none;font-weight:600;display:inline-block">Open Wrapped</a></p>
    <p style="color:#886B74;font-size:13px;line-height:18px">Tip: once it's open, add it to your home screen. iPhone: Share, then Add to Home Screen. Android: the ⋮ menu, then Add to Home screen.</p></div>`;
  return { subject, text, html };
}

// env: { SUPABASE_URL, SUPABASE_ANON_KEY, BREVO_API_KEY, INVITE_FROM_EMAIL, APP_URL }
export async function handle(req, env, fetchImpl = fetch) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405);
  const missing = ['BREVO_API_KEY', 'INVITE_FROM_EMAIL', 'APP_URL'].filter((k) => !env[k]);
  if (missing.length) return json({ error: `Invite emails aren't set up yet (missing ${missing.join(', ')})` }, 500);

  const auth = req.headers.get('authorization') || '';
  if (!/^bearer\s+\S+/i.test(auth)) return json({ error: 'Please sign in again' }, 401);
  let body;
  try { body = await req.json(); } catch { return json({ error: 'Bad request' }, 400); }
  const email = String(body?.email || '').trim().toLowerCase();
  const kind = ['share', 'manager', 'handoff'].includes(body?.kind) ? body.kind : 'share';
  if (!email.includes('@') || email.length > 200) return json({ error: 'Enter their email' }, 400);

  // Ask the database (as the signed-in person) whether this invite is allowed.
  const apikey = req.headers.get('apikey') || env.SUPABASE_ANON_KEY;
  const rpc = await fetchImpl(`${env.SUPABASE_URL}/rest/v1/rpc/claim_invite_send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey, Authorization: auth },
    body: JSON.stringify({ p_email: email, p_kind: kind, p_list: body?.list || null }),
  });
  const rows = await rpc.json().catch(() => null);
  if (!rpc.ok) return json({ error: rows?.message || 'Could not send the invite' }, rpc.status === 401 ? 401 : 400);
  const ctx = Array.isArray(rows) ? rows[0] : rows;
  if (!ctx) return json({ error: 'Could not send the invite' }, 400);

  const msg = inviteEmail({ kind, ...ctx }, env.APP_URL);
  const sent = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'api-key': env.BREVO_API_KEY },
    body: JSON.stringify({
      sender: { name: 'Wrapped', email: env.INVITE_FROM_EMAIL },
      to: [{ email, ...(ctx.invitee_name ? { name: ctx.invitee_name } : {}) }],
      ...(ctx.inviter_email ? { replyTo: { email: ctx.inviter_email, ...(ctx.inviter_name ? { name: ctx.inviter_name } : {}) } } : {}),
      subject: msg.subject, htmlContent: msg.html, textContent: msg.text,
    }),
  });
  if (!sent.ok) {
    const detail = await sent.text().catch(() => '');
    console.error('Brevo error', sent.status, detail);
    const hint = /unrecognised IP|not authorized|unauthorized/i.test(detail) ? ' (Brevo is blocking unknown IPs — see README)' : '';
    return json({ error: `The email service refused it${hint}` }, 502);
  }
  return json({ sent: true });
}

// Running on Supabase (Deno): serve requests with the project's secrets.
if (typeof Deno !== 'undefined') {
  Deno.serve((req) => handle(req, Deno.env.toObject()));
}
