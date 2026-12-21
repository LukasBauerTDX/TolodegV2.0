import {
  AuthorityType,
  ExtensionType,
  LENGTH_SIZE,
  TOKEN_2022_PROGRAM_ID,
  TYPE_SIZE,
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMetadataPointerInstruction,
  createInitializeMint2Instruction,
  createMintToInstruction,
  createSetAuthorityInstruction,
  getMintLen,
} from "@solana/spl-token";
import {
  createInitializeInstruction,
  createUpdateAuthorityInstruction,
  pack,
} from "@solana/spl-token-metadata";
import { Keypair, SystemProgram, type Connection, type PublicKey } from "@solana/web3.js";
import { ata } from "../app/src/lib/moonswap.ts";
import { send } from "./common.ts";

export interface TokenSpec {
  name: string;
  symbol: string;
  /** Link to logo and description; empty if there is none yet. */
  uri: string;
  decimals: number;
  supply: bigint;
}

/**
 * Token-2022 mint with on-chain name and fixed supply, all of it owned by `payer`. One
 * transaction: the token exists either complete or not at all.
 */
export async function createToken(
  connection: Connection,
  payer: Keypair,
  { name, symbol, uri, decimals, supply }: TokenSpec,
): Promise<PublicKey> {
  const keypair = Keypair.generate();
  const [mint, me, program] = [keypair.publicKey, payer.publicKey, TOKEN_2022_PROGRAM_ID];
  const metadata = { mint, name, symbol, uri, additionalMetadata: [] };
  const space = getMintLen([ExtensionType.MetadataPointer]);
  const lamports = await connection.getMinimumBalanceForRentExemption(
    space + TYPE_SIZE + LENGTH_SIZE + pack(metadata).length,
  );
  const account = ata(me, { mint, program });
  const ixs = [
    SystemProgram.createAccount({
      fromPubkey: me,
      newAccountPubkey: mint,
      lamports,
      space,
      programId: program,
    }),
    createInitializeMetadataPointerInstruction(mint, null, mint, program),
    createInitializeMint2Instruction(mint, decimals, me, null, program),
    createInitializeInstruction({
      programId: program,
      metadata: mint,
      updateAuthority: me,
      mint,
      mintAuthority: me,
      name,
      symbol,
      uri,
    }),
    createAssociatedTokenAccountIdempotentInstruction(me, account, me, mint, program),
    createMintToInstruction(mint, account, me, supply, [], program),
    createSetAuthorityInstruction(mint, me, AuthorityType.MintTokens, null, [], program),
  ];
  if (uri) {
    // Keep the metadata editable only while there is no logo/description URI yet.
    ixs.push(
      createUpdateAuthorityInstruction({
        programId: program,
        metadata: mint,
        oldAuthority: me,
        newAuthority: null,
      }),
    );
  }
  await send(connection, payer, ixs, [keypair]);
  return mint;
}
