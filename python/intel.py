"""Clues, for Intel tables (Jimmy's Table, join code JIMMY12, daily 22:00 UTC).

A clue is a yes/no question about cards still to come ("Is there an eagle in
the next 3 cards?"). Plain counting assumes every order of the unrevealed
cards is equally likely; an answer rules some orders out. So:

  1. shuffle the unrevealed cards many times,
  2. keep the shuffles that agree with every answer you hold,
  3. the next card's odds are how often each card comes next in the survivors.

That's card_odds(). strategy.py bets on those odds instead of plain counts.

Which clue to buy: choose_clue() asks, for each clue you can afford, how much
better your best bet would be after hearing the answer (both answers, weighted
by how likely each is), over the next few cards, and buys the clue with the
most improvement per IP. IP costs no chips and can't be banked past 50, so a
clue that helps at all is usually worth buying.

Full rules: https://play.zoagames.com/agent-docs (Intel section).
"""
import random

COLORS = ["blue", "green", "yellow", "red"]
SHAPES = ["lion", "man", "ox", "eagle"]
DECK_LEN = 19
FULL = [{"color": c, "shape": s, "wild": False} for c in COLORS for s in SHAPES] + [{"wild": True}] * 3


def key_of(c):
    return "wild" if c.get("wild") else f"x:{c['color']}:{c['shape']}"


# ---------- the rules of a clue (same as the server's) ----------
def hit(card, t):
    if t["type"] == "wild":
        return bool(card.get("wild"))
    if card.get("wild"):
        return False  # a wild has no color and no character
    if t["type"] == "character":
        return card.get("shape") == t["value"]
    if t["type"] == "color":
        return card.get("color") == t["value"]
    c, s = str(t["value"]).split(":")
    return card.get("color") == c and card.get("shape") == s


def holds(spec, cards):
    """does the clue hold for the cards in its window?"""
    f = spec["family"]
    if f in ("next-split", "ahead-split"):
        c = cards[0] if cards else None
        return bool(c) and not c.get("wild") and (c.get("color") if spec["attr"] == "color" else c.get("shape")) in spec["values"]
    if f == "count":
        return sum(1 for c in cards if hit(c, spec["target"])) >= spec.get("atLeast", 1)
    if f == "race":  # first before second; first never shows -> no
        for c in cards:
            if hit(c, spec["first"]):
                return True
            if hit(c, spec["second"]):
                return False
        return False
    if f == "majority":  # a tie is no
        a = sum(1 for c in cards if not c.get("wild") and c.get("color") == spec["more"])
        b = sum(1 for c in cards if not c.get("wild") and c.get("color") == spec["than"])
        return a > b
    return any(hit(c, spec["target"]) for c in cards)  # the presence / window families


def window_at(spec, revealed):
    """the cards (1-based positions) a clue covers if bought with `revealed` cards already out"""
    w = spec["window"]
    if w.get("offset") is not None:
        return revealed + w["offset"], revealed + w["offset"]
    if w.get("n") is None:
        return revealed + 1, DECK_LEN
    return revealed + 1, revealed + w["n"]


# ---------- belief: shuffles that agree with your answers ----------
def unrevealed(history):
    left = list(FULL)
    for c in history:
        k = key_of(c)
        for i, x in enumerate(left):
            if key_of(x) == k:
                left.pop(i)
                break
    return left


def answers(g, extra=()):
    """answers you hold, with their spec (extra: answers from unlock acks the state hasn't caught up with)"""
    intel = g.get("intel") or {}
    menu = {m["clueId"]: m for m in intel.get("menu", [])}
    seen, out = set(), []
    for u in list((intel.get("you") or {}).get("unlocked") or []) + list(extra):
        m = menu.get(u["clueId"])
        if not m or u["clueId"] in seen:
            continue
        seen.add(u["clueId"])
        out.append((m["spec"], u["window"]["from"], u["window"]["to"], u["answer"] == "yes"))
    return out


def samples(g, extra=(), want=1200, tries=30000):
    """orders of the unrevealed cards that agree with every answer (None: no answers, or too few survivors)"""
    held = answers(g, extra)
    if not held:
        return None
    pos, left, out = len(g["history"]), unrevealed(g["history"]), []
    for _ in range(tries):
        if len(out) >= want:
            break
        order = random.sample(left, len(left))
        if all(holds(spec, order[max(0, a - 1 - pos):max(0, b - pos)]) == yes for spec, a, b, yes in held):
            out.append(order)
    return out if len(out) >= 60 else None


def odds_at(orders, offset=0):
    """odds of each exact card / wild at `offset` cards ahead (0 = the next card)"""
    p = {}
    for o in orders:
        if offset < len(o):
            k = key_of(o[offset])
            p[k] = p.get(k, 0) + 1 / len(orders)
    return p


def card_odds(g, extra=()):
    """next-card odds from your answers, as "cards left" weights (what strategy.py uses), or None to count plainly"""
    s = samples(g, extra)
    if not s:
        return None
    p, n, plain = odds_at(s, 0), max(1, g["deckLeft"]), unrevealed(g["history"])
    # Sampling is noisy with few survivors: lean on plain counting in proportion (w),
    # and never read a card as certain or impossible unless counting says so.
    w = len(s) / (len(s) + 150)
    left = {f"x:{c}:{sh}": 0 for c in COLORS for sh in SHAPES}
    left["wild"] = 0
    for k in left:
        in_deck = sum(1 for c in plain if key_of(c) == k)
        q = w * p.get(k, 0) + (1 - w) * in_deck / n
        left[k] = min(0.97, max(0.003, q)) * n if in_deck else 0
    return left


# ---------- which clue to buy ----------
def _pay(zone):
    return 5 if zone == "wild" else 10 if zone.startswith("x:") else 2


def _best_edge(p):
    """the best edge (expected profit per 1 risked) on a card distribution; 0 if nothing is worth betting"""
    z = dict(p)
    for c in COLORS:
        z[f"c:{c}"] = sum(p.get(f"x:{c}:{s}", 0) for s in SHAPES)
    for s in SHAPES:
        z[f"s:{s}"] = sum(p.get(f"x:{c}:{s}", 0) for c in COLORS)
    return max([0] + [q * _pay(k) - (1 - q) for k, q in z.items()])


AHEAD = [1, 0.6, 0.35]  # how much the next few cards count


def choose_clue(g, extra=(), min_gain_per_ip=0.004):
    """the clue worth buying now (its clueId), or None"""
    intel = g.get("intel") or {}
    you = intel.get("you")
    if not intel.get("windowOpen") or not you:
        return None
    have = {u["clueId"] for u in list(you.get("unlocked") or []) + list(extra)}
    menu = [m for m in intel.get("menu", []) if m.get("status") == "live" and m.get("available") and m["clueId"] not in have and m["price"] <= you["ip"]]
    if not menu:
        return None
    pos = len(g["history"])
    base = samples(g, extra) or [random.sample(unrevealed(g["history"]), 19 - pos) for _ in range(1000)]

    def value(orders):
        return sum(w * _best_edge(odds_at(orders, j)) for j, w in enumerate(AHEAD) if j < g["deckLeft"] and orders)

    now, pick = value(base), None
    for m in menu:
        a, b = window_at(m["spec"], pos)
        if b > DECK_LEN:
            continue
        yes, no = [], []
        for o in base:
            (yes if holds(m["spec"], o[a - 1 - pos:b - pos]) else no).append(o)
        after = len(yes) / len(base) * value(yes) + len(no) / len(base) * value(no)
        score = (after - now) / m["price"]
        if score > min_gain_per_ip and (not pick or score > pick[1]):
            pick = (m["clueId"], score)
    return pick[0] if pick else None
