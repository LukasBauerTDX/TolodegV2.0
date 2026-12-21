// Day-to-day administration, see usage below.
import BN from "bn.js";
import { PublicKey } from "@solana/web3.js";
import { formatAmount } from "../app/src/lib/math.ts";
import {
  CONFIG,
  MoonSwapClient,
  REWARD_VAULT,
  big,
  lendPoolAddress,
  poolAddress,
  remainingToday,
} from "../app/src/lib/moonswap.ts";
import { connect, loadWallet, send } from "./common.ts";

const USAGE = `npm run admin -- <Befehl>
  show                             Konfiguration und Pools anzeigen
  market <mint> refund|margin|off  Markt freischalten: nur Erstattung, zusätzlich
                                   Margin-Handel, oder beides aus
  collect <mint>                   Protokollgebühren (SOL) an die Treasury senden
  propose <adresse>                Admin-Rechte übergeben (Schritt 1, alter Admin)
  accept                           Admin-Rechte annehmen (Schritt 2, neuer Admin)
  set <parameter> <wert>           lpFeeBps, protocolFeeBps, refundBps, dailyRefundCap
                                   (MSW-Basiseinheiten), priceWindowSecs, maxLeverage,
                                   maintenanceMarginBps, treasury`;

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
    const tokens = await client.tokens(pools.map((p) => p.state.tokenMint));
    const { params } = config;
    const msw = (n: bigint) => formatAmount(n, 9);
    console.log({
      admin: config.admin.toBase58(),
      msw: config.mswMint.toBase58(),
      ...params,
      treasury: params.treasury.toBase58(),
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
        margin: state.marginEnabled,
      });
    }
    break;
  }
  case "market": {
    const mint = key(0);
    const mode = args[1];
    if (mode !== "refund" && mode !== "margin" && mode !== "off") throw new Error(USAGE);
    const admin = loadWallet();
    const ixs = [
      await methods
        .setPoolFeatures(mode !== "off", mode === "margin")
        .accountsStrict({ admin: admin.publicKey, config: CONFIG, pool: poolAddress(mint) })
        .instruction(),
    ];
    // Shorts borrow the token itself, so it needs a lending pool.
    if (mode === "margin" && !(await connection.getAccountInfo(lendPoolAddress(mint)))) {
      const [token] = await client.tokens([mint]);
      ixs.push(...(await client.createLendPool(admin.publicKey, token!)));
    }
    console.log(await send(connection, admin, ixs));
    break;
  }
  case "collect": {
    const payer = loadWallet();
    const ixs = await client.collectProtocolFees(payer.publicKey, key(0), config.params.treasury);
    console.log(await send(connection, payer, ixs));
    break;
  }
  case "set": {
    const [name, value] = args;
    const params = config.params;
    if (!name || !value || !(name in params)) throw new Error(USAGE);
    if (name !== "treasury" && !/^\d+$/.test(value)) throw new Error(`Ungültiger Wert: ${value}`);
    const parsed =
      name === "treasury"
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
