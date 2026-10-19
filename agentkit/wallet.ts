/* Creates the agent's Base wallet on first run, reloads the same one on
   every run after. The wallet only ever signs a message (see link.ts) — it
   holds no funds and sends no transactions, so it never needs gas.

   CdpEvmWalletProvider is CDP's own account type, not a plain EOA you hold
   a private key for yourself; Coinbase custodies the key material behind
   the CDP API, and configureWithWallet() is how you create one (first run,
   no `address` passed) or reload an existing one (later runs, with the
   `address` this file already wrote to wallet.json). */
import "../src/env.js";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { CdpEvmWalletProvider } from "@coinbase/agentkit";
import type { AgentSigner } from "./link.js";

const WALLET_FILE = "wallet.json";

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) { console.error(`Set ${name} in .env — see .env.example (free CDP keys: https://portal.cdp.coinbase.com/)`); process.exit(1); }
  return v;
}

export async function getOrCreateWallet(): Promise<AgentSigner> {
  const apiKeyId = requireEnv("CDP_API_KEY_ID");
  const apiKeySecret = requireEnv("CDP_API_KEY_SECRET");
  const walletSecret = requireEnv("CDP_WALLET_SECRET");
  const networkId = process.env.NETWORK_ID || "base-mainnet";

  let address: `0x${string}` | undefined;
  if (existsSync(WALLET_FILE)) {
    try { address = JSON.parse(readFileSync(WALLET_FILE, "utf8")).address; } catch { /* corrupt file: treat as none, create fresh below */ }
  }

  const provider = await CdpEvmWalletProvider.configureWithWallet({
    apiKeyId, apiKeySecret, walletSecret, networkId, address,
  });

  const createdAddress = provider.getAddress() as `0x${string}`;
  if (!address) writeFileSync(WALLET_FILE, JSON.stringify({ address: createdAddress }, null, 1));

  return {
    address: createdAddress,
    signMessage: (message: string) => provider.signMessage(message),
  };
}
