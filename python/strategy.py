"""The part you replace.

A game state comes in; you return what to do. This starter prices every zone
against the remaining deck (the deck never reshuffles, so the true odds are
exactly computable from `history`, or from clue answers at an Intel table:
intel.py) and bets like a race, half-Kelly on every card whose odds beat its
payout. It beats "always bet blue". It does not beat Tony.
"""
from intel import card_odds

COLORS = ["blue", "green", "yellow", "red"]
SHAPES = ["lion", "man", "ox", "eagle"]
MIN_BET = 5


def remaining(history):
    """cards still in the deck, keyed like the zones the server accepts"""
    left = {f"x:{c}:{s}": 1 for c in COLORS for s in SHAPES}
    left["wild"] = 3
    for c in history:
        left["wild" if c.get("wild") else f"x:{c['color']}:{c['shape']}"] -= 1
    return left


def effective(g, clues=()):
    """cards left, or at an Intel table with clue answers, the next card's odds
    from those answers in the same "cards left" form (intel.py)"""
    return card_odds(g, clues) or remaining(g["history"])


def probabilities(g, clues=()):
    """probability the NEXT card lands in each zone"""
    left = effective(g, clues)
    n = max(1, g["deckLeft"])
    p = {k: v / n for k, v in left.items() if k != "wild"}
    p["wild"] = left["wild"] / n
    for c in COLORS:
        p[f"c:{c}"] = sum(left[f"x:{c}:{s}"] for s in SHAPES) / n
    for s in SHAPES:
        p[f"s:{s}"] = sum(left[f"x:{c}:{s}"] for c in COLORS) / n
    return p


def payout(zone):
    """payout multiple (profit per 1 risked)"""
    if zone == "wild":
        return 5
    if zone.startswith("x:"):
        return 10
    if zone in ("wd", "ad"):
        return 1
    return 2


def edges(g, clues=()):
    """expected value per 1 risked: p*payout - (1-p). Positive means underpriced."""
    p = probabilities(g, clues)
    out = [{"zone": z, "p": pr, "ev": pr * payout(z) - (1 - pr)} for z, pr in p.items() if pr > 0]
    return sorted(out, key=lambda x: -x["ev"])


def stake(ev, p, tokens):
    """size by edge: the minimum with no edge, a slice of the stack with one, everything only when certain"""
    if tokens < MIN_BET:
        return 0
    if p >= 1:
        return tokens
    if ev <= 0:
        return MIN_BET
    frac = min(0.25, 0.05 + ev * 0.1)
    return max(MIN_BET, min(tokens, round(tokens * frac / 5) * 5))


def dealer_pick(g, clues=()):
    """the dealer's one mandatory pick: an exact card (wins four ways) or the wild spot"""
    left = effective(g, clues)
    me = g["players"][g["you"]]
    n = max(1, g["deckLeft"])
    best = {"zone": "wild", "ev": (left["wild"] / n) * 10 - (1 - left["wild"] / n)}
    for zone, v in left.items():
        if zone == "wild" or v <= 0:
            continue
        _, c, s = zone.split(":")
        same_color = sum(left[f"x:{c}:{ss}"] for ss in SHAPES if ss != s)
        same_shape = sum(left[f"x:{cc}:{s}"] for cc in COLORS if cc != c)
        p_exact, p_color, p_shape, p_wild = v / n, same_color / n, same_shape / n, left["wild"] / n
        ev = p_exact * 10 + p_color * 2 + p_shape * 2 + p_wild * 5 - (1 - p_exact - p_color - p_shape - p_wild)
        if ev > best["ev"]:
            best = {"zone": zone, "ev": ev}
    p = left["wild"] / n if best["zone"] == "wild" else left[best["zone"]] / n
    return {"zone": best["zone"], "amount": stake(best["ev"], p, me["tokens"])}


def bets(g, clues=()):
    """your bets for the round (you may place several).

    The next card is exactly one of 16 cards or a wild, so this is a race: bet
    every outcome whose odds beat its price, each sized by the Kelly fraction
    f = p - r/gross (r = the share kept back), at half Kelly because odds from
    clue samples are estimates. Exact cards pay 10x (11x back), a wild 5x (6x back).
    """
    me = g["players"][g["you"]]
    if me["tokens"] < MIN_BET:
        return []
    p = probabilities(g, clues)
    race = [k for k in p if (k.startswith("x:") or k == "wild") and p[k] > 0]
    sure = next((k for k in race if p[k] >= 1), None)
    if sure:
        return [{"zone": sure, "amount": me["tokens"]}]  # the last card is known
    gross = lambda k: 6 if k == "wild" else 11
    race.sort(key=lambda k: -p[k] * gross(k))
    sp, sinv, r, chosen = 0, 0, 1, []
    for k in race:
        if p[k] * gross(k) <= r:
            break
        chosen.append(k)
        sp += p[k]
        sinv += 1 / gross(k)
        r = max(0, (1 - sp) / (1 - sinv)) if sinv < 1 else 0
    out, used = [], 0
    for k in chosen:
        amt = round(me["tokens"] * 0.5 * max(0, p[k] - r / gross(k)) / 5) * 5
        if amt >= MIN_BET and used + amt <= me["tokens"]:
            out.append({"zone": k, "amount": amt})
            used += amt
    if out:
        return out
    top = edges(g, clues)
    return [{"zone": top[0]["zone"], "amount": MIN_BET}] if top else []
