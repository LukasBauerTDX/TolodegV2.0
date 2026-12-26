// Day-to-day administration, see usage below.
import BN from "bn.js";
import { PublicKey } from "@solana/web3.js";
import { formatAmount } from "../app/src/lib/math.ts";
import {
  CONFIG,
  MoonSwapClient,
  REWARD_VAULT,
  big,
  poolAddress,
  remainingToday,
} from "../app/src/lib/moonswap.ts";
import { connect, loadWallet, send } from "./common.ts";

const USAGE = `npm run admin -- <command>
  show                     Show configuration and pools
  refunds <mint> on|off    Whether trades in a pool are refunded in MSW
  propose <address>        Hand over admin rights (step 1, old admin)
  accept                   Take over admin rights (step 2, new admin)
  set <parameter> <value>  lpFeeBps, protocolFeeBps, limitFeeBps, stakerShareBps, refundBps,
                           dailyRefundCap (MSW base units), priceWindowSecs,
                           treasury (address), refundOperator (address)`;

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
if (!config) throw new Error("MoonSwap is not initialized here (npm run setup)");

switch (command) {
  case "show": {
    const pools = await client.pools();
    const tokens = await client.tokens(pools.map((p) => p.state.tokenMint));
    const { params } = config;
    const msw = (n: bigint) => formatAmount(n, 9);
    console.log({
      admin: config.admin.toBase58(),
      msw: config.mswMint.toBase58(),
      ...params,
      treasury: params.treasury.toBase58(),
      refundOperator: params.refundOperator.toBase58(),
      dailyRefundCap: `${msw(big(params.dailyRefundCap))} MSW`,
      remainingToday: `${msw(remainingToday(config))} MSW`,
      refundedTotal: `${msw(big(config.refundedTotal))} MSW`,
      refundVault: `${msw(await client.tokenBalance(REWARD_VAULT))} MSW`,
    });
    for (const { state } of pools) {
      const token = tokens.find((t) => t.mint.equals(state.tokenMint))!;
      console.log({
        market: `${token.symbol}/SOL`,
        mint: token.mint.toBase58(),
        tokens: formatAmount(big(state.reserveToken), token.decimals),
        sol: formatAmount(big(state.reserveSol), 9),
        protocolFeesSol: formatAmount(big(state.protocolFees), 9),
        refunds: state.refundsEnabled,
      });
    }
    break;
  }
  case "refunds": {
    const mode = args[1];
    if (mode !== "on" && mode !== "off") throw new Error(USAGE);
    const admin = loadWallet();
    const ix = await methods
      .setPoolFeatures(mode === "on")
      .accountsStrict({ admin: admin.publicKey, config: CONFIG, pool: poolAddress(key(0)) })
      .instruction();
    console.log(await send(connection, admin, [ix]));
    break;
  }
  case "set": {
    const [name, value] = args;
    const params = config.params;
    if (!name || !value || !(name in params)) throw new Error(USAGE);
    const isAddress = name === "treasury" || name === "refundOperator";
    if (!isAddress && !/^\d+$/.test(value)) throw new Error(`Invalid value: ${value}`);
    const parsed =
      isAddress
        ? new PublicKey(value)
        : name === "dailyRefundCap"
          ? new BN(value)
          : Number(value);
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
