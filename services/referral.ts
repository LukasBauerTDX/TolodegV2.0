// Fees of Jupiter's widget. They pile up in token accounts of a referral account, which
// belongs to the operator wallet of this server. Everything about Jupiter's referral program
// (https://github.com/TeamRaccoons/referral) lives in this file.
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  type Connection,
} from "@solana/web3.js";
import { createHash } from "node:crypto";
import type { Token } from "../app/src/lib/moonswap.ts";

/** Jupiter accepts 50 to 255 and keeps a fifth of it: of 0.5% arrive 0.4%. */
export const WIDGET_FEE_BPS = Number(process.env.WIDGET_FEE_BPS ?? 50);
if (!Number.isInteger(WIDGET_FEE_BPS) || WIDGET_FEE_BPS < 50 || WIDGET_FEE_BPS > 255)
  throw new Error("WIDGET_FEE_BPS has to be between 50 (0.5%) and 255, the range Jupiter allows");

const PROGRAM = new PublicKey("REFER4ZgmyYx9c6He5XfaTMiGfdLwRnkV4RPp9t9iF3");
/** The project "Jupiter Ultra", which the widget trades through. */
const PROJECT = new PublicKey("DkiqsTrw1u1bYFumumC7sCG2S8K25qc2vemJFHyW2wJc");

const discriminator = (name: string) => createHash("sha256").update(name).digest().subarray(0, 8);
const writable = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
const readonly = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });

/** Accounts are found by a name of at most 19 bytes; the start of an address is unique enough. */
const nameOf = (partner: PublicKey) => partner.toBase58().slice(0, 19);
export const referralAddress = (partner: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [Buffer.from("referral"), PROJECT.toBuffer(), Buffer.from(nameOf(partner))],
    PROGRAM,
  )[0];

/** Opens the referral account whose fees belong to `partner`. */
export function createReferral(partner: PublicKey) {
  const name = nameOf(partner);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(Buffer.byteLength(name));
  return new TransactionInstruction({
    programId: PROGRAM,
    keys: [
      writable(partner, true),
      readonly(partner),
      readonly(PROJECT),
      writable(referralAddress(partner)),
      readonly(SystemProgram.programId),
    ],
    data: Buffer.concat([
      discriminator("global:initialize_referral_account_with_name"),
      length,
      Buffer.from(name),
    ]),
  });
}

export interface Referral {
  address: PublicKey;
  /** Owner of the fees. */
  partner: PublicKey;
  /** Part of the fees for the partner; Jupiter keeps the rest. */
  shareBps: number;
  /** Jupiter's side of the project. */
  admin: PublicKey;
}

/** The referral account of `partner`, or null if there is none yet (npm run referral). */
export async function findReferral(
  connection: Connection,
  partner: PublicKey,
): Promise<Referral | null> {
  const address = referralAddress(partner);
  const [account, project] = await connection.getMultipleAccountsInfo([address, PROJECT]);
  if (!account || !project) return null;
  const { data } = account;
  const isOwn =
    account.owner.equals(PROGRAM) &&
    data.subarray(0, 8).equals(discriminator("account:ReferralAccount")) &&
    partner.equals(new PublicKey(data.subarray(8, 40))) &&
    PROJECT.equals(new PublicKey(data.subarray(40, 72)));
  if (!isOwn) throw new Error(`${address.toBase58()} is not the referral account of this wallet`);
  return {
    address,
    partner,
    shareBps: data.readUInt16LE(72),
    admin: new PublicKey(project.data.subarray(40, 72)),
  };
}

type TokenRef = Pick<Token, "mint" | "program">;
const ata = (owner: PublicKey, { mint, program }: TokenRef) =>
  getAssociatedTokenAddressSync(mint, owner, true, program);

/** Where fees in `token` arrive. */
export const feeAccount = (referral: PublicKey, token: TokenRef) => ata(referral, token);

export const openFeeAccount = (payer: PublicKey, referral: PublicKey, token: TokenRef) =>
  createAssociatedTokenAccountIdempotentInstruction(
    payer,
    feeAccount(referral, token),
    referral,
    token.mint,
    token.program,
  );

/** Splits the collected fees between partner and Jupiter. */
export function claimFees(
  payer: PublicKey,
  referral: Referral,
  token: TokenRef,
): TransactionInstruction[] {
  const partnerAccount = ata(referral.partner, token);
  return [
    createAssociatedTokenAccountIdempotentInstruction(
      payer,
      partnerAccount,
      referral.partner,
      token.mint,
      token.program,
    ),
    new TransactionInstruction({
      programId: PROGRAM,
      keys: [
        writable(payer, true),
        readonly(PROJECT),
        readonly(referral.admin),
        writable(ata(referral.admin, token)),
        readonly(referral.address),
        writable(feeAccount(referral.address, token)),
        readonly(referral.partner),
        writable(partnerAccount),
        readonly(token.mint),
        readonly(SystemProgram.programId),
        readonly(token.program),
        readonly(ASSOCIATED_TOKEN_PROGRAM_ID),
      ],
      data: discriminator("global:claim_v2"),
    }),
  ];
}
