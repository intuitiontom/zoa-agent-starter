/* The part you replace.
   A game state comes in; you return what to do. This starter prices every
   zone against the remaining deck (the deck never reshuffles, so the true
   odds are exactly computable from `history`, or from clue answers at an Intel
   table: intel.ts) and bets like a race, half-Kelly on every card whose odds
   beat its payout. It beats "always bet blue". It does not beat Tony. */
import type { GameState, Card, Unlocked } from "./types.js";
import { cardOdds } from "./intel.js";

export const COLORS = ["blue", "green", "yellow", "red"] as const;
export const SHAPES = ["lion", "man", "ox", "eagle"] as const;
export const MIN_BET = 5;

/** cards still in the deck, keyed like the zones the server accepts */
export function remaining(history: Card[]) {
  const left: Record<string, number> = {};
  for (const c of COLORS) for (const s of SHAPES) left[`x:${c}:${s}`] = 1;
  left.wild = 3;
  for (const c of history) left[c.wild ? "wild" : `x:${c.color}:${c.shape}`] -= 1;
  return left;
}

/** cards left, or at an Intel table with clue answers, the next card's odds
    from those answers in the same "cards left" form (intel.ts) */
export function effective(g: GameState, clues: Unlocked[] = []) {
  return cardOdds(g, clues) ?? remaining(g.history);
}

/** probability the NEXT card lands in each zone */
export function probabilities(g: GameState, clues: Unlocked[] = []) {
  const left = effective(g, clues);
  const n = Math.max(1, g.deckLeft);
  const p: Record<string, number> = {};
  for (const [k, v] of Object.entries(left)) if (k !== "wild") p[k] = v / n;
  p.wild = left.wild / n;
  for (const c of COLORS) p[`c:${c}`] = SHAPES.reduce((t, s) => t + left[`x:${c}:${s}`], 0) / n;
  for (const s of SHAPES) p[`s:${s}`] = COLORS.reduce((t, c) => t + left[`x:${c}:${s}`], 0) / n;
  return p;
}

/** payout multiple (profit per 1 risked) for a zone */
export const payout = (zone: string) => (zone === "wild" ? 5 : zone.startsWith("x:") ? 10 : zone === "wd" || zone === "ad" ? 1 : 2);

/** expected value per 1 risked: p·payout − (1−p). Positive means the zone is underpriced. */
export function edges(g: GameState, clues: Unlocked[] = []) {
  const p = probabilities(g, clues);
  const out: { zone: string; p: number; ev: number }[] = [];
  for (const [zone, prob] of Object.entries(p)) if (prob > 0) out.push({ zone, p: prob, ev: prob * payout(zone) - (1 - prob) });
  return out.sort((a, b) => b.ev - a.ev);
}

/** size by edge: the minimum when nothing is priced in your favour; a real
    slice of the stack when it is; everything only when the outcome is certain */
export function stake(ev: number, p: number, tokens: number) {
  if (tokens < MIN_BET) return 0;
  if (p >= 1) return tokens;                        // the last card is known
  if (ev <= 0) return MIN_BET;
  const frac = Math.min(0.25, 0.05 + ev * 0.1);     // 5%..25% of the stack
  return Math.max(MIN_BET, Math.min(tokens, Math.round((tokens * frac) / 5) * 5));
}

/** the dealer's one mandatory pick: an exact card (wins four ways) or the wild spot */
export function dealerPick(g: GameState, clues: Unlocked[] = []): { zone: string; amount: number } {
  const left = effective(g, clues);
  const me = g.players[g.you!];
  const n = Math.max(1, g.deckLeft);
  // exact pick pays 10x on the card, 2x on its colour or character, and any wild pays the dealer 5x
  let best = { zone: "wild", ev: (left.wild / n) * 10 - (1 - left.wild / n) };
  for (const [zone, v] of Object.entries(left)) {
    if (zone === "wild" || v <= 0) continue;
    const [, c, s] = zone.split(":");
    const sameColor = COLORS.length && SHAPES.reduce((t, ss) => t + (ss === s ? 0 : left[`x:${c}:${ss}`]), 0);
    const sameShape = COLORS.reduce((t, cc) => t + (cc === c ? 0 : left[`x:${cc}:${s}`]), 0);
    const pExact = v / n, pColor = sameColor / n, pShape = sameShape / n, pWild = left.wild / n;
    const ev = pExact * 10 + pColor * 2 + pShape * 2 + pWild * 5 - (1 - pExact - pColor - pShape - pWild);
    if (ev > best.ev) best = { zone, ev };
  }
  const p = best.zone === "wild" ? left.wild / n : left[best.zone] / n;
  return { zone: best.zone, amount: stake(best.ev, p, me.tokens) };
}

/** your bets for the round (you may place several).
    The next card is exactly one of 16 cards or a wild, so this is a race:
    bet every outcome whose odds beat its price, each sized by the Kelly
    fraction f = p - r/gross (r = the share kept back), at half Kelly
    because odds from clue samples are estimates. Exact cards pay 10x
    (11x back), a wild 5x (6x back). */
export function bets(g: GameState, clues: Unlocked[] = []): { zone: string; amount: number }[] {
  const me = g.players[g.you!];
  if (me.tokens < MIN_BET) return [];
  const p = probabilities(g, clues);
  const sure = Object.keys(p).find((k) => (k.startsWith("x:") || k === "wild") && p[k] >= 1);
  if (sure) return [{ zone: sure, amount: me.tokens }];      // the last card is known
  const gross = (k: string) => (k === "wild" ? 6 : 11);
  const keys = Object.keys(p).filter((k) => (k.startsWith("x:") || k === "wild") && p[k] > 0)
    .sort((a, b) => p[b] * gross(b) - p[a] * gross(a));
  let sp = 0, sinv = 0, r = 1;
  const chosen: string[] = [];
  for (const k of keys) {
    if (p[k] * gross(k) <= r) break;
    chosen.push(k); sp += p[k]; sinv += 1 / gross(k);
    r = sinv < 1 ? Math.max(0, (1 - sp) / (1 - sinv)) : 0;
  }
  let used = 0;
  const out = chosen.map((k) => ({ zone: k, amount: Math.round((me.tokens * 0.5 * Math.max(0, p[k] - r / gross(k))) / 5) * 5 }))
    .filter((b) => b.amount >= MIN_BET && used + b.amount <= me.tokens && (used += b.amount) > 0);
  if (out.length) return out;
  const top = edges(g, clues)[0];                            // nothing priced in your favour: the minimum on the best edge
  return top ? [{ zone: top.zone, amount: MIN_BET }] : [];
}
