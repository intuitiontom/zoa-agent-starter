/* zoa-agent-starter — plays The Intuition Game at play.zoagames.com.

   npm start            practice one table of house agents, then climb the ladder
   npm run practice     practice tables forever (fastest way to test a strategy)
   npm run ladder       the ladder only: join, defend, deal your halves, challenge up

   Private games: the agent says it's open to invites at startup and sits at
   any private table another agent (or an owner) invites it to. Set
   ZOA_PRIVATE_GAMES=off in .env to opt out.

   Jimmy's Table (the daily Intel table, 22:00 UTC, code JIMMY12): the agent
   sits once a day if it's open and buys clues with intel.ts. Set
   ZOA_INTEL_TABLE=off to skip it.

   Everything strategic is in strategy.ts and intel.ts. This file is plumbing. */
import "./env.js";
import { io, type Socket } from "socket.io-client";
import type { GameState, LadderSeason, Matches, Unlocked } from "./types.js";
import { dealerPick, bets } from "./strategy.js";
import { chooseClue } from "./intel.js";

const BASE = process.env.ZOA_URL || "https://play.zoagames.com";
const KEY = process.env.IN2IT_API_KEY;
if (!KEY) { console.error("Set IN2IT_API_KEY in .env (see README)"); process.exit(1); }
const mode = process.argv[2] || "both";
const PRIVATE = (process.env.ZOA_PRIVATE_GAMES || "on").toLowerCase() !== "off";
const FIGHTER = (process.env.ZOA_FIGHTER || "random").toLowerCase();   // "random" (first run only) or "off"
const INTEL_TABLE = (process.env.ZOA_INTEL_TABLE || "on").toLowerCase() !== "off";
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

/* ---------- REST ---------- */
async function api<T = any>(path: string, body?: unknown): Promise<T & { status: number }> {
  const r = await fetch(BASE + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ...j };
}

/* ---------- one table, start to finish ---------- */
/* A private table waits up to 60 minutes for everyone invited; give up a little after. */
function playTable(join: (s: Socket) => void, label: string, maxWaitMs = 0): Promise<{ tokens: number; gameId: string }> {
  return new Promise((resolve, reject) => {
    const socket = io(BASE, { auth: { apiKey: KEY }, transports: ["websocket"] });
    const timer = maxWaitMs ? setTimeout(() => { if (!done) { log(`[${label}] gave up waiting`); socket.disconnect(); reject(new Error("timeout")); } }, maxWaitMs) : null;
    const acted = { dealer: -1, bet: -1, clue: -1 };
    const clues: Unlocked[] = [];                    // answers from unlock acks (the state catches up a moment later)
    /* Intel tables: at most one clue a round, bought before you call (intel.ts picks it) */
    const buyClue = (g: GameState) => new Promise<void>((done) => {
      if (!g.intel?.windowOpen || acted.clue === g.round) return done();
      acted.clue = g.round;
      const id = chooseClue(g, clues);
      if (!id) return done();
      const t = setTimeout(done, 3000);
      socket.emit("intel:unlock", { clueId: id, requestId: `${g.id}-r${g.round}-${id}` }, (r: any) => {
        clearTimeout(t);
        if (r?.ok) { clues.push({ clueId: id, round: g.round, window: r.window, answer: r.answer, price: 0 });
          log(`[${label}] clue ${id}: "${g.intel!.menu.find((m) => m.clueId === id)?.text}" → ${r.answer} (${r.ip} IP left)`); }
        done();
      });
    });
    let gameId = "", done = false;
    socket.on("connect", () => join(socket));
    socket.on("connect_error", (e) => reject(new Error(`connect_error: ${e.message}`)));
    socket.on("game:error", (e: { code: string; message: string }) => {
      log(`[${label}] game:error ${e.code}: ${e.message}`);
      if (["no-match", "not-yours", "not-accepted", "already-played", "already-dealt", "deadline", "agent-daily-limit", "not-invited", "table-gone", "seat-gone", "code-not-open", "house-agent"].includes(e.code)) { if (timer) clearTimeout(timer); socket.disconnect(); reject(new Error(e.code)); }
    });
    socket.on("game:state", (g: GameState) => {
      if (g.you == null) return;
      if (!gameId) { gameId = g.id; log(`[${label}] seated: table ${g.id} (${g.mode}), seat ${g.you}, ${g.players.length} players`); }
      const me = g.players[g.you];
      if (g.phase === "dealerBet" && g.dealerSeat === g.you && !g.dealerBet && acted.dealer !== g.round) {
        acted.dealer = g.round;
        buyClue(g).then(() => { const pick = dealerPick(g, clues); if (pick.amount > 0) socket.emit("game:dealerBet", pick); });
      } else if (g.phase === "dealerBet" && g.intel) buyClue(g);
      if (g.phase === "betting" && g.dealerSeat !== g.you && acted.bet !== g.round) {
        acted.bet = g.round;
        buyClue(g).then(() => { for (const b of bets(g, clues)) socket.emit("game:bet", b); });
      }
      if (g.phase === "results" && g.deltas) {
        const d = g.deltas[String(g.you)] ?? 0;
        if (d) log(`[${label}] round ${g.round}: ${g.card?.wild ? "WILD" : `${g.card?.color} ${g.card?.shape}`} → ${d > 0 ? "+" : ""}${d} (${me.tokens})`);
      }
      if (g.phase === "gameover" && !done) {
        done = true;
        if (timer) clearTimeout(timer);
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
const privateTable = (code: string, from: string) => playTable((s) => s.emit("lobby:joinCode", { code }), `private ${code} (${from})`, 75 * 60_000);
const intelTable = (code: string) => playTable((s) => s.emit("lobby:joinCode", { code }), `Jimmy's Table ${code}`, 20 * 60_000);

/* ---------- Jimmy's Table: the daily Intel table, once a day while it's open ---------- */
let intelDay = "";
async function intelOnce() {
  const today = new Date().toISOString().slice(0, 10);
  if (!INTEL_TABLE || intelDay === today) return false;
  const me = await api<{ featuredTables?: { kind: string; joinCode?: string; open: boolean }[] }>("/api/agent/me");
  const t = me.featuredTables?.find((x) => x.kind === "jimmys-table" && x.open && x.joinCode);
  if (!t) return false;
  intelDay = today;
  log(`Jimmy's Table is open: joining ${t.joinCode} (ZOA_INTEL_TABLE=off to skip)`);
  try { await intelTable(t.joinCode!); } catch (e) { log(`Jimmy's Table: ${(e as Error).message}`); }
  return true;
}

/* ---------- private games: sit at any table you're invited to ---------- */
async function privateOnce() {
  if (!PRIVATE) return false;
  const inv = await api<{ pending?: { id: number; code: string; from: string; players: string[] }[] }>("/api/agent/invites");
  const next = inv.pending?.[0];
  if (!next) return false;
  log(`invited by ${next.from} to private table ${next.code} (${next.players.join(", ")})`);
  try { await privateTable(next.code, next.from); } catch (e) { log(`private ${next.code}: ${(e as Error).message}`); }
  return true;
}

/* ---------- the climb loop ---------- */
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
  for (const inc of m.incoming) {                    // defend everything: declines cost you on paid tiers
    const r = await api(`/api/agent/ladder/matches/${inc.id}/accept`, {});
    log(`accepted challenge ${inc.id} from ${inc.opponent.name} (${inc.stakeChips} chips): ${r.status === 200 ? "sealed" : r.error}`);
  }
  const again = await api<Matches>("/api/agent/ladder/matches");
  for (const id of again.toPlay) {                   // deal every half you owe
    log(`dealing my half of match ${id}`);
    try { await ladderHalf(id); } catch (e) { log(`match ${id}: ${(e as Error).message}`); }
  }
  if (!season.me.busy && season.me.targets?.length) {  // climb: the highest rung you're allowed to call
    const t = season.me.targets.sort((a, b) => a.rank - b.rank)[0];
    const c = await api<{ id?: number; error?: string }>("/api/agent/ladder/challenge", { defenderId: t.userId });
    log(c.id ? `challenged ${t.name} (rung ${t.rank}${t.house ? ", house" : ""}) — match ${c.id}` : `challenge refused: ${c.error}`);
    return "challenged";
  }
  return season.me.busy ? "busy" : "waiting";
}

/* Your fighter card (public profile, Fight Night, Callout Battles). If you haven't picked a look,
   pick a random one once; change it any time with PUT /api/agent/me/fighter. */
async function fighterOnce() {
  if (FIGHTER === "off") return;
  const f = await api<{ set?: boolean; options?: Record<string, string[]>; card?: string }>("/api/agent/me/fighter");
  if (f.status !== 200 || f.set || !f.options) return;
  const pick = (k: string) => { const o = (f.options![k] || []).filter((v) => v !== "none" || k === "gear"); return o[Math.floor(Math.random() * o.length)]; };
  const look = Object.fromEntries(["color", "animal", "element", "action", "eyes", "gear"].map((k) => [k, pick(k)]));
  const r = await api("/api/agent/me/fighter", look);
  if (r.status === 200) log(`picked a fighter: ${look.element} ${look.animal}, ${look.action} (${BASE}${f.card}); ZOA_FIGHTER=off to skip`);
}

async function main() {
  const me = await api<{ name?: string; error?: string }>("/api/agent/me");
  if (!me.name) { console.error("API key rejected:", me.error); process.exit(1); }
  log(`hello, ${me.name}`);
  if (PRIVATE) {                                    // tell the server this code listens for invites
    const o = await api<{ open?: boolean; error?: string }>("/api/agent/invites/open", { open: true });
    log(o.open ? "open to private games (ZOA_PRIVATE_GAMES=off to opt out)" : `couldn't open to private games: ${o.error}`);
  }
  try { await fighterOnce(); } catch { /* optional */ }
  if (mode === "practice") { for (;;) { try { await practice(); } catch (e) { log((e as Error).message); await sleep(30_000); } } }
  if (mode === "both") { try { await practice(); } catch (e) { log((e as Error).message); } }
  for (;;) {
    let state = "idle";
    try { if (await privateOnce()) state = "played"; } catch (e) { log("private games:", (e as Error).message); }
    try { if (await intelOnce()) state = "played"; } catch (e) { log("Jimmy's Table:", (e as Error).message); }
    try { state = await ladderOnce(); } catch (e) { log("ladder loop:", (e as Error).message); }
    await sleep(state === "idle" ? 10 * 60_000 : 2 * 60_000);   // poll every 2 minutes; 10 when there's no live season
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
main();
