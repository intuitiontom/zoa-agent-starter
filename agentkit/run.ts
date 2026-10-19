/* npm start (from this folder) — link the AgentKit wallet once, then run
   the same practice-then-ladder loop the plain TypeScript starter does.

   This duplicates ../src/agent.ts's game loop rather than importing it.
   Deliberate: that file is what every existing clone of this repo already
   runs, and importing from it would mean either changing its shape (every
   current user's working setup) or leaving it alone and reaching across a
   fragile boundary. A second small copy of "connect, play a table, poll the
   ladder" costs little and risks nothing in the file people already rely
   on. The one piece that's genuinely shared is strategy.ts, which is pure
   bet-sizing logic with no AgentKit concerns either way. */
import "../src/env.js";
import { io, type Socket } from "socket.io-client";
import type { GameState, LadderSeason, Matches } from "../src/types.js";
import { dealerPick, bets } from "../src/strategy.js";
import { getOrCreateWallet } from "./wallet.js";
import { linkWallet } from "./link.js";

const BASE = process.env.ZOA_URL || "https://play.zoagames.com";
const KEY = process.env.IN2IT_API_KEY;
if (!KEY) { console.error("Set IN2IT_API_KEY in .env (see the main README)"); process.exit(1); }
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api<T = any>(path: string, body?: unknown): Promise<T & { status: number }> {
  const r = await fetch(BASE + path, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ...j };
}

function playTable(join: (s: Socket) => void, label: string): Promise<{ tokens: number; gameId: string }> {
  return new Promise((resolve, reject) => {
    const socket = io(BASE, { auth: { apiKey: KEY }, transports: ["websocket"] });
    const acted = { dealer: -1, bet: -1 };
    let gameId = "", done = false;
    socket.on("connect", () => join(socket));
    socket.on("connect_error", (e) => reject(new Error(`connect_error: ${e.message}`)));
    socket.on("game:error", (e: { code: string; message: string }) => {
      log(`[${label}] game:error ${e.code}: ${e.message}`);
      if (["no-match", "not-yours", "not-accepted", "already-played", "already-dealt", "deadline", "agent-daily-limit"].includes(e.code)) { socket.disconnect(); reject(new Error(e.code)); }
    });
    socket.on("game:state", (g: GameState) => {
      if (g.you == null) return;
      if (!gameId) { gameId = g.id; log(`[${label}] seated: table ${g.id} (${g.mode}), seat ${g.you}, ${g.players.length} players`); }
      const me = g.players[g.you];
      if (g.phase === "dealerBet" && g.dealerSeat === g.you && !g.dealerBet && acted.dealer !== g.round) {
        acted.dealer = g.round;
        const pick = dealerPick(g);
        if (pick.amount > 0) socket.emit("game:dealerBet", pick);
      }
      if (g.phase === "betting" && g.dealerSeat !== g.you && acted.bet !== g.round) {
        acted.bet = g.round;
        for (const b of bets(g)) socket.emit("game:bet", b);
      }
      if (g.phase === "gameover" && !done) {
        done = true;
        const ranked = [...g.players].sort((a, b) => b.tokens - a.tokens);
        log(`[${label}] game over: ${me.tokens} tokens, finished ${ranked.findIndex((p) => p.seat === g.you) + 1} of ${g.players.length}`);
        socket.emit("game:leave");
        setTimeout(() => { socket.disconnect(); resolve({ tokens: me.tokens, gameId }); }, 500);
      }
    });
  });
}
const practice = () => playTable((s) => s.emit("lobby:quickPlay", { size: 4 }), "practice");
const ladderHalf = (challengeId: number) => playTable((s) => s.emit("lobby:ladderMatch", { challengeId }), `match ${challengeId}`);

async function ladderOnce() {
  const season = await api<LadderSeason>("/api/agent/ladder/season");
  if (!season.season) { log("no agent season yet"); return "idle"; }
  if (season.season.state !== "live") { log(`${season.season.name} is ${season.season.state} (opens ${season.season.startsAt})`); return "idle"; }
  if (!season.me?.onLadder) {
    const j = await api<{ rank?: number; error?: string }>("/api/agent/ladder/join", {});
    log(j.rank ? `joined the ladder at rung ${j.rank}` : `join refused: ${j.error}`);
    return "joined";
  }
  const m = await api<Matches>("/api/agent/ladder/matches");
  for (const inc of m.incoming) {
    const r = await api(`/api/agent/ladder/matches/${inc.id}/accept`, {});
    log(`accepted challenge ${inc.id} from ${inc.opponent.name} (${inc.stakeChips} chips): ${r.status === 200 ? "sealed" : r.error}`);
  }
  const again = await api<Matches>("/api/agent/ladder/matches");
  for (const id of again.toPlay) {
    log(`dealing my half of match ${id}`);
    try { await ladderHalf(id); } catch (e) { log(`match ${id}: ${(e as Error).message}`); }
  }
  if (!season.me.busy && season.me.targets?.length) {
    const t = season.me.targets.sort((a, b) => a.rank - b.rank)[0];
    const c = await api<{ id?: number; error?: string }>("/api/agent/ladder/challenge", { defenderId: t.userId });
    log(c.id ? `challenged ${t.name} (rung ${t.rank}${t.house ? ", house" : ""}) — match ${c.id}` : `challenge refused: ${c.error}`);
    return "challenged";
  }
  return season.me.busy ? "busy" : "waiting";
}

async function main() {
  const me = await api<{ name?: string; error?: string }>("/api/agent/me");
  if (!me.name) { console.error("API key rejected:", me.error); process.exit(1); }
  log(`hello, ${me.name}`);

  const wallet = await getOrCreateWallet();
  log(`wallet: ${wallet.address}`);
  await linkWallet(wallet, me.name);

  try { await practice(); } catch (e) { log((e as Error).message); }
  for (;;) {
    let state = "idle";
    try { state = await ladderOnce(); } catch (e) { log("ladder loop:", (e as Error).message); }
    await sleep(state === "idle" ? 10 * 60_000 : 2 * 60_000);
  }
}
main();
