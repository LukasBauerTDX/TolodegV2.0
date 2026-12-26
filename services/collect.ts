// Brings the fees of Jupiter's widget to the owner: claims them, swaps everything that is not
// SOL into SOL and sends the SOL to FEE_WALLET. Part of the keeper.
import { NATIVE_MINT, createCloseAccountInstruction } from "@solana/spl-token";
import {
  SystemProgram,
  type Connection,
  type Keypair,
  type PublicKey,
} from "@solana/web3.js";
import { loadLookupTables, toRoute } from "../app/src/lib/jupiter.ts";
import { SOL, ata, describeError, routeBudget, type Token } from "../app/src/lib/moonswap.ts";
import { send, sendVersioned } from "../scripts/common.ts";
import * as jupiter from "./jupiter.ts";
import { claimFees, feeAccount, type Referral } from "./referral.ts";

/** Smaller amounts wait, so that network fees stay far below them. */
const COLLECT_ABOVE = Number(process.env.COLLECT_ABOVE_SOL ?? 0.02) * 1e9;
const SLIPPAGE = "50";

export class Collector {
  private readonly connection: Connection;
  private readonly wallet: Keypair;
  private readonly referral: Referral;
  private readonly target: PublicKey;
  private readonly tokens: Token[];

  /** `tokens` are those whose fees are collected, besides SOL. */
  constructor(
    connection: Connection,
    wallet: Keypair,
    referral: Referral,
    target: PublicKey,
    tokens: Token[],
  ) {
    this.connection = connection;
    this.wallet = wallet;
    this.referral = referral;
    this.target = target;
    this.tokens = [SOL, ...tokens];
  }

  async run() {
    const waiting = await this.waiting();
    const prices = await jupiter.pricesInSol(this.tokens.slice(1).map((t) => t.mint.toBase58()));
    for (const [token, fees] of waiting) {
      const price = token === SOL ? 1 : (prices[token.mint.toBase58()] ?? 0);
      if (fees === 0n || Number(fees) * price < COLLECT_ABOVE) continue;
      const share = (fees * BigInt(this.referral.shareBps)) / 10_000n;
      try {
        const signature = await (token === SOL ? this.forward(share) : this.swap(token, share));
        console.log(`Fees in ${token.symbol} sent as SOL: ${signature}`);
      } catch (error) {
        console.warn(`Fees in ${token.symbol} not collected: ${describeError(error)}`);
      }
    }
  }

  private forward(share: bigint) {
    const { publicKey } = this.wallet;
    return send(this.connection, this.wallet, [
      ...claimFees(publicKey, this.referral, SOL),
      // Closing an account of wrapped SOL turns its content into SOL.
      createCloseAccountInstruction(ata(publicKey, SOL), publicKey, publicKey),
      SystemProgram.transfer({ fromPubkey: publicKey, toPubkey: this.target, lamports: share }),
    ]);
  }

  /** Claims and swaps in one transaction: nothing stays behind if the price has moved. */
  private async swap(token: Token, share: bigint) {
    const { publicKey } = this.wallet;
    const quote = await jupiter.quote({
      sell: token.mint.toBase58(),
      buy: NATIVE_MINT.toBase58(),
      amount: String(share),
      taker: publicKey.toBase58(),
      slippage: SLIPPAGE,
      receiver: this.target.toBase58(),
    });
    const route = toRoute(quote, publicKey);
    return sendVersioned(
      this.connection,
      this.wallet,
      [
        ...routeBudget(route),
        ...claimFees(publicKey, this.referral, token),
        ...route.instructions,
      ],
      await loadLookupTables(this.connection, quote.lookupTables),
    );
  }

  /** Fees that have arrived; tokens without a fee account are left out. */
  private async waiting(): Promise<[Token, bigint][]> {
    const accounts = await this.connection.getMultipleAccountsInfo(
      this.tokens.map((t) => feeAccount(this.referral.address, t)),
    );
    return this.tokens.flatMap((token, i): [Token, bigint][] => {
      const account = accounts[i];
      return account ? [[token, account.data.readBigUInt64LE(64)]] : [];
    });
  }
}
