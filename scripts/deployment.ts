// Addresses that setup created and nothing on-chain points to, remembered per cluster.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

interface Deployment {
  mswMint?: string;
  lookupTable?: string;
}
const NETWORKS: Record<string, "mainnet" | "testnet" | "devnet"> = {
  "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d": "mainnet",
  "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY": "testnet",
  EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG: "devnet",
};
export const networkOf = (genesisHash: string) => NETWORKS[genesisHash] ?? "localnet";

const file = (genesisHash: string) => `deployments/${genesisHash}.json`;

export const deployment = (genesisHash: string): Deployment =>
  existsSync(file(genesisHash)) ? JSON.parse(readFileSync(file(genesisHash), "utf8")) : {};

export function remember(genesisHash: string, values: Deployment) {
  mkdirSync("deployments", { recursive: true });
  const all = { ...deployment(genesisHash), ...values };
  writeFileSync(file(genesisHash), JSON.stringify(all, null, 2) + "\n");
}
