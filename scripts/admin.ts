// Day-to-day administration, see usage below.
import BN from "bn.js";
import { PublicKey } from "@solana/web3.js";
import { formatAmount } from "../app/src/lib/math.ts";
import {
  CONFIG,
  MoonSwapClient,
  REWARD_VAULT,
  poolAddress,
  remainingToday,
} from "../app/src/lib/moonswap.ts";
import { connect, loadWallet, send } from "./common.ts";

const USAGE = `npm run admin -- <Befehl>
  show                             Konfiguration und Pools anzeigen
  rewards <mint> <mint> on|off     MSW-Rewards für einen Pool ein-/ausschalten
  collect <mint> <mint>            Protokollgebühren an die Treasury senden
  propose <adresse>                Admin-Rechte übergeben (Schritt 1, alter Admin)
  accept                           Admin-Rechte annehmen (Schritt 2, neuer Admin)
  set <parameter> <wert>           lpFeeBps, protocolFeeBps, rewardBps, dailyRewardCap
                                   (MSW-Basiseinheiten), maxTxCostLamports,
                                   twapWindowSecs, treasury`;

const [command, ...args] = process.argv.slice(2).filter((a) => a !== "--mainnet");
const key = (i: number) => {
  if (!args[i]) throw new Error(USAGE);
  return new PublicKey(args[i]);
};

if (!command) {
  console.log(USAGE);
  process.exit();
}
const connection = await connect();
const client = new MoonSwapClient(connection);
const { methods } = client.program;
const config = await client.config();
if (!config) throw new Error("MoonSwap ist hier nicht initialisiert (npm run setup)");

switch (command) {
  case "show": {
    const pools = await client.pools();
    const tokens = await client.tokens(pools.flatMap((p) => [p.state.mintA, p.state.mintB]));
    const token = (mint: PublicKey) => tokens.find((t) => t.mint.equals(mint))!;
    const { params } = config;
    console.log({
      admin: config.admin.toBase58(),
      treasury: params.treasury.toBase58(),
      msw: config.mswMint.toBase58(),
      lpFeeBps: params.lpFeeBps,
      protocolFeeBps: params.protocolFeeBps,
      rewardBps: params.rewardBps,
      maxTxCostLamports: params.maxTxCostLamports.toString(),
      twapWindowSecs: params.twapWindowSecs.toString(),
      dailyRewardCapMsw: formatAmount(BigInt(params.dailyRewardCap.toString()), 9),
      remainingTodayMsw: formatAmount(remainingToday(config), 9),
      paidTotalMsw: formatAmount(BigInt(config.rewardsTotal.toString()), 9),
      rewardVaultMsw: formatAmount(await client.tokenBalance(REWARD_VAULT), 9),
    });
    for (const { state } of pools) {
      const side = (mint: PublicKey, reserve: BN) => {
        const t = token(mint);
        return `${formatAmount(BigInt(reserve.toString()), t.decimals, 4)} ${t.symbol} (${mint.toBase58()})`;
      };
      console.log(
        `${state.rewardsEnabled ? "[Rewards]" : "[   -   ]"} ${side(state.mintA, state.reserveA)} / ${side(state.mintB, state.reserveB)}`,
      );
    }
    break;
  }
  case "rewards": {
    if (args[2] !== "on" && args[2] !== "off") throw new Error(USAGE);
    const admin = loadWallet();
    const accounts = { admin: admin.publicKey, config: CONFIG, pool: poolAddress(key(0), key(1)) };
    const ix = await methods
      .setPoolRewards(args[2] === "on")
      .accountsStrict(accounts)
      .instruction();
    console.log(await send(connection, admin, [ix]));
    break;
  }
  case "collect": {
    const payer = loadWallet();
    const [x, y] = await client.tokens([key(0), key(1)]);
    if (!x || !y) throw new Error("Unbekannter Token");
    const ixs = await client.collectProtocolFees(payer.publicKey, x, y, config.params.treasury);
    console.log(await send(connection, payer, ixs));
    break;
  }
  case "set": {
    const [name, value] = args;
    const params = config.params;
    if (!name || !value || !(name in params)) throw new Error(USAGE);
    if (name !== "treasury" && !/^\d+$/.test(value)) throw new Error(`Ungültiger Wert: ${value}`);
    const parsed =
      name === "treasury" ? new PublicKey(value) : name.endsWith("Bps") ? Number(value) : new BN(value);
    const admin = loadWallet();
    const ix = await methods
      .updateConfig({ ...params, [name]: parsed })
      .accountsStrict({ admin: admin.publicKey, config: CONFIG })
      .instruction();
    console.log(await send(connection, admin, [ix]));
    break;
  }
  case "propose": {
    const admin = loadWallet();
    const ix = await methods
      .proposeAdmin(key(0))
      .accountsStrict({ admin: admin.publicKey, config: CONFIG })
      .instruction();
    console.log(await send(connection, admin, [ix]));
    break;
  }
  case "accept": {
    const newAdmin = loadWallet();
    const ix = await methods
      .acceptAdmin()
      .accountsStrict({ newAdmin: newAdmin.publicKey, config: CONFIG })
      .instruction();
    console.log(await send(connection, newAdmin, [ix]));
    break;
  }
  default:
    throw new Error(USAGE);
}
