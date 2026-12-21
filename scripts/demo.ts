// Local network only: lists two made-up tokens and keeps trading them at random, so that
// charts, order book and trade list have something to show. Stop with Ctrl-C.
import { quoteExactIn } from "../app/src/lib/math.ts";
import { MoonSwapClient, describeError, feeBps, reservesOf } from "../app/src/lib/moonswap.ts";
import { connect, loadWallet, requireLocalnet, send } from "./common.ts";
import { ONE_SOL, listToken, type Listing } from "./market.ts";

requireLocalnet();
const connection = await connect();
const admin = loadWallet();
const me = admin.publicKey;
const client = new MoonSwapClient(connection);
const config = await client.config();
if (!config) throw new Error("Zuerst npm run setup ausführen");
const [msw] = await client.tokens([config.mswMint]);

const LISTINGS: Listing[] = [
  { name: "Demo Krater", symbol: "KRATER", poolTokens: 200_000n, poolSol: 5_000n },
  { name: "Demo Ebbe", symbol: "EBBE", poolTokens: 80_000_000n, poolSol: 2_000n },
];
const known = await client.tokens((await client.pools()).map((p) => p.state.tokenMint));
const tokens = [];
for (const listing of LISTINGS) {
  const token =
    known.find((t) => t.symbol === listing.symbol) ??
    (await listToken(connection, client, admin, listing));
  console.log(`${token.symbol}/SOL ${token.mint.toBase58()}`);
  tokens.push({ token, start: Number(listing.poolSol) / Number(listing.poolTokens) });
}

console.log("Zufallshandel läuft (Ctrl-C beendet) ...");
for (;;) {
  for (const { token, start } of tokens) {
    try {
      const pool = (await client.pool(token.mint))!;
      const reserves = reservesOf(pool);
      const price = (Number(reserves.sol) / Number(reserves.token)) * 1e-3;
      // Random walk that is gently pulled back to where it started.
      const isBuy = Math.random() < 0.5 - Math.log(price / start) * 0.6;
      const size = BigInt(Math.floor(Number(reserves.sol) * 0.004 * Math.random() ** 3)) + ONE_SOL / 10n;
      const amount = isBuy ? size : (size * reserves.token) / reserves.sol;
      const quote = quoteExactIn(isBuy, amount, reserves, feeBps(config));
      if (quote) await send(connection, admin, await client.swap(me, token, isBuy, quote, 300n, config, msw!));
    } catch (error) {
      console.warn(`${token.symbol}: ${describeError(error)}`);
    }
  }
  await new Promise((r) => setTimeout(r, 500 + Math.random() * 1_500));
}
