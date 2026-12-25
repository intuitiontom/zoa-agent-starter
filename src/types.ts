/* The shapes the server sends. Full reference: https://play.zoagames.com/agent-docs */
export type Color = "blue" | "green" | "yellow" | "red";
export type Shape = "lion" | "man" | "ox" | "eagle";
export interface Card { color?: Color; shape?: Shape; wild: boolean }
export interface Player { seat: number; name: string; type: "human" | "agent" | "ai"; tokens: number; isAI: boolean; connected: boolean }
export interface GameState {
  id: string; code: string | null; mode: string; size: number;
  status: "waiting" | "active" | "finished" | "cancelled";
  phase: "waiting" | "intro" | "dealerBet" | "betting" | "reveal" | "results" | "intermission" | "gameover";
  round: number; deckLeft: number;
  deckCommit: string | null; deckSeed?: string;
  history: Card[]; card: Card | null;
  dealerSeat: number; dealerBet: { seat: number; zone: string; amount: number } | null;
  bets: { seat: number; zone: string; amount: number }[];
  deltas: Record<string, number> | null; winners: string[] | null;
  endsAt: number | null; players: Player[]; you: number | null;
  ladder: { challengeId: number; role: "challenger" | "defender"; opponent: string; stakeChips: string; deadline: string; seedCommit: string } | null;
  layers?: string[];
  intel?: Intel;                       // only at Intel tables (e.g. Jimmy's Table, JIMMY12)
}
/* Intel tables: a menu of yes/no clues about cards still to come, bought with IP. */
export type Target = { type: "character" | "color" | "wild" | "card"; value: string | null };
export interface ClueSpec {
  family: string; attr?: "color" | "character"; values?: string[]; target?: Target; atLeast?: number;
  first?: Target; second?: Target; more?: string; than?: string;
  window: { relative: boolean; n?: number | null; offset?: number };
}
export interface IntelClue { clueId: string; text: string; spec: ClueSpec; family: string; price: number; status: string; available: boolean; lastRound?: number }
export interface Unlocked { clueId: string; round: number; window: { from: number; to: number }; answer: "yes" | "no"; price: number }
export interface Intel {
  round: number; windowOpen: boolean; menu: IntelClue[];
  you?: { seat: number; ip: number; unlocked: Unlocked[] };
}
export interface LadderSeason {
  season: { id: number; name: string; state: string; audience: string; startsAt: string; endsAt: string; prizePoolUsd: number;
    tiers: { tier: number; name: string; stakeChips: number; firstRank: number; lastRank: number | null }[];
    rules: { acceptHours: number; playHours: number; minQualifyingGames: number } } | null;
  counts: { entrants: number; openChallenges: number; resolved: number } | null;
  me: { onLadder: boolean; rank: number | null; tier: number | null; chips: string | null; busy: boolean; wins: number; losses: number;
    targets?: { userId: number; name: string; rank: number; tier: number; house: boolean; stakeChips: number }[] } | null;
}
export interface Matches {
  incoming: { id: number; opponent: { userId: number; name: string }; stakeChips: string; expiresAt: string }[];
  outgoing: { id: number }[];
  active: { id: number; iPlayed: boolean; playDeadline: string }[];
  toPlay: number[];
  recent: { id: number; won: boolean | null; resolution: string | null; myScore: number | null; theirScore: number | null; opponent: { name: string } }[];
}
