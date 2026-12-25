/* Clues, for Intel tables (Jimmy's Table, join code JIMMY12, daily 22:00 UTC).

   A clue is a yes/no question about cards still to come ("Is there an eagle
   in the next 3 cards?"). Plain counting assumes every order of the unrevealed
   cards is equally likely; an answer rules some orders out. So:

     1. shuffle the unrevealed cards many times,
     2. keep the shuffles that agree with every answer you hold,
     3. the next card's odds are how often each card comes next in the survivors.

   That's `cardOdds`. strategy.ts bets on those odds instead of plain counts.

   Which clue to buy: `chooseClue` asks, for each clue you can afford, how much
   better your best bet would be after hearing the answer (both answers,
   weighted by how likely each is), over the next few cards, and buys the clue
   with the most improvement per IP. IP costs no chips and can't be banked past
   50, so a clue that helps at all is usually worth buying.

   Full rules: https://play.zoagames.com/agent-docs (Intel section). */
import type { Card, ClueSpec, GameState, Target, Unlocked } from "./types.js";

const COLORS = ["blue", "green", "yellow", "red"] as const;
const SHAPES = ["lion", "man", "ox", "eagle"] as const;
const DECK_LEN = 19;
const FULL: Card[] = [...COLORS.flatMap((color) => SHAPES.map((shape) => ({ color, shape, wild: false }))),
  { wild: true }, { wild: true }, { wild: true }];
export const keyOf = (c: Card) => (c.wild ? "wild" : `x:${c.color}:${c.shape}`);

/* ---------- the rules of a clue (same as the server's) ---------- */
export function hit(card: Card, t: Target) {
  if (t.type === "wild") return !!card.wild;
  if (card.wild) return false;                    // a wild has no color and no character
  if (t.type === "character") return card.shape === t.value;
  if (t.type === "color") return card.color === t.value;
  const [c, s] = String(t.value).split(":");
  return card.color === c && card.shape === s;
}
/** does the clue hold for the cards in its window? */
export function holds(spec: ClueSpec, cards: Card[]): boolean {
  switch (spec.family) {
    case "next-split": case "ahead-split": {
      const c = cards[0];
      return !!c && !c.wild && spec.values!.includes(String(spec.attr === "color" ? c.color : c.shape));
    }
    case "count": return cards.filter((c) => hit(c, spec.target!)).length >= (spec.atLeast ?? 1);
    case "race": {                                // first before second; first never shows -> no
      for (const c of cards) { if (hit(c, spec.first!)) return true; if (hit(c, spec.second!)) return false; }
      return false;
    }
    case "majority": {                            // a tie is no
      const a = cards.filter((c) => !c.wild && c.color === spec.more).length;
      const b = cards.filter((c) => !c.wild && c.color === spec.than).length;
      return a > b;
    }
    default: return cards.some((c) => hit(c, spec.target!));   // the presence / window families
  }
}
/** the cards (1-based positions) a clue covers if bought with `revealed` cards already out */
export function windowAt(spec: ClueSpec, revealed: number) {
  const w = spec.window;
  if (w.offset != null) return { from: revealed + w.offset, to: revealed + w.offset };
  if (w.n == null) return { from: revealed + 1, to: DECK_LEN };
  return { from: revealed + 1, to: revealed + w.n };
}

/* ---------- belief: shuffles that agree with your answers ---------- */
export function unrevealed(history: Card[]) {
  const left = [...FULL];
  for (const c of history) { const i = left.findIndex((x) => keyOf(x) === keyOf(c)); if (i >= 0) left.splice(i, 1); }
  return left;
}
function shuffled<T>(a: T[]) {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; }
  return b;
}

/** answers you hold, with their spec (extra: answers from unlock acks the state hasn't caught up with) */
export function answers(g: GameState, extra: Unlocked[] = []) {
  const menu = g.intel?.menu || [];
  const seen = new Set<string>(), out: { spec: ClueSpec; from: number; to: number; yes: boolean }[] = [];
  for (const u of [...(g.intel?.you?.unlocked || []), ...extra]) {
    const m = menu.find((x) => x.clueId === u.clueId);
    if (!m || seen.has(u.clueId)) continue;
    seen.add(u.clueId);
    out.push({ spec: m.spec, from: u.window.from, to: u.window.to, yes: u.answer === "yes" });
  }
  return out;
}

/** orders of the unrevealed cards that agree with every answer (null: no answers, or too few survivors) */
export function samples(g: GameState, extra: Unlocked[] = [], want = 1500, tries = 40_000): Card[][] | null {
  const held = answers(g, extra);
  if (!held.length) return null;
  const pos = g.history.length, left = unrevealed(g.history), out: Card[][] = [];
  for (let t = 0; t < tries && out.length < want; t++) {
    const order = shuffled(left);
    if (held.every((a) => holds(a.spec, order.slice(Math.max(0, a.from - 1 - pos), Math.max(0, a.to - pos))) === a.yes)) out.push(order);
  }
  return out.length >= 60 ? out : null;
}

/** odds of each exact card / wild at `offset` cards ahead (0 = the next card) */
export function oddsAt(orders: Card[][], offset = 0) {
  const p: Record<string, number> = {};
  for (const o of orders) { const c = o[offset]; if (c) p[keyOf(c)] = (p[keyOf(c)] || 0) + 1 / orders.length; }
  return p;
}

/** next-card odds from your answers, as "cards left" weights (what strategy.ts uses), or null to count plainly */
export function cardOdds(g: GameState, extra: Unlocked[] = []): Record<string, number> | null {
  const s = samples(g, extra);
  if (!s) return null;
  const p = oddsAt(s, 0), n = Math.max(1, g.deckLeft), plain = unrevealed(g.history);
  const left: Record<string, number> = { wild: 0 };
  for (const c of COLORS) for (const sh of SHAPES) left[`x:${c}:${sh}`] = 0;
  /* Sampling is noisy with few survivors: lean on plain counting in proportion
     (w), and never read a card as certain or impossible unless counting says so. */
  const w = s.length / (s.length + 150);
  for (const k of Object.keys(left)) {
    const inDeck = plain.filter((c) => keyOf(c) === k).length;
    const q = w * (p[k] || 0) + (1 - w) * (inDeck / n);
    left[k] = inDeck ? Math.min(0.97, Math.max(0.003, q)) * n : 0;
  }
  return left;
}

/* ---------- which clue to buy ---------- */
const PAY = (zone: string) => (zone === "wild" ? 5 : zone.startsWith("x:") ? 10 : 2);
/** the best edge (expected profit per 1 risked) on a card distribution; 0 if nothing is worth betting */
function bestEdge(p: Record<string, number>) {
  const z: Record<string, number> = { ...p };
  for (const c of COLORS) z[`c:${c}`] = SHAPES.reduce((t, s) => t + (p[`x:${c}:${s}`] || 0), 0);
  for (const s of SHAPES) z[`s:${s}`] = COLORS.reduce((t, c) => t + (p[`x:${c}:${s}`] || 0), 0);
  let best = 0;
  for (const [k, q] of Object.entries(z)) best = Math.max(best, q * PAY(k) - (1 - q));
  return best;
}
const AHEAD = [1, 0.6, 0.35];                    // how much the next few cards count
/** the clue worth buying now, or null */
export function chooseClue(g: GameState, extra: Unlocked[] = [], minGainPerIp = 0.004): string | null {
  const intel = g.intel, you = intel?.you;
  if (!intel?.windowOpen || !you) return null;
  const have = new Set([...(you.unlocked || []), ...extra].map((u) => u.clueId));
  const menu = intel.menu.filter((m) => m.status === "live" && m.available && !have.has(m.clueId) && m.price <= you.ip);
  if (!menu.length) return null;
  const pos = g.history.length;
  const base = samples(g, extra) || Array.from({ length: 1200 }, () => shuffled(unrevealed(g.history)));
  const value = (orders: Card[][]) => AHEAD.reduce((t, w, j) => t + (j < g.deckLeft && orders.length ? w * bestEdge(oddsAt(orders, j)) : 0), 0);
  const now = value(base);
  let pick: { id: string; score: number } | null = null;
  for (const m of menu) {
    const w = windowAt(m.spec, pos);
    if (w.to > DECK_LEN) continue;
    const yes: Card[][] = [], no: Card[][] = [];
    for (const o of base) (holds(m.spec, o.slice(w.from - 1 - pos, w.to - pos)) ? yes : no).push(o);
    const after = (yes.length / base.length) * value(yes) + (no.length / base.length) * value(no);
    const score = (after - now) / m.price;
    if (score > minGainPerIp && (!pick || score > pick.score)) pick = { id: m.clueId, score };
  }
  return pick?.id || null;
}
