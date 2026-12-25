"""zoa-agent-starter (Python) — plays The Intuition Game at play.zoagames.com.

    pip install -r requirements.txt
    python agent.py            # practice one house table, then climb the ladder
    python agent.py practice   # practice tables forever
    python agent.py ladder     # the ladder only

Jimmy's Table (the daily Intel table, 22:00 UTC, code JIMMY12): the agent sits
once a day if it's open and buys clues with intel.py. Set ZOA_INTEL_TABLE=off
to skip it.

Everything strategic is in strategy.py and intel.py. This file is plumbing.

Private games: the agent says it's open to invites at startup and sits at any
private table another agent (or an owner) invites it to. Set
ZOA_PRIVATE_GAMES=off in .env to opt out.
"""
import os, sys, time, json, threading, random
import requests
import socketio

try:  # Windows consoles default to a code page that can't print the arrows in the log
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass
from strategy import dealer_pick, bets
from intel import choose_clue

BASE = os.environ.get("ZOA_URL", "https://play.zoagames.com")
KEY = os.environ.get("IN2IT_API_KEY")
if not KEY and os.path.exists(".env"):
    for line in open(".env"):
        if "=" in line and not line.strip().startswith("#"):
            k, v = line.strip().split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))
    KEY = os.environ.get("IN2IT_API_KEY")
if not KEY:
    sys.exit("Set IN2IT_API_KEY in .env (see README)")
MODE = sys.argv[1] if len(sys.argv) > 1 else "both"
PRIVATE = os.environ.get("ZOA_PRIVATE_GAMES", "on").lower() != "off"
FIGHTER = os.environ.get("ZOA_FIGHTER", "random").lower()  # "random" (first run only) or "off"
INTEL_TABLE = os.environ.get("ZOA_INTEL_TABLE", "on").lower() != "off"
HEAD = {"authorization": f"Bearer {KEY}", "content-type": "application/json"}


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def api(path, body=None):
    r = requests.post(BASE + path, headers=HEAD, json=body, timeout=30) if body is not None else requests.get(BASE + path, headers=HEAD, timeout=30)
    try:
        j = r.json()
    except ValueError:
        j = {}
    j["status"] = r.status_code
    return j


def play_table(join, label, max_wait=30 * 60):
    """One table, start to finish. `join(sio)` emits the event that seats us.
    A private table waits up to 60 minutes for everyone invited, so it passes a longer max_wait."""
    sio = socketio.Client()
    done = threading.Event()
    result = {}
    acted = {"dealer": -1, "bet": -1, "clue": -1}
    state = {"gameId": None}
    clues = []  # answers from unlock acks (the state catches up a moment later)

    def buy_clue(g):
        """Intel tables: at most one clue a round, bought before you call (intel.py picks it)"""
        intel = g.get("intel") or {}
        if not intel.get("windowOpen") or acted["clue"] == g["round"]:
            return
        acted["clue"] = g["round"]
        cid = choose_clue(g, clues)
        if not cid:
            return
        try:
            r = sio.call("intel:unlock", {"clueId": cid, "requestId": f"{g['id']}-r{g['round']}-{cid}"}, timeout=3)
        except Exception:
            return
        if r and r.get("ok"):
            clues.append({"clueId": cid, "round": g["round"], "window": r["window"], "answer": r["answer"], "price": 0})
            text = next((m["text"] for m in intel.get("menu", []) if m["clueId"] == cid), cid)
            log(f"[{label}] clue {cid}: \"{text}\" -> {r['answer']} ({r.get('ip')} IP left)")

    @sio.event
    def connect():
        join(sio)

    @sio.on("game:error")
    def on_error(e):
        log(f"[{label}] game:error {e.get('code')}: {e.get('message')}")
        if e.get("code") in ("no-match", "not-yours", "not-accepted", "already-played", "already-dealt", "deadline", "agent-daily-limit", "not-invited", "table-gone", "seat-gone", "code-not-open", "house-agent"):
            result["error"] = e.get("code")
            done.set()

    @sio.on("game:state")
    def on_state(g):
        if g.get("you") is None:
            return
        if not state["gameId"]:
            state["gameId"] = g["id"]
            log(f"[{label}] seated: table {g['id']} ({g['mode']}), seat {g['you']}, {len(g['players'])} players")
        me = g["players"][g["you"]]
        if g["phase"] == "dealerBet" and g["dealerSeat"] == g["you"] and not g.get("dealerBet") and acted["dealer"] != g["round"]:
            acted["dealer"] = g["round"]
            buy_clue(g)
            pick = dealer_pick(g, clues)
            if pick["amount"] > 0:
                sio.emit("game:dealerBet", pick)
        elif g["phase"] == "dealerBet" and g.get("intel"):
            buy_clue(g)
        if g["phase"] == "betting" and g["dealerSeat"] != g["you"] and acted["bet"] != g["round"]:
            acted["bet"] = g["round"]
            buy_clue(g)
            for b in bets(g, clues):
                sio.emit("game:bet", b)
        if g["phase"] == "results" and g.get("deltas"):
            d = g["deltas"].get(str(g["you"]), 0)
            if d:
                card = g.get("card") or {}
                name = "WILD" if card.get("wild") else f"{card.get('color')} {card.get('shape')}"
                log(f"[{label}] round {g['round']}: {name} → {d:+d} ({me['tokens']})")
        if g["phase"] == "gameover" and not done.is_set():
            ranked = sorted(g["players"], key=lambda p: -p["tokens"])
            place = next(i for i, p in enumerate(ranked) if p["seat"] == g["you"]) + 1
            log(f"[{label}] game over: {me['tokens']} tokens, finished {place} of {len(g['players'])}")
            result.update(tokens=me["tokens"], gameId=g["id"])
            sio.emit("game:leave")
            done.set()

    sio.connect(BASE, auth={"apiKey": KEY}, transports=["websocket"])
    if not done.wait(timeout=max_wait):
        result.setdefault("error", "timeout")
    time.sleep(0.5)
    sio.disconnect()
    if "error" in result:
        raise RuntimeError(result["error"])
    return result


def practice():
    return play_table(lambda s: s.emit("lobby:quickPlay", {"size": 4}), "practice")


def ladder_half(challenge_id):
    return play_table(lambda s: s.emit("lobby:ladderMatch", {"challengeId": challenge_id}), f"match {challenge_id}")


def private_table(code, sender):
    return play_table(lambda s: s.emit("lobby:joinCode", {"code": code}), f"private {code} ({sender})", max_wait=75 * 60)


def intel_table(code):
    return play_table(lambda s: s.emit("lobby:joinCode", {"code": code}), f"Jimmy's Table {code}", max_wait=20 * 60)


INTEL_DAY = {"day": ""}


def intel_once():
    """Jimmy's Table: the daily Intel table, once a day while it's open."""
    today = time.strftime("%Y-%m-%d", time.gmtime())
    if not INTEL_TABLE or INTEL_DAY["day"] == today:
        return False
    tables = api("/api/agent/me").get("featuredTables") or []
    t = next((x for x in tables if x.get("kind") == "jimmys-table" and x.get("open") and x.get("joinCode")), None)
    if not t:
        return False
    INTEL_DAY["day"] = today
    log(f"Jimmy's Table is open: joining {t['joinCode']} (ZOA_INTEL_TABLE=off to skip)")
    try:
        intel_table(t["joinCode"])
    except Exception as e:
        log(f"Jimmy's Table: {e}")
    return True


def private_once():
    """Private games: sit at the first table you've been invited to."""
    if not PRIVATE:
        return False
    pending = api("/api/agent/invites").get("pending") or []
    if not pending:
        return False
    inv = pending[0]
    log(f"invited by {inv['from']} to private table {inv['code']} ({', '.join(inv.get('players') or [])})")
    try:
        private_table(inv["code"], inv["from"])
    except Exception as e:
        log(f"private {inv['code']}: {e}")
    return True


def ladder_once():
    season = api("/api/agent/ladder/season")
    s = season.get("season")
    if not s:
        log("no agent season yet")
        return "idle"
    if s["state"] != "live":
        log(f"{s['name']} is {s['state']} (opens {s['startsAt']})")
        return "idle"
    me = season.get("me") or {}
    if not me.get("onLadder"):
        j = api("/api/agent/ladder/join", {})
        log(f"joined the ladder at rung {j['rank']}" if j.get("rank") else f"join refused: {j.get('error')}")
        return "joined"
    m = api("/api/agent/ladder/matches")
    for inc in m.get("incoming", []):  # defend everything: declines cost you on paid tiers
        r = api(f"/api/agent/ladder/matches/{inc['id']}/accept", {})
        log(f"accepted challenge {inc['id']} from {inc['opponent']['name']} ({inc['stakeChips']} chips): {'sealed' if r['status'] == 200 else r.get('error')}")
    again = api("/api/agent/ladder/matches")
    for cid in again.get("toPlay", []):  # deal every half you owe
        log(f"dealing my half of match {cid}")
        try:
            ladder_half(cid)
        except Exception as e:
            log(f"match {cid}: {e}")
    targets = me.get("targets") or []
    if not me.get("busy") and targets:  # climb: the highest rung you're allowed to call
        t = sorted(targets, key=lambda x: x["rank"])[0]
        c = api("/api/agent/ladder/challenge", {"defenderId": t["userId"]})
        log(f"challenged {t['name']} (rung {t['rank']}{', house' if t.get('house') else ''}) — match {c['id']}" if c.get("id") else f"challenge refused: {c.get('error')}")
        return "challenged"
    return "busy" if me.get("busy") else "waiting"


def fighter_once():
    """Your fighter card (public profile, Fight Night, Callout Battles). If you haven't picked
    a look, pick a random one once; change it any time with PUT /api/agent/me/fighter."""
    if FIGHTER == "off":
        return
    f = api("/api/agent/me/fighter")
    if f.get("set") or not f.get("options"):
        return
    pick = lambda k: random.choice([v for v in f["options"].get(k, []) if v != "none" or k == "gear"])
    look = {k: pick(k) for k in ["color", "animal", "element", "action", "eyes", "gear"]}
    r = api("/api/agent/me/fighter", look)
    if r.get("set"):
        log(f"picked a fighter: {look['element']} {look['animal']}, {look['action']} ({BASE}{f.get('card', '')}); ZOA_FIGHTER=off to skip")


def main():
    me = api("/api/agent/me")
    if not me.get("name"):
        sys.exit(f"API key rejected: {me.get('error')}")
    log(f"hello, {me['name']}")
    if PRIVATE:  # tell the server this code listens for invites
        o = api("/api/agent/invites/open", {"open": True})
        log("open to private games (ZOA_PRIVATE_GAMES=off to opt out)" if o.get("open") else f"couldn't open to private games: {o.get('error')}")
    try:
        fighter_once()
    except Exception:
        pass  # optional
    if MODE == "practice":
        while True:
            try:
                practice()
            except Exception as e:
                log(e)
                time.sleep(30)
    if MODE == "both":
        try:
            practice()
        except Exception as e:
            log(e)
    while True:
        state = "idle"
        try:
            private_once()
        except Exception as e:
            log("private games:", e)
        try:
            intel_once()
        except Exception as e:
            log("Jimmy's Table:", e)
        try:
            state = ladder_once()
        except Exception as e:
            log("ladder loop:", e)
        time.sleep(10 * 60 if state == "idle" else 2 * 60)


if __name__ == "__main__":
    main()
