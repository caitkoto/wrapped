"""Secrecy-rule tests for the Wrapped schema, run against a local Postgres.

Usage: python3 -I tests/test_secrecy.py <host-or-socket-dir> <port> [fresh|upgrade]
  fresh   (default) load supabase/schema.sql
  upgrade load the originally-launched schema, then supabase/migrations/*.sql in order
Creates a throwaway database, loads the Supabase stub + schema, and checks
every rule as real signed-in users would hit it.
"""
import sys, pathlib, datetime as dt
import psycopg2, psycopg2.extras

HOST, PORT = sys.argv[1], sys.argv[2]
MODE = sys.argv[3] if len(sys.argv) > 3 else "fresh"
ROOT = pathlib.Path(__file__).resolve().parent.parent

admin = psycopg2.connect(host=HOST, port=PORT, user="postgres", dbname="postgres")
admin.autocommit = True
admin.cursor().execute("drop database if exists wishtest")
admin.cursor().execute("create database wishtest")

su = psycopg2.connect(host=HOST, port=PORT, user="postgres", dbname="wishtest")
su.autocommit = True
su.cursor().execute((ROOT / "tests/supabase_stub.sql").read_text())
if MODE == "upgrade":
    su.cursor().execute((ROOT / "tests/fixtures/schema_v1_live.sql").read_text())
    for m in sorted((ROOT / "supabase/migrations").glob("*.sql")):  # 002, 003, ...
        su.cursor().execute(m.read_text())
else:
    su.cursor().execute((ROOT / "supabase/schema.sql").read_text())
print(f"Schema: {MODE}")

def mkuser(email):
    c = su.cursor()
    c.execute("insert into auth.users(email) values (%s) returning id", (email,))
    return str(c.fetchone()[0])

U = {n: mkuser(f"{n}@example.com") for n in ["cait", "mom", "sister", "stepmom", "outsider"]}

passed = failed = 0
def check(label, cond):
    global passed, failed
    if cond: passed += 1; print(f"  PASS  {label}")
    else:    failed += 1; print(f"  FAIL  {label}")

class As:
    """Run queries as a signed-in user (or anon if name is None). Rows come back as dicts."""
    def __init__(self, name):
        self.conn = psycopg2.connect(host=HOST, port=PORT, user="postgres", dbname="wishtest",
                                     cursor_factory=psycopg2.extras.RealDictCursor)
        self.conn.autocommit = True
        c = self.conn.cursor()
        if name:
            c.execute("set role authenticated")
            c.execute("select set_config('request.jwt.claim.sub', %s, false)", (U[name],))
        else:
            c.execute("set role anon")
    def q(self, sql, args=()):
        c = self.conn.cursor(); c.execute(sql, args)
        return [dict(r) for r in c.fetchall()] if c.description else None
    def one(self, sql, args=()):
        r = self.q(sql, args); return list(r[0].values())[0] if r else None
    def fails(self, sql, args=()):
        try: self.q(sql, args); return False
        except psycopg2.Error: return True

cait, mom, sis, step, out, anon = (As(n) for n in ["cait", "mom", "sister", "stepmom", "outsider", None])
past   = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=1)
future = dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=30)
byid = lambda rows, key="id": {str(r[key]): r for r in rows}
vlist = lambda who, owner: byid(who.q("select * from viewer_list(%s)", (U[owner],)))
olist = lambda who: byid(who.q("select * from owner_list()"))
mylist = lambda who: byid(who.q("select * from my_purchases()"), "item_id")

print("Profiles")
check("profile auto-created on sign-up", cait.one("select email from profiles where id = auth.uid()") == "cait@example.com")
check("can set own display name", cait.q("update profiles set display_name='Cait' where id=auth.uid() returning 1") == [{"?column?": 1}])
check("cannot change own email (would hijack shares)", cait.fails("update profiles set email='mom@example.com' where id=auth.uid()"))
for n, conn in [("Mom", mom), ("Sister", sis), ("Stepmom", step)]:
    conn.q("update profiles set display_name=%s where id=auth.uid()", (n,))

print("Sharing (Cait<->stepmom, sister<->stepmom, mom NOT with stepmom)")
for e in ["mom", "sister", "stepmom"]: cait.q("insert into shares(viewer_email) values (%s)", (f"{e}@example.com",))
for e in ["cait", "mom", "stepmom"]:   sis.q("insert into shares(viewer_email) values (%s)", (f"{e}@example.com",))
for e in ["cait", "sister"]:           mom.q("insert into shares(viewer_email) values (%s)", (f"{e}@example.com",))
check("cannot share list with yourself", cait.fails("insert into shares(viewer_email) values ('cait@example.com')"))
check("cannot create a share on someone else's behalf",
      out.fails("insert into shares(owner_id, viewer_email) values (%s, 'outsider@example.com')", (U['mom'],)))
names = sorted(r["display_name"] for r in step.q("select * from shared_with_me()"))
check("stepmom sees Cait + Sister, not Mom", names == ["Cait", "Sister"])
check("stepmom cannot open Mom's list", step.fails("select * from viewer_list(%s)", (U['mom'],)))
check("outsider sees no lists", out.q("select * from shared_with_me()") == [])
check("can share with someone who hasn't signed up yet",
      cait.q("insert into shares(viewer_email) values ('aunt@example.com') returning 1") == [{"?column?": 1}])
check("my_shares shows pending invite as not joined",
      any(r["viewer_email"] == "aunt@example.com" and r["display_name"] is None and r["joined"] is False
          for r in cait.q("select * from my_shares()")))

print("Items (incl. size, colour/version, range, favourite)")
socks = sis.one("""insert into items(name, size, variant, url, price, quantity, favourite)
                   values ('Wool socks','M','Charcoal','https://example.com/socks',24.99,2,true) returning id""")
mug   = sis.one("insert into items(name, price) values ('Mug', 18) returning id")
book  = sis.one("insert into items(name) values ('Book') returning id")
gel   = sis.one("insert into items(name, price, price_max) values ('Shower gel', 13, 28) returning id")
card  = sis.one("insert into items(kind, name, notes) values ('gift_card', 'Indigo', 'Books') returning id")
check("bad price range rejected (max <= price)", sis.fails("insert into items(name, price, price_max) values ('x', 30, 20)"))
check("bad item kind rejected", sis.fails("insert into items(kind, name) values ('voucher', 'x')"))
check("cannot set owner_id to someone else", cait.fails("insert into items(owner_id, name) values (%s, 'x')", (U['sister'],)))
check("cannot read someone else's items table directly", cait.q("select * from items where id=%s", (socks,)) == [])
check("cannot edit someone else's item", cait.q("update items set name='hacked' where id=%s returning 1", (socks,)) == [])
check("holder can toggle favourite", sis.q("update items set favourite=false where id=%s returning favourite", (gel,)) == [{"favourite": False}])
check("bad URL rejected", sis.fails("insert into items(name, url) values ('x', 'javascript:alert(1)')"))
v = vlist(step, "sister")[str(socks)]
check("viewer sees size, colour, favourite", v["size"] == "M" and v["variant"] == "Charcoal" and v["favourite"] is True)
check("viewer sees price range", float(vlist(step, "sister")[str(gel)]["price_max"]) == 28)

print("Buying, quantity, price paid, anonymity")
mom.q("select buy_item(%s, 1, %s, %s)", (socks, future, 20))   # Mom paid $20 (sale)
cait.q("select buy_item(%s, 1, %s)", (socks, past))            # Cait's already revealed, no price given
check("cannot over-buy (2 wanted, 2 bought)", step.fails("select buy_item(%s, 1, %s)", (socks, future)))
check("cannot buy from own list", sis.fails("select buy_item(%s, 1, %s)", (mug, future)))
check("non-viewer cannot buy", out.fails("select buy_item(%s, 1, %s)", (mug, future)))
check("negative amount rejected", step.fails("select buy_item(%s, 1, %s, -5)", (mug, future)))
v = vlist(step, "sister")[str(socks)]
check("stepmom sees socks 2/2 purchased, none hers", v["purchased_qty"] == 2 and v["my_qty"] == 0 and v["my_amount"] is None)
check("stepmom cannot read purchase rows (who bought)", step.q("select * from purchases") == [])
check("mom sees only her own purchase row", [str(r["buyer_id"]) for r in mom.q("select * from purchases")] == [U['mom']])
v = vlist(mom, "sister")[str(socks)]
check("mom sees her own qty, reveal date and price paid", v["my_qty"] == 1 and v["my_reveal_at"] is not None and float(v["my_amount"]) == 20)
check("mom's gift history has the price paid", float(mylist(mom)[str(socks)]["amount"]) == 20)
mom.q("select buy_item(%s, 1, %s, %s)", (socks, future, 22.5))
check("buyer can change price paid later", float(mylist(mom)[str(socks)]["amount"]) == 22.5)

print("Gift cards: many givers, never 'sold out'")
mom.q("select buy_item(%s, 1, %s, 50)", (card, future))
cait.q("select buy_item(%s, 3, %s, 25)", (card, future))   # qty ignored for gift cards
step.q("select buy_item(%s, 1, %s)", (card, future))
v = vlist(step, "sister")[str(card)]
check("three people can give the same gift card", v["purchased_qty"] == 3)
check("gift card qty is always 1 per giver", mylist(cait)[str(card)]["qty"] == 1 and mylist(cait)[str(card)]["kind"] == "gift_card")
check("givers don't see each other's amounts", v["my_amount"] is None)
check("holder cannot 'clear' a gift card", sis.fails("select clear_received(%s)", (card,)))

print("Holder secrecy")
check("holder cannot read purchases table", sis.q("select * from purchases") == [])
check("holder cannot call viewer_list on own list", sis.fails("select * from viewer_list(%s)", (U['sister'],)))
own = olist(sis)
check("holder sees only the revealed 1 of 2 socks", own[str(socks)]["received_qty"] == 1)
check("holder's list carries no purchase amounts", "amount" not in own[str(socks)] and "my_amount" not in own[str(socks)])
mom.q("select buy_item(%s, 1, %s)", (mug, future))
check("holder sees 0 received on mug bought with future reveal", olist(sis)[str(mug)]["received_qty"] == 0)
check("holder cannot clear partially received socks", sis.fails("select clear_received(%s)", (socks,)))
check("holder cannot clear unrevealed mug", sis.fails("select clear_received(%s)", (mug,)))
check("holder cannot see who bought via my_purchases", sis.q("select * from my_purchases()") == [])

print("Reveal + clear")
su.cursor().execute("update purchases set reveal_at = now() - interval '1 hour' where item_id = %s", (socks,))
check("after reveal, holder sees 2 of 2 received", olist(sis)[str(socks)]["received_qty"] == 2)
sis.q("select clear_received(%s)", (socks,))
check("cleared item leaves holder's list", str(socks) not in olist(sis))
check("cleared item leaves viewers' lists", str(socks) not in vlist(step, "sister"))
check("buyer keeps cleared item in their gift history", mylist(mom)[str(socks)]["item_cleared"] is True)

print("Holder removes an item someone bought")
sis.q("select remove_item(%s)", (mug,))
check("removed item leaves viewer list", str(mug) not in vlist(cait, "sister"))
r = mylist(mom)[str(mug)]
check("buyer's record survives with removed flag", r["item_removed"] is True and r["removal_seen"] is False)
mom.q("select ack_removed(%s)", (mug,))
check("buyer can dismiss the flag", mylist(mom)[str(mug)]["removal_seen"] is True)
check("cannot buy a removed item", step.fails("select buy_item(%s, 1, %s)", (mug, future)))
mom.q("select unbuy_item(%s)", (mug,))
check("buyer can delete a removed item from their history", str(mug) not in mylist(mom))

print("Off-list gifts")
blanket = cait.one("select add_off_list_gift(%s,'Cozy blanket','https://example.com/b',60,1,%s,true)", (U['sister'], future))
secret  = cait.one("select add_off_list_gift(%s,'Spa voucher',null,100,1,%s,false)", (U['sister'], future))
check("holder never sees off-list gifts in owner_list", not {str(blanket), str(secret)} & set(olist(sis)))
check("holder cannot read off-list gifts from items table", sis.q("select * from items where id in (%s,%s)", (blanket, secret)) == [])
check("holder cannot remove an off-list gift", sis.fails("select remove_item(%s)", (blanket,)))
check("holder cannot favourite an off-list gift", sis.q("update items set favourite=true where id=%s returning 1", (blanket,)) == [])
src = vlist(step, "sister")
check("other viewer sees visible off-list gift as purchased + flagged", str(blanket) in src and src[str(blanket)]["purchased_qty"] == 1 and src[str(blanket)]["off_list"] is True)
check("other viewer does not see private off-list gift", str(secret) not in src)
check("other viewer cannot buy an off-list gift", step.fails("select buy_item(%s,1,%s)", (blanket, future)))
check("off-list gifts don't inflate the item count",
      [r["item_count"] for r in step.q("select * from shared_with_me()") if r["display_name"] == "Sister"] == [3])
check("buyer sees both in gift history", {str(blanket), str(secret)} <= {k for k, r in mylist(cait).items() if r["off_list"]})
check("cannot add off-list gift for a list you can't see", step.fails("select add_off_list_gift(%s,'x',null,1,1,%s,true)", (U['mom'], future)))
cait.q("select unbuy_item(%s)", (secret,))
check("undoing an off-list gift deletes it", str(secret) not in mylist(cait))

print("Several colours/versions")
check("versions need quantity 1", sis.fails("insert into items(name, versions, versions_mode, quantity) values ('x', '{a,b}', 'all', 2)"))
check("versions need 2+ entries", sis.fails("insert into items(name, versions) values ('x', '{a}')"))
both = sis.one("insert into items(name, price, versions, versions_mode) values ('Eyeshadow', 30, '{Fembot,Horoscope}', 'all') returning id")
anyb = sis.one("insert into items(name, price, versions, versions_mode) values ('Shoulder bag', 360, '{Maple,Merlot,Black}', 'any') returning id")
v = vlist(step, "sister")
check("'all' item needs 2 purchases, 'any' item needs 1", v[str(both)]["total_qty"] == 2 and v[str(anyb)]["total_qty"] == 1)
check("must say which version", step.fails("select buy_item(%s, 1, %s)", (both, future)))
check("unknown version rejected", step.fails("select buy_item(%s, 1, %s, null, '{Purple}')", (both, future)))
mom.q("select buy_item(%s, 1, %s, null, '{Fembot}')", (both, future))
check("others see which versions are taken (not who)", vlist(step, "sister")[str(both)]["taken_versions"] == ["Fembot"])
check("can't buy a version someone else got", step.fails("select buy_item(%s, 1, %s, null, '{Fembot}')", (both, future)))
step.q("select buy_item(%s, 1, %s, 12, '{Horoscope}')", (both, future))
v = vlist(cait, "sister")[str(both)]
check("'all' item done when every version bought", v["purchased_qty"] == 2 and sorted(v["taken_versions"]) == ["Fembot", "Horoscope"])
check("nothing left for a third buyer", cait.fails("select buy_item(%s, 1, %s, null, '{Horoscope}')", (both, future)))
check("'any' item: can't pick two", cait.fails("select buy_item(%s, 1, %s, null, '{Maple,Merlot}')", (anyb, future)))
cait.q("select buy_item(%s, 1, %s, 340, '{Merlot}')", (anyb, past))
check("'any' item: one purchase completes it", step.fails("select buy_item(%s, 1, %s, null, '{Black}')", (anyb, future)))
check("buyer sees their own version", vlist(cait, "sister")[str(anyb)]["my_versions"] == ["Merlot"])
check("gift history shows the version", mylist(cait)[str(anyb)]["versions"] == ["Merlot"])
o = olist(sis)
check("holder sees nothing for unrevealed versions", o[str(both)]["received_qty"] == 0 and o[str(both)]["received_versions"] is None)
check("holder sees which version arrived after reveal (never who)", o[str(anyb)]["received_versions"] == ["Merlot"] and o[str(anyb)]["received_qty"] == 1)
sis.q("select clear_received(%s)", (anyb,))
check("revealed 'any' item can be cleared", str(anyb) not in olist(sis))
check("buyer can switch their version", (mom.q("select buy_item(%s, 1, %s, null, '{Fembot}')", (both, future)) is not None))
print("Clearing partly-received wishes; renaming colours")
duo = sis.one("insert into items(name, price, versions, versions_mode) values ('Polish', 12, '{Model Clicks (dark),Sheer Fantasy (pink)}', 'all') returning id")
step.q("select buy_item(%s, 1, %s, null, '{Sheer Fantasy (pink)}')", (duo, past))
o = olist(sis)[str(duo)]
check("partly received shows 1 arrived, nothing cleared yet", o["received_qty"] == 1 and o["received_seen"] == 0)
sis.q("update items set versions = '{Model Clicks,Sheer Fantasy}' where id = %s", (duo,))
check("rename in place: purchase follows the new name", olist(sis)[str(duo)]["received_versions"] == ["Sheer Fantasy"])
check("renamed colour still shows as taken to others", vlist(cait, "sister")[str(duo)]["taken_versions"] == ["Sheer Fantasy"])
check("can't buy the renamed colour again", cait.fails("select buy_item(%s, 1, %s, null, '{Sheer Fantasy}')", (duo, future)))
sis.q("select ack_received(%s)", (duo,))
o = olist(sis)[str(duo)]
check("holder can clear the arrived colour; wish stays on the list", o["received_seen"] == 1 and o["received_qty"] == 1)
check("others can't clear someone else's Received", step.fails("select ack_received(%s)", (duo,)))
cait.q("select buy_item(%s, 1, %s, null, '{Model Clicks}')", (duo, future))
check("clearing never reveals unrevealed gifts", olist(sis)[str(duo)]["received_qty"] == 1)

print("New items")
first = vlist(step, "sister")
check("first visit: items from the past week are new", all(r["is_new"] for r in first.values() if not r["off_list"]))
step.q("select mark_seen(%s)", (U['sister'],))
check("after opening, nothing is new", not any(r["is_new"] for r in vlist(step, "sister").values()))
fresh_item = sis.one("insert into items(name) values ('Fresh thing') returning id")
v = vlist(step, "sister")
check("only the newly added item is new", [k for k, r in v.items() if r["is_new"]] == [str(fresh_item)])
check("People shows 1 new for Sister",
      [r["new_count"] for r in step.q("select * from shared_with_me()") if r["display_name"] == "Sister"] == [1])
su.cursor().execute("update items set created_at = now() - interval '30 days' where id = %s", (fresh_item,))
check("old items aren't new on a first visit", not vlist(mom, "sister")[str(fresh_item)]["is_new"])
out.q("select mark_seen(%s)", (U['sister'],))
def sql1(q, a=()):
    c = su.cursor(); c.execute(q, a); return c.fetchone()
check("can't mark a list seen you can't view", sql1("select count(*) from list_seen where viewer_id = %s", (U['outsider'],))[0] == 0)

print("People hub")
sb = {r["display_name"]: r["shared_back"] for r in step.q("select * from shared_with_me()") if not r["managed"]}
check("shared_with_me flags who I haven't shared back with", sb == {"Cait": False, "Sister": False})
step.q("insert into shares(viewer_email, invite_name) values ('cait@example.com', 'Cait')")
check("share back in one tap (by the owner's email)",
      [r["shared_back"] for r in step.q("select * from shared_with_me()") if r["display_name"] == "Cait"] == [True])
check("my_shares: shares_with_me true for someone who shares with me",
      {r["viewer_email"]: r["shares_with_me"] for r in cait.q("select * from my_shares()")}["sister@example.com"] is True)
cait.q("update shares set invite_name = 'Auntie Jo' where viewer_email = 'aunt@example.com'")
ctx = cait.q("select * from claim_invite_send('aunt@example.com')")
check("invite context: inviter + invitee names", ctx and ctx[0]["inviter_name"] == "Cait" and ctx[0]["invitee_name"] == "Auntie Jo" and ctx[0]["invitee_joined"] is False)
check("invite email rate-limited", cait.fails("select * from claim_invite_send('aunt@example.com')"))
check("can't email someone you haven't added", cait.fails("select * from claim_invite_send('stranger@example.com')"))
check("anon can't send invites", anon.fails("select * from claim_invite_send('aunt@example.com')"))
U["aunt"] = mkuser("aunt@example.com"); aunt = As("aunt")
check("new sign-up: suggested name from the invite", aunt.one("select suggested_name()") == "Auntie Jo")
check("Cait shows up for aunt to add back", [r["shared_back"] for r in aunt.q("select * from shared_with_me()")] == [False])

print("Managed lists")
ellie = cait.one("select create_managed_list('Ellie', 6, 2)")
check("creator manages it", cait.one("select is_manager(%s)", (ellie,)) is True)
toy = cait.one("insert into items(owner_id, name, price) values (%s, 'Toy train', 40) returning id", (ellie,))
check("manager can add + edit items", cait.q("update items set price = 45 where id = %s returning 1", (toy,)) == [{"?column?": 1}])
check("outsider can't add items to it", out.fails("insert into items(owner_id, name) values (%s, 'x')", (ellie,)))
check("viewer (not manager) can't edit its items", mom.q("update items set price = 1 where id = %s returning 1", (toy,)) == [])
row = [r for r in mom.q("select * from shared_with_me()") if r["owner_id"] and str(r["owner_id"]) == str(ellie)]
check("anyone who sees Cait's list sees Ellie's (inherited)", len(row) == 1 and row[0]["managed"] and not row[0]["i_manage"] and row[0]["managed_by_name"] == "Cait")
check("stepmom (sees Cait's list) sees Ellie's", any(str(r["owner_id"]) == str(ellie) for r in step.q("select * from shared_with_me()")))
check("outsider doesn't see it", out.fails("select * from viewer_list(%s)", (ellie,)) and out.q("select * from profiles where id = %s", (ellie,)) == [])
check("only creator adds co-managers", mom.fails("select add_manager(%s, 'mom@example.com')", (ellie,)))
cait.q("select add_manager(%s, 'sister@example.com')", (ellie,))
check("co-manager can edit", sis.q("update items set notes = 'wooden' where id = %s returning 1", (toy,)) == [{"?column?": 1}])
own = sis.one("insert into items(owner_id, name) values (%s, 'Puzzle') returning id", (ellie,))
nv = {str(r["id"]): r["is_new"] for r in sis.q("select * from viewer_list(%s)", (ellie,))}
check("items a manager adds aren't 'new' to them, but are to others",
      nv[str(own)] is False and {str(r["id"]): r["is_new"] for r in mom.q("select * from viewer_list(%s)", (ellie,))}[str(own)] is True)
mom.q("select buy_item(%s, 1, %s)", (toy, future))
check("managers see what's been bought (even before reveal)", sis.q("select purchased_qty from viewer_list(%s) where id = %s", (ellie, toy))[0]["purchased_qty"] == 1)
check("managers never see who bought it", "buyer_id" not in sis.q("select * from viewer_list(%s)", (ellie,))[0])
check("manager can't read purchases table rows of others", cait.q("select * from purchases where item_id = %s", (toy,)) == [])
check("viewer can't clear it", mom.fails("select clear_received(%s)", (toy,)))
check("co-manager can't delete the list", sis.fails("select delete_managed_list(%s)", (ellie,)))
check("can't link it to a manager", cait.fails("select link_list(%s, 'sister@example.com')", (ellie,)))
check("outsider can't rename it", out.fails("select update_managed_list(%s, 'Hacked', null, null)", (ellie,)))
info = cait.q("select * from managed_list_info(%s)", (ellie,))[0]
check("manage info lists co-managers", info["i_created"] and info["managers"][0]["email"] == "sister@example.com" and info["managers"][0]["joined"])
check("viewer can't read manage info", mom.fails("select * from managed_list_info(%s)", (ellie,)))
check("co-manager invite email allowed", len(cait.q("select * from claim_invite_send('sister@example.com', 'manager', %s)", (ellie,))) == 1)

print("Linked lists (who's this list for)")
inside = lambda who, lid: any(str(r["owner_id"]) == str(lid) for r in who.q("select * from shared_with_me()"))
cait.q("insert into shares(viewer_email) values ('ellie@example.com')")   # Ellie will see Cait's list, so would inherit Ellie's
check("asking someone not on the app yet", cait.one("select link_list(%s, 'ellie@example.com')", (ellie,)) == "invited")
check("link invite email allowed", len(cait.q("select * from claim_invite_send('ellie@example.com', 'handoff', %s)", (ellie,))) == 1)
U["ellie"] = mkuser("ellie@example.com"); el = As("ellie")
check("signing up doesn't move it (they have to accept)", el.q("select * from owner_list()") == [] and sql1("select count(*) from profiles where id = %s", (ellie,))[0] == 1)
req = el.q("select * from my_requests()")
check("it's waiting for them as a request", len(req) == 1 and req[0]["kind"] == "link" and str(req[0]["list_id"]) == str(ellie) and req[0]["from_name"] == "Cait" and req[0]["item_count"] == 2)
check("while asked, they can't see it as a shopper (even though they see Cait's list)",
      not inside(el, ellie) and el.fails("select * from viewer_list(%s)", (ellie,)) and inside(el, U["cait"]))
check("while asked, they can't buy from it", el.fails("select buy_item(%s, 1, %s)", (toy, future)))
check("everyone else still sees it as before", inside(mom, ellie) and inside(step, ellie))
check("others can't answer it", mom.fails("select answer_request('link', %s, null, true)", (ellie,)))
check("no thanks keeps it with Cait", el.one("select answer_request('link', %s, null, false)", (ellie,)) == "declined"
      and sql1("select link_state from profiles where id = %s", (ellie,))[0] == "declined" and el.q("select * from my_requests()") == [])
check("after no thanks it stays hidden from them", not inside(el, ellie) and el.fails("select * from viewer_list(%s)", (ellie,)))
check("can't accept once declined", el.fails("select answer_request('link', %s, null, true)", (ellie,)))
check("Cait can ask again", cait.one("select link_list(%s, 'ellie@example.com')", (ellie,)) == "asked")
check("accept", el.one("select answer_request('link', %s, null, true)", (ellie,)) == "linked")
o = olist(el)
check("on accepting, the list is theirs", str(toy) in o and el.one("select display_name from profiles where id = auth.uid()") == "Ellie")
check("birthday carried over", el.one("select birthday_month from profiles where id = auth.uid()") == 6)
check("and the surprise holds: unrevealed purchase hidden", o[str(toy)]["received_qty"] == 0)
check("old managed list is gone", sql1("select count(*) from profiles where id = %s", (ellie,))[0] == 0)
check("no shares were created for them (they see it through Cait)", el.q("select * from my_shares()") == [])
check("who keeps it: Cait and Sister", sorted(r["email"] for r in el.q("select * from my_keepers()")) == ["cait@example.com", "sister@example.com"])
E = U["ellie"]
check("Cait still keeps it: edits + sees what's bought", cait.q("update items set price = 46 where id = %s returning 1", (toy,)) == [{"?column?": 1}]
      and vlist(cait, "ellie")[str(toy)]["purchased_qty"] == 1)
check("co-manager still keeps it too", sis.q("update items set notes = 'wood' where id = %s returning 1", (toy,)) == [{"?column?": 1}])
row = [r for r in cait.q("select * from shared_with_me()") if str(r["owner_id"]) == E]
check("Cait's People: linked, kept by her", len(row) == 1 and row[0]["i_manage"] and row[0]["linked"] and not row[0]["managed"])
row = [r for r in mom.q("select * from shared_with_me()") if str(r["owner_id"]) == E]
check("Mom still sees it, through Cait (not directly)", len(row) == 1 and row[0]["linked"] and not row[0]["direct"] and not row[0]["i_manage"] and row[0]["managed_by_name"] in ("Cait", "Sister"))
check("Mom can buy from it", mom.q("select buy_item(%s, 1, %s)", (o[[k for k in o if k != str(toy)][0]]["id"], future)) is not None)
check("Ellie can't view her own list as a shopper", el.fails("select * from viewer_list(%s)", (E,)))
check("someone who keeps your list counts as shared back", [r["shared_back"] for r in el.q("select * from shared_with_me()") if r["display_name"] == "Cait"] == [True])
check("co-managers can't rename the person", cait.fails("select update_managed_list(%s, 'Hacked', null, null)", (E,)))
check("co-managers can't change the person's photo", cait.fails("select set_avatar(%s, %s)", (E, f"https://abc.supabase.co/storage/v1/object/public/avatars/{E}/1.jpg"))
      and not cait.one("select can_edit_avatar(%s)", (E,)))
check("co-managers can't clear gifts early (it would give them away)", cait.fails("select clear_received(%s)", (toy,)))
check("they can't delete the person's list", cait.fails("select delete_managed_list(%s)", (E,)) and sql1("select count(*) from profiles where id = %s", (E,))[0] == 1)
info = cait.q("select * from managed_list_info(%s)", (E,))[0]
check("manage info for a linked list", info["linked_email"] == "ellie@example.com" and len(info["managers"]) == 2)

print("New co-managers need the person's approval")
check("can't add the person themselves", cait.fails("select add_manager(%s, 'ellie@example.com')", (E,)))
check("a viewer can't ask", mom.fails("select add_manager(%s, 'mom@example.com')", (E,)))
cait.q("select add_manager(%s, 'stepmom@example.com')", (E,))
check("Stepmom isn't a manager until approved", not step.one("select is_manager(%s)", (E,))
      and step.q("update items set price = 1 where id = %s returning 1", (toy,)) == [])
check("pending co-manager doesn't give their viewers access", sql1("select count(*) from list_managers where list_id = %s and pending", (E,))[0] == 1)
req = el.q("select * from my_requests()")
check("Ellie sees who asked", len(req) == 1 and req[0]["kind"] == "helper" and req[0]["email"] == "stepmom@example.com" and req[0]["from_name"] == "Cait")
check("no invite email to an unapproved co-manager", cait.fails("select * from claim_invite_send('stepmom@example.com', 'manager', %s)", (E,)))
check("a co-manager can't approve it", cait.fails("select answer_request('helper', null, 'stepmom@example.com', true)"))
check("Ellie approves", el.one("select answer_request('helper', null, 'stepmom@example.com', true)") == "accepted" and step.one("select is_manager(%s)", (E,)))
cait.q("select add_manager(%s, 'outsider@example.com')", (E,))
check("whoever asked can cancel a pending request", cait.q("select remove_manager(%s, 'outsider@example.com')", (E,)) is not None
      and sql1("select count(*) from list_managers where list_id = %s and manager_email = 'outsider@example.com'", (E,))[0] == 0)
sis.q("select add_manager(%s, 'outsider@example.com')", (E,))
check("Ellie can say no thanks", el.one("select answer_request('helper', null, 'outsider@example.com', false)") == "declined" and not out.one("select is_manager(%s)", (E,)))

print("The person decides who keeps their list")
check("a co-manager can't remove another", cait.fails("select remove_manager(%s, 'stepmom@example.com')", (E,)))
check("a co-manager can step away themselves", step.q("select remove_manager(%s, 'stepmom@example.com')", (E,)) is not None and not step.one("select is_manager(%s)", (E,)))
el.q("select remove_manager(%s, 'sister@example.com')", (E,))
check("Ellie removes Sister: no more edits", not sis.one("select is_manager(%s)", (E,)) and sis.q("update items set price = 1 where id = %s returning 1", (toy,)) == [])
el.q("select remove_manager(%s, 'cait@example.com')", (E,))
check("Ellie removes Cait: Cait loses it", not inside(cait, E) and cait.fails("select * from viewer_list(%s)", (E,)))
check("and so does Mom, who only saw it through Cait", not inside(mom, E))
check("Ellie's list is all hers", [r["email"] for r in el.q("select * from my_keepers()")] == [] and str(toy) in olist(el))
gramps = mom.one("select create_managed_list('Grandpa')")
mom.q("insert into items(owner_id, name) values (%s, 'Slippers')", (gramps,))
check("asking someone already on the app", mom.one("select link_list(%s, 'outsider@example.com')", (gramps,)) == "asked")
check("cancel the request", mom.one("select link_list(%s, '')", (gramps,)) == "cancelled" and out.q("select * from my_requests()") == [])
mom.q("select link_list(%s, 'outsider@example.com')", (gramps,))
out.q("select answer_request('link', %s, null, true)", (gramps,))
check("accepting merges into their own list", [r["name"] for r in out.q("select * from owner_list()")] == ["Slippers"])
check("hand_off_list is gone", cait.fails("select hand_off_list(%s, 'x@example.com')", (gramps,)))
tmp = cait.one("select create_managed_list('Temp')")
cait.q("select delete_managed_list(%s)", (tmp,))
check("creator can delete a managed list", not any(str(r["owner_id"]) == str(tmp) for r in cait.q("select * from shared_with_me()")))
check("can't create a managed list signed out", anon.fails("select create_managed_list('x')"))

print("Photos")
URL = lambda who: f"https://abc.supabase.co/storage/v1/object/public/avatars/{who}/1700.jpg"
cait.q("select set_avatar(%s, %s)", (U['cait'], URL(U['cait'])))
check("set your own photo", cait.one("select avatar_url from profiles where id = auth.uid()") == URL(U['cait']))
check("photo shows for people who see your list", [r["avatar_url"] for r in mom.q("select * from shared_with_me()") if r["display_name"] == "Cait"] == [URL(U['cait'])])
check("can't set someone else's photo", step.fails("select set_avatar(%s, %s)", (U['cait'], URL(U['cait']))))
check("photo must be in your own folder", cait.fails("select set_avatar(%s, %s)", (U['cait'], URL(U['mom']))))
check("photo must come from storage", cait.fails("select set_avatar(%s, 'https://evil.example/x.jpg')", (U['cait'],)))
kid = cait.one("select create_managed_list('Kiddo')")
check("manager can set a kept list's photo", cait.q("select set_avatar(%s, %s)", (kid, URL(kid))) is not None
      and cait.q("select avatar_url from managed_list_info(%s)", (kid,))[0]["avatar_url"] == URL(kid))
check("viewer of a kept list can't change its photo", mom.fails("select set_avatar(%s, %s)", (kid, URL(kid))))
check("storage folder rule: own folder yes, others no", cait.one("select can_edit_avatar(%s)", (U['cait'],)) and not step.one("select can_edit_avatar(%s)", (U['cait'],)))
cait.q("select set_avatar(%s, null)", (U['cait'],))
check("remove photo", cait.one("select avatar_url from profiles where id = auth.uid()") is None)

print("No thanks + hide")
dad_list = U['sister']   # stepmom sees Sister's list but doesn't share back
check("can say no thanks to sharing back", step.q("select dismiss_share_back(%s)", (dad_list,)) is not None
      and [r["share_back_dismissed"] for r in step.q("select * from shared_with_me()") if str(r["owner_id"]) == dad_list] == [True])
check("no thanks doesn't share anything", [r["shared_back"] for r in step.q("select * from shared_with_me()") if str(r["owner_id"]) == dad_list] == [False])
step.q("select hide_list(%s, true)", (dad_list,))
check("hide someone's list", [r["hidden"] for r in step.q("select * from shared_with_me()") if str(r["owner_id"]) == dad_list] == [True])
check("hiding doesn't touch their sharing (they're not told)", sis.one("select count(*) from shares where owner_id = auth.uid() and viewer_email = 'stepmom@example.com'") == 1)
check("hidden list still opens if needed", len(step.q("select * from viewer_list(%s)", (dad_list,))) > 0)
check("hide is per person (Cait's view unchanged)", [r["hidden"] for r in cait.q("select * from shared_with_me()") if str(r["owner_id"]) == dad_list] == [False])
step.q("select hide_list(%s, false)", (dad_list,))
check("bring it back", [r["hidden"] for r in step.q("select * from shared_with_me()") if str(r["owner_id"]) == dad_list] == [False])
check("can't hide a list you can't see", out.fails("select hide_list(%s, true)", (U['sister'],)))
check("can't no-thanks a list you can't see", out.fails("select dismiss_share_back(%s)", (U['sister'],)))
check("anon can't hide", anon.fails("select hide_list(%s, true)", (U['sister'],)))

print("Removal reasons (got it / don't want it) and what buyers are told")
givers = sorted(r["name"] for r in sis.q("select * from list_givers(%s)", (U['sister'],)))
check("holder's giver choices = everyone who can see the list", givers == ["Cait", "Mom", "Stepmom"])
check("viewer can't list givers for someone else's list", cait.fails("select * from list_givers(%s)", (U['sister'],)))
check("outsider can't list givers", out.fails("select * from list_givers(%s)", (U['sister'],)))
check("holder can't read receipts directly", sis.fails("select * from item_receipts"))
mk = lambda name, qty=1: sis.one("insert into items(name, quantity) values (%s, %s) returning id", (name, qty))
scarf, candle, lamp, pen, plant, bowl = (mk(n) for n in ["Scarf", "Candle", "Lamp", "Pen", "Plant", "Bowl"])
mom.q("select buy_item(%s, 1, %s)", (scarf, future))
cait.q("select buy_item(%s, 1, %s)", (candle, future))
step.q("select buy_item(%s, 1, %s)", (lamp, future))
cait.q("select buy_item(%s, 1, %s)", (pen, future))
step.q("select buy_item(%s, 1, %s)", (plant, future))
results = [
  sis.one("select remove_item(%s, 'received', %s)", (scarf, U['mom'])),    # Mom gave it: received early
  sis.one("select remove_item(%s, 'received', %s)", (candle, U['mom'])),   # Cait bought it, Mom gave one: duplicate
  sis.one("select remove_item(%s, 'received', 'self')", (lamp,)),          # bought it herself: duplicate
  sis.one("select remove_item(%s, 'received', null)", (pen,)),             # skipped
  sis.one("select remove_item(%s, 'unwanted')", (plant,)),
  sis.one("select remove_item(%s, 'received', %s)", (bowl, U['cait'])),    # nobody bought it
]
check("holder gets the same answer whatever was bought", set(results) == {"removed"})
check("named giver who bought it: received early", mylist(mom)[str(scarf)]["outcome"] == "delivered")
c = mylist(cait)[str(candle)]
check("someone else named: buyer told possible duplicate, flag unseen", c["outcome"] == "elsewhere" and c["removal_seen"] is False)
check("'I bought it myself' counts as elsewhere", mylist(step)[str(lamp)]["outcome"] == "elsewhere")
check("skipped: buyer told it was marked received", mylist(cait)[str(pen)]["outcome"] == "unsure")
check("don't want it: buyer told", mylist(step)[str(plant)]["outcome"] == "unwanted")
check("giver who didn't buy gets no record", str(bowl) not in mylist(cait) and str(candle) not in mylist(mom))
check("removed items leave viewers' lists", not {str(scarf), str(candle), str(plant)} & set(vlist(cait, "sister")))
cait.q("select ack_removed(%s)", (candle,))
check("buyer can dismiss the duplicate heads-up", mylist(cait)[str(candle)]["removal_seen"] is True)
x = mk("Spare")
check("giver must be someone who can see the list", sis.fails("select remove_item(%s, 'received', %s)", (x, U['outsider'])))
check("bad giver value rejected", sis.fails("select remove_item(%s, 'received', 'nonsense')", (x,)))
check("bad reason rejected", sis.fails("select remove_item(%s, 'lost')", (x,)))
check("viewer can't remove from someone's list", cait.fails("select remove_item(%s, 'unwanted')", (x,)))

print("Partial 'got it'")
cups = mk("Cups", 3)
mom.q("select buy_item(%s, 1, %s)", (cups, future)); cait.q("select buy_item(%s, 2, %s)", (cups, future))
check("got 1 of 3 from someone else: partial, rest stays", sis.one("select remove_item(%s, 'received', 'other', 1)", (cups,)) == "partial")
check("holder's wish now wants 2", olist(sis)[str(cups)]["quantity"] == 2 and olist(sis)[str(cups)]["total_qty"] == 2)
v = vlist(step, "sister")[str(cups)]
check("viewers see 2 wanted", v["quantity"] == 2 and v["total_qty"] == 2)
check("buyers told some arrived elsewhere (3 bought, 2 wanted)", mylist(mom)[str(cups)]["outcome"] == "partial_elsewhere" and mylist(cait)[str(cups)]["outcome"] == "partial_elsewhere")
check("still-wanted count passed to buyers", mylist(cait)[str(cups)]["still_wanted"] == 2)
mugs = mk("Mugs", 2)
mom.q("select buy_item(%s, 1, %s)", (mugs, future))
sis.q("select remove_item(%s, 'received', %s, 1)", (mugs, U['mom']))
v = vlist(step, "sister")[str(mugs)]
check("got 1 of 2 from the buyer: settled, 1 still to buy", v["total_qty"] == 1 and v["purchased_qty"] == 0)
check("that buyer told received early", mylist(mom)[str(mugs)]["outcome"] == "delivered")
check("settled buyer can't overwrite their record by buying again", mom.fails("select buy_item(%s, 1, %s)", (mugs, future)))
step.q("select buy_item(%s, 1, %s)", (mugs, future))
check("someone else can buy the one still wanted", vlist(cait, "sister")[str(mugs)]["purchased_qty"] == 1)

print("Undo + anon")
cait.q("select buy_item(%s, 1, %s)", (book, future))
cait.q("select unbuy_item(%s)", (book,))
check("uncheck frees the item", vlist(step, "sister")[str(book)]["purchased_qty"] == 0)
check("anon cannot read lists", anon.fails("select * from viewer_list(%s)", (U['sister'],)))
check("anon cannot read items", anon.fails("select * from items"))
check("anon can ping (keep-alive)", anon.one("select ping()") == 1)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
