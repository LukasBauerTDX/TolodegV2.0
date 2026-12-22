import assert from "node:assert/strict";
import { test } from "node:test";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { AddressLookupTableAccount, Keypair, type Connection } from "@solana/web3.js";
import BN from "bn.js";
import { type ConfigState, MoonSwapClient, type Order, type Token } from "./moonswap.ts";
import { OWN_BYTES, compile } from "./zeroex.ts";

const key = () => Keypair.generate().publicKey;

test("the room 0x reserves is enough for the instructions around a route", async () => {
  const client = new MoonSwapClient({ getAccountInfo: async () => ({}) } as unknown as Connection);
  const token = (program = TOKEN_PROGRAM_ID): Token => ({
    mint: key(),
    program,
    decimals: 6,
    symbol: "",
    name: "",
  });
  const [user, msw] = [key(), token(TOKEN_2022_PROGRAM_ID)];
  const config = {
    params: { treasury: key() },
    mswMint: msw.mint,
    referencePool: key(),
  } as unknown as ConfigState;
  const table = new AddressLookupTableAccount({
    key: key(),
    state: {
      deactivationSlot: 2n ** 64n - 1n,
      lastExtendedSlot: 0,
      lastExtendedSlotStartIndex: 0,
      addresses: client.commonAccounts(config),
    },
  });
  const size = (ixs: Parameters<typeof compile>[2]) =>
    compile(user, key().toBase58(), ixs, [table]).serialize().length;
  const order = {
    address: key(),
    state: { owner: key(), isBuy: false, id: new BN(1) },
  } as unknown as Order;
  const amount = 2n ** 64n - 1n;
  const own = {
    swap: size(await client.externalSwap(user, [], amount, config, msw)) - size([]),
    fill: size(await client.fillOrder(user, order, token(), amount, [], config, msw)) - size([]),
  };
  for (const use of ["swap", "fill"] as const) {
    const spare = OWN_BYTES[use] - own[use];
    assert(spare >= 0 && spare <= 40, `${use} needs ${own[use]}`);
  }
});
