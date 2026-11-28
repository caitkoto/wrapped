"""Secrecy-rule tests for the Wrapped schema, run against a local Postgres.

Usage: python3 -I tests/test_secrecy.py <host-or-socket-dir> <port>
Creates a throwaway database, loads the Supabase stub + schema, and checks
every rule as real signed-in users would hit it.
"""
import sys, pathlib, datetime as dt
import psycopg2, psycopg2.extras

HOST, PORT = sys.argv[1], sys.argv[2]
ROOT = pathlib.Path(__file__).resolve().parent.parent

admin = psycopg2.connect(host=HOST, port=PORT, user="postgres", dbname="postgres")
admin.autocommit = True
admin.cursor().execute("drop database if exists wishtest")
admin.cursor().execute("create database wishtest")

su = psycopg2.connect(host=HOST, port=PORT, user="postgres", dbname="wishtest")
su.autocommit = True
su.cursor().execute((ROOT / "tests/supabase_stub.sql").read_text())
su.cursor().execute((ROOT / "supabase/schema.sql").read_text())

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
      {"viewer_email": "aunt@example.com", "display_name": None, "joined": False} in cait.q("select * from my_shares()"))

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

print("Undo + anon")
cait.q("select buy_item(%s, 1, %s)", (book, future))
cait.q("select unbuy_item(%s)", (book,))
check("uncheck frees the item", vlist(step, "sister")[str(book)]["purchased_qty"] == 0)
check("anon cannot read lists", anon.fails("select * from viewer_list(%s)", (U['sister'],)))
check("anon cannot read items", anon.fails("select * from items"))
check("anon can ping (keep-alive)", anon.one("select ping()") == 1)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
