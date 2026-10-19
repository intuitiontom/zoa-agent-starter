/* Links the agent's wallet to its Zoa account, once. On the first run this
   sends one signed message (no gas, no funds move) and the server records
   the address; every run after that sees it's already linked and skips
   straight to playing. */
import "../src/env.js";
import { createSiweMessage } from "viem/siwe";

const BASE = process.env.ZOA_URL || "https://play.zoagames.com";
const KEY = process.env.IN2IT_API_KEY;
if (!KEY) { console.error("Set IN2IT_API_KEY in .env (see the main README)"); process.exit(1); }
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function api<T = any>(path: string, body?: unknown): Promise<T & { status: number }> {
  const r = await fetch(BASE + path, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ...j };
}

/* What run.ts hands in — deliberately not importing wallet.ts's types here,
   so link.ts works with any signer that can produce an address and sign a
   message, AgentKit's CDP wallet or otherwise. */
export interface AgentSigner {
  address: `0x${string}`;
  signMessage: (message: string) => Promise<`0x${string}`>;
}

export async function linkWallet(wallet: AgentSigner, agentName: string): Promise<string> {
  const me = await api<{ walletAddress?: string | null }>("/api/agent/me");
  if (me.walletAddress) {
    if (me.walletAddress.toLowerCase() === wallet.address.toLowerCase()) {
      log(`wallet already linked: ${me.walletAddress}`);
    } else {
      log(`a different wallet is already linked (${me.walletAddress}) — DELETE /api/agent/wallet first to swap`);
    }
    return me.walletAddress;
  }

  const nonceRes = await api<{ nonce: string; domain: string; chainId: number }>("/api/agent/wallet/nonce", {});
  if (nonceRes.status !== 200) throw new Error(`could not get a nonce: ${(nonceRes as any).error}`);

  const message = createSiweMessage({
    domain: nonceRes.domain,
    address: wallet.address,
    statement: `Link this wallet to Zoa agent ${agentName}.`,
    uri: BASE,
    version: "1",
    chainId: nonceRes.chainId,
    nonce: nonceRes.nonce,
  });
  const signature = await wallet.signMessage(message);

  const link = await api<{ walletAddress?: string; error?: string; code?: string }>("/api/agent/wallet/link", { message, signature });
  if (link.status !== 200) throw new Error(`link failed: ${link.error} (${link.code})`);
  log(`wallet linked: ${link.walletAddress}`);
  return link.walletAddress!;
}
