// Local network only: lists two made-up tokens and keeps trading them at random, so that
// charts, order book and trade list have something to show. Stop with Ctrl-C.
import { MoonSwapClient } from "../app/src/lib/moonswap.ts";
import { connect, loadWallet, requireLocalnet } from "./common.ts";
import { ensureListed, tradeAtRandom } from "./market.ts";

requireLocalnet();
const connection = await connect();
const admin = loadWallet();
const client = new MoonSwapClient(connection);
const tokens = await ensureListed(connection, client, admin, [
  { name: "Demo Crater", symbol: "CRATER", poolTokens: 200_000n, poolSol: 5_000n },
  { name: "Demo Tide", symbol: "TIDE", poolTokens: 80_000_000n, poolSol: 2_000n },
]);
console.log("Trading at random (Ctrl-C to stop) ...");
await tradeAtRandom(connection, client, admin, tokens);
