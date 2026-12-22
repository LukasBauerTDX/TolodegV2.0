/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/moonswap.json`.
 */
export type Moonswap = {
  "address": "EGGtDwQGuB6KnJT4sDst7yxPNB89yA1t3jBwTMcBpQNF",
  "metadata": {
    "name": "moonswap",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "MoonSwap: constant-product AMM for Solana with margin trading and fee refunds in MSW"
  },
  "instructions": [
    {
      "name": "acceptAdmin",
      "discriminator": [
        112,
        42,
        45,
        90,
        116,
        181,
        13,
        170
      ],
      "accounts": [
        {
          "name": "newAdmin",
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "addLiquidity",
      "discriminator": [
        181,
        157,
        89,
        67,
        143,
        182,
        52,
        72
      ],
      "accounts": [
        {
          "name": "user",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "accounts": [
            {
              "name": "pool",
              "writable": true
            },
            {
              "name": "tokenMint",
              "relations": [
                "pool"
              ]
            },
            {
              "name": "wsolMint",
              "address": "So11111111111111111111111111111111111111112"
            },
            {
              "name": "vaultToken",
              "writable": true,
              "relations": [
                "pool"
              ]
            },
            {
              "name": "vaultSol",
              "writable": true,
              "relations": [
                "pool"
              ]
            }
          ]
        },
        {
          "name": "lpMint",
          "writable": true
        },
        {
          "name": "userToken",
          "writable": true
        },
        {
          "name": "userSol",
          "writable": true
        },
        {
          "name": "userLp",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "token2022Program",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        }
      ],
      "args": [
        {
          "name": "desiredToken",
          "type": "u64"
        },
        {
          "name": "desiredSol",
          "type": "u64"
        },
        {
          "name": "minToken",
          "type": "u64"
        },
        {
          "name": "minSol",
          "type": "u64"
        }
      ]
    },
    {
      "name": "cancelOrder",
      "discriminator": [
        95,
        129,
        237,
        240,
        8,
        49,
        223,
        132
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true,
          "relations": [
            "order"
          ]
        },
        {
          "name": "order",
          "writable": true
        },
        {
          "name": "tokenMint"
        },
        {
          "name": "escrowToken",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  115,
                  99,
                  114,
                  111,
                  119,
                  95,
                  116,
                  111,
                  107,
                  101,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "order"
              }
            ]
          }
        },
        {
          "name": "escrowSol",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  115,
                  99,
                  114,
                  111,
                  119,
                  95,
                  115,
                  111,
                  108
                ]
              },
              {
                "kind": "account",
                "path": "order"
              }
            ]
          }
        },
        {
          "name": "ownerToken",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "token2022Program",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        }
      ],
      "args": []
    },
    {
      "name": "closePosition",
      "discriminator": [
        123,
        134,
        81,
        0,
        49,
        68,
        98,
        98
      ],
      "accounts": [
        {
          "name": "authority",
          "docs": [
            "The owner, or anyone once the position is liquidatable or a trigger is reached."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "owner",
          "writable": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "accounts": [
            {
              "name": "pool",
              "writable": true
            },
            {
              "name": "tokenMint",
              "relations": [
                "pool"
              ]
            },
            {
              "name": "wsolMint",
              "address": "So11111111111111111111111111111111111111112"
            },
            {
              "name": "vaultToken",
              "writable": true,
              "relations": [
                "pool"
              ]
            },
            {
              "name": "vaultSol",
              "writable": true,
              "relations": [
                "pool"
              ]
            }
          ]
        },
        {
          "name": "position",
          "writable": true
        },
        {
          "name": "escrowToken",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  115,
                  99,
                  114,
                  111,
                  119,
                  95,
                  116,
                  111,
                  107,
                  101,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "position"
              }
            ]
          }
        },
        {
          "name": "escrowSol",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  115,
                  99,
                  114,
                  111,
                  119,
                  95,
                  115,
                  111,
                  108
                ]
              },
              {
                "kind": "account",
                "path": "position"
              }
            ]
          }
        },
        {
          "name": "lendPool",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "lendPool"
          ]
        },
        {
          "name": "refunds",
          "accounts": [
            {
              "name": "referencePool",
              "docs": [
                "Read-only on purpose: it may be the very pool that is being traded."
              ],
              "optional": true
            },
            {
              "name": "mswMint"
            },
            {
              "name": "rewardVault",
              "writable": true,
              "pda": {
                "seeds": [
                  {
                    "kind": "const",
                    "value": [
                      114,
                      101,
                      119,
                      97,
                      114,
                      100,
                      95,
                      118,
                      97,
                      117,
                      108,
                      116
                    ]
                  }
                ]
              }
            },
            {
              "name": "traderMsw",
              "docs": [
                "Where the trader receives MSW. Omit it to trade without refund."
              ],
              "writable": true,
              "optional": true
            }
          ]
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "token2022Program",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        }
      ],
      "args": [
        {
          "name": "minPayout",
          "type": "u64"
        }
      ]
    },
    {
      "name": "collectProtocolFees",
      "discriminator": [
        22,
        67,
        23,
        98,
        150,
        178,
        70,
        220
      ],
      "accounts": [
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "accounts": [
            {
              "name": "pool",
              "writable": true
            },
            {
              "name": "tokenMint",
              "relations": [
                "pool"
              ]
            },
            {
              "name": "wsolMint",
              "address": "So11111111111111111111111111111111111111112"
            },
            {
              "name": "vaultToken",
              "writable": true,
              "relations": [
                "pool"
              ]
            },
            {
              "name": "vaultSol",
              "writable": true,
              "relations": [
                "pool"
              ]
            }
          ]
        },
        {
          "name": "treasurySol",
          "writable": true
        },
        {
          "name": "stakePool",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  116,
                  97,
                  107,
                  101,
                  95,
                  112,
                  111,
                  111,
                  108
                ]
              }
            ]
          }
        },
        {
          "name": "stakeRewards",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  116,
                  97,
                  107,
                  101,
                  95,
                  114,
                  101,
                  119,
                  97,
                  114,
                  100,
                  115
                ]
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "createLendPool",
      "discriminator": [
        199,
        141,
        129,
        227,
        207,
        245,
        66,
        248
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "lendPool",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  108,
                  101,
                  110,
                  100
                ]
              },
              {
                "kind": "account",
                "path": "mint"
              }
            ]
          }
        },
        {
          "name": "mint"
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  108,
                  101,
                  110,
                  100,
                  95,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "lendPool"
              }
            ]
          }
        },
        {
          "name": "shareMint",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  104,
                  97,
                  114,
                  101,
                  95,
                  109,
                  105,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "lendPool"
              }
            ]
          }
        },
        {
          "name": "mintTokenProgram"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "createPool",
      "discriminator": [
        233,
        146,
        209,
        142,
        207,
        104,
        64,
        188
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "pool",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  111,
                  111,
                  108
                ]
              },
              {
                "kind": "account",
                "path": "tokenMint"
              }
            ]
          }
        },
        {
          "name": "tokenMint"
        },
        {
          "name": "wsolMint",
          "address": "So11111111111111111111111111111111111111112"
        },
        {
          "name": "vaultToken",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "pool"
              },
              {
                "kind": "account",
                "path": "tokenMint"
              }
            ]
          }
        },
        {
          "name": "vaultSol",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "pool"
              },
              {
                "kind": "account",
                "path": "wsolMint"
              }
            ]
          }
        },
        {
          "name": "lpMint",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  108,
                  112,
                  95,
                  109,
                  105,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "pool"
              }
            ]
          }
        },
        {
          "name": "mintTokenProgram"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "createStakePool",
      "discriminator": [
        198,
        175,
        88,
        63,
        128,
        43,
        8,
        214
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "stakePool",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  116,
                  97,
                  107,
                  101,
                  95,
                  112,
                  111,
                  111,
                  108
                ]
              }
            ]
          }
        },
        {
          "name": "mswMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "wsolMint",
          "address": "So11111111111111111111111111111111111111112"
        },
        {
          "name": "stakeVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  116,
                  97,
                  107,
                  101,
                  95,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              }
            ]
          }
        },
        {
          "name": "stakeRewards",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  116,
                  97,
                  107,
                  101,
                  95,
                  114,
                  101,
                  119,
                  97,
                  114,
                  100,
                  115
                ]
              }
            ]
          }
        },
        {
          "name": "mintTokenProgram"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "executeOrder",
      "discriminator": [
        115,
        61,
        180,
        24,
        168,
        32,
        215,
        20
      ],
      "accounts": [
        {
          "name": "keeper",
          "writable": true,
          "signer": true
        },
        {
          "name": "owner",
          "writable": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "accounts": [
            {
              "name": "pool",
              "writable": true
            },
            {
              "name": "tokenMint",
              "relations": [
                "pool"
              ]
            },
            {
              "name": "wsolMint",
              "address": "So11111111111111111111111111111111111111112"
            },
            {
              "name": "vaultToken",
              "writable": true,
              "relations": [
                "pool"
              ]
            },
            {
              "name": "vaultSol",
              "writable": true,
              "relations": [
                "pool"
              ]
            }
          ]
        },
        {
          "name": "order",
          "writable": true
        },
        {
          "name": "escrowToken",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  115,
                  99,
                  114,
                  111,
                  119,
                  95,
                  116,
                  111,
                  107,
                  101,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "order"
              }
            ]
          }
        },
        {
          "name": "escrowSol",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  115,
                  99,
                  114,
                  111,
                  119,
                  95,
                  115,
                  111,
                  108
                ]
              },
              {
                "kind": "account",
                "path": "order"
              }
            ]
          }
        },
        {
          "name": "ownerToken",
          "writable": true
        },
        {
          "name": "refunds",
          "accounts": [
            {
              "name": "referencePool",
              "docs": [
                "Read-only on purpose: it may be the very pool that is being traded."
              ],
              "optional": true
            },
            {
              "name": "mswMint"
            },
            {
              "name": "rewardVault",
              "writable": true,
              "pda": {
                "seeds": [
                  {
                    "kind": "const",
                    "value": [
                      114,
                      101,
                      119,
                      97,
                      114,
                      100,
                      95,
                      118,
                      97,
                      117,
                      108,
                      116
                    ]
                  }
                ]
              }
            },
            {
              "name": "traderMsw",
              "docs": [
                "Where the trader receives MSW. Omit it to trade without refund."
              ],
              "writable": true,
              "optional": true
            }
          ]
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "token2022Program",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        }
      ],
      "args": []
    },
    {
      "name": "fillOrder",
      "discriminator": [
        232,
        122,
        115,
        25,
        199,
        143,
        136,
        162
      ],
      "accounts": [
        {
          "name": "keeper",
          "writable": true,
          "signer": true
        },
        {
          "name": "owner",
          "writable": true
        },
        {
          "name": "order",
          "writable": true
        },
        {
          "name": "tokenMint",
          "relations": [
            "order"
          ]
        },
        {
          "name": "escrowToken",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  115,
                  99,
                  114,
                  111,
                  119,
                  95,
                  116,
                  111,
                  107,
                  101,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "order"
              }
            ]
          }
        },
        {
          "name": "escrowSol",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  115,
                  99,
                  114,
                  111,
                  119,
                  95,
                  115,
                  111,
                  108
                ]
              },
              {
                "kind": "account",
                "path": "order"
              }
            ]
          }
        },
        {
          "name": "ownerToken",
          "writable": true
        },
        {
          "name": "keeperToken",
          "writable": true
        },
        {
          "name": "fees",
          "accounts": [
            {
              "name": "config",
              "writable": true,
              "pda": {
                "seeds": [
                  {
                    "kind": "const",
                    "value": [
                      99,
                      111,
                      110,
                      102,
                      105,
                      103
                    ]
                  }
                ]
              }
            },
            {
              "name": "stakePool",
              "writable": true,
              "pda": {
                "seeds": [
                  {
                    "kind": "const",
                    "value": [
                      115,
                      116,
                      97,
                      107,
                      101,
                      95,
                      112,
                      111,
                      111,
                      108
                    ]
                  }
                ]
              }
            },
            {
              "name": "stakeRewards",
              "writable": true,
              "pda": {
                "seeds": [
                  {
                    "kind": "const",
                    "value": [
                      115,
                      116,
                      97,
                      107,
                      101,
                      95,
                      114,
                      101,
                      119,
                      97,
                      114,
                      100,
                      115
                    ]
                  }
                ]
              }
            },
            {
              "name": "treasury",
              "docs": [
                "account and thereby stop all trades."
              ],
              "writable": true
            },
            {
              "name": "tokenProgram",
              "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
            },
            {
              "name": "systemProgram",
              "address": "11111111111111111111111111111111"
            }
          ]
        },
        {
          "name": "refunds",
          "accounts": [
            {
              "name": "referencePool",
              "docs": [
                "Read-only on purpose: it may be the very pool that is being traded."
              ],
              "optional": true
            },
            {
              "name": "mswMint"
            },
            {
              "name": "rewardVault",
              "writable": true,
              "pda": {
                "seeds": [
                  {
                    "kind": "const",
                    "value": [
                      114,
                      101,
                      119,
                      97,
                      114,
                      100,
                      95,
                      118,
                      97,
                      117,
                      108,
                      116
                    ]
                  }
                ]
              }
            },
            {
              "name": "traderMsw",
              "docs": [
                "Where the trader receives MSW. Omit it to trade without refund."
              ],
              "writable": true,
              "optional": true
            }
          ]
        },
        {
          "name": "token2022Program",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        }
      ],
      "args": [
        {
          "name": "amountOut",
          "type": "u64"
        }
      ]
    },
    {
      "name": "initialize",
      "discriminator": [
        175,
        175,
        109,
        31,
        13,
        152,
        155,
        237
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "mswMint"
        },
        {
          "name": "rewardVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  101,
                  119,
                  97,
                  114,
                  100,
                  95,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              }
            ]
          }
        },
        {
          "name": "program",
          "address": "EGGtDwQGuB6KnJT4sDst7yxPNB89yA1t3jBwTMcBpQNF"
        },
        {
          "name": "programData"
        },
        {
          "name": "tokenProgram"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "params",
          "type": {
            "defined": {
              "name": "configParams"
            }
          }
        }
      ]
    },
    {
      "name": "lend",
      "discriminator": [
        89,
        34,
        75,
        168,
        122,
        47,
        185,
        45
      ],
      "accounts": [
        {
          "name": "user",
          "signer": true
        },
        {
          "name": "lendPool",
          "writable": true
        },
        {
          "name": "mint",
          "relations": [
            "lendPool"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "lendPool"
          ]
        },
        {
          "name": "shareMint",
          "writable": true,
          "relations": [
            "lendPool"
          ]
        },
        {
          "name": "userToken",
          "writable": true
        },
        {
          "name": "userShares",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "token2022Program",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    },
    {
      "name": "openPosition",
      "discriminator": [
        135,
        128,
        47,
        77,
        15,
        152,
        240,
        49
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "accounts": [
            {
              "name": "pool",
              "writable": true
            },
            {
              "name": "tokenMint",
              "relations": [
                "pool"
              ]
            },
            {
              "name": "wsolMint",
              "address": "So11111111111111111111111111111111111111112"
            },
            {
              "name": "vaultToken",
              "writable": true,
              "relations": [
                "pool"
              ]
            },
            {
              "name": "vaultSol",
              "writable": true,
              "relations": [
                "pool"
              ]
            }
          ]
        },
        {
          "name": "tokenMint"
        },
        {
          "name": "wsolMint",
          "address": "So11111111111111111111111111111111111111112"
        },
        {
          "name": "position",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  111,
                  115,
                  105,
                  116,
                  105,
                  111,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "owner"
              },
              {
                "kind": "arg",
                "path": "params.id"
              }
            ]
          }
        },
        {
          "name": "ownerSol",
          "writable": true
        },
        {
          "name": "escrowToken",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  115,
                  99,
                  114,
                  111,
                  119,
                  95,
                  116,
                  111,
                  107,
                  101,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "position"
              }
            ]
          }
        },
        {
          "name": "escrowSol",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  115,
                  99,
                  114,
                  111,
                  119,
                  95,
                  115,
                  111,
                  108
                ]
              },
              {
                "kind": "account",
                "path": "position"
              }
            ]
          }
        },
        {
          "name": "lendPool",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "lendPool"
          ]
        },
        {
          "name": "refunds",
          "accounts": [
            {
              "name": "referencePool",
              "docs": [
                "Read-only on purpose: it may be the very pool that is being traded."
              ],
              "optional": true
            },
            {
              "name": "mswMint"
            },
            {
              "name": "rewardVault",
              "writable": true,
              "pda": {
                "seeds": [
                  {
                    "kind": "const",
                    "value": [
                      114,
                      101,
                      119,
                      97,
                      114,
                      100,
                      95,
                      118,
                      97,
                      117,
                      108,
                      116
                    ]
                  }
                ]
              }
            },
            {
              "name": "traderMsw",
              "docs": [
                "Where the trader receives MSW. Omit it to trade without refund."
              ],
              "writable": true,
              "optional": true
            }
          ]
        },
        {
          "name": "mintTokenProgram"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "token2022Program",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "params",
          "type": {
            "defined": {
              "name": "openParams"
            }
          }
        }
      ]
    },
    {
      "name": "payFee",
      "discriminator": [
        98,
        25,
        152,
        0,
        46,
        9,
        186,
        61
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "fees",
          "accounts": [
            {
              "name": "config",
              "writable": true,
              "pda": {
                "seeds": [
                  {
                    "kind": "const",
                    "value": [
                      99,
                      111,
                      110,
                      102,
                      105,
                      103
                    ]
                  }
                ]
              }
            },
            {
              "name": "stakePool",
              "writable": true,
              "pda": {
                "seeds": [
                  {
                    "kind": "const",
                    "value": [
                      115,
                      116,
                      97,
                      107,
                      101,
                      95,
                      112,
                      111,
                      111,
                      108
                    ]
                  }
                ]
              }
            },
            {
              "name": "stakeRewards",
              "writable": true,
              "pda": {
                "seeds": [
                  {
                    "kind": "const",
                    "value": [
                      115,
                      116,
                      97,
                      107,
                      101,
                      95,
                      114,
                      101,
                      119,
                      97,
                      114,
                      100,
                      115
                    ]
                  }
                ]
              }
            },
            {
              "name": "treasury",
              "docs": [
                "account and thereby stop all trades."
              ],
              "writable": true
            },
            {
              "name": "tokenProgram",
              "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
            },
            {
              "name": "systemProgram",
              "address": "11111111111111111111111111111111"
            }
          ]
        },
        {
          "name": "refunds",
          "accounts": [
            {
              "name": "referencePool",
              "docs": [
                "Read-only on purpose: it may be the very pool that is being traded."
              ],
              "optional": true
            },
            {
              "name": "mswMint"
            },
            {
              "name": "rewardVault",
              "writable": true,
              "pda": {
                "seeds": [
                  {
                    "kind": "const",
                    "value": [
                      114,
                      101,
                      119,
                      97,
                      114,
                      100,
                      95,
                      118,
                      97,
                      117,
                      108,
                      116
                    ]
                  }
                ]
              }
            },
            {
              "name": "traderMsw",
              "docs": [
                "Where the trader receives MSW. Omit it to trade without refund."
              ],
              "writable": true,
              "optional": true
            }
          ]
        },
        {
          "name": "token2022Program",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        }
      ],
      "args": [
        {
          "name": "lamports",
          "type": "u64"
        }
      ]
    },
    {
      "name": "placeOrder",
      "discriminator": [
        51,
        194,
        155,
        175,
        109,
        130,
        96,
        106
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true
        },
        {
          "name": "pool",
          "docs": [
            "Omitted for tokens that are not traded here."
          ],
          "optional": true
        },
        {
          "name": "order",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  111,
                  114,
                  100,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "owner"
              },
              {
                "kind": "arg",
                "path": "id"
              }
            ]
          }
        },
        {
          "name": "tokenMint",
          "relations": [
            "pool"
          ]
        },
        {
          "name": "wsolMint",
          "address": "So11111111111111111111111111111111111111112"
        },
        {
          "name": "ownerInput",
          "docs": [
            "The owner's wrapped SOL (buy) or tokens (sell)."
          ],
          "writable": true
        },
        {
          "name": "escrowToken",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  115,
                  99,
                  114,
                  111,
                  119,
                  95,
                  116,
                  111,
                  107,
                  101,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "order"
              }
            ]
          }
        },
        {
          "name": "escrowSol",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  115,
                  99,
                  114,
                  111,
                  119,
                  95,
                  115,
                  111,
                  108
                ]
              },
              {
                "kind": "account",
                "path": "order"
              }
            ]
          }
        },
        {
          "name": "mintTokenProgram"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "id",
          "type": "u64"
        },
        {
          "name": "isBuy",
          "type": "bool"
        },
        {
          "name": "amountIn",
          "type": "u64"
        },
        {
          "name": "minAmountOut",
          "type": "u64"
        },
        {
          "name": "stopPrice",
          "type": "u128"
        }
      ]
    },
    {
      "name": "proposeAdmin",
      "discriminator": [
        121,
        214,
        199,
        212,
        87,
        39,
        117,
        234
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "newAdmin",
          "type": {
            "option": "pubkey"
          }
        }
      ]
    },
    {
      "name": "removeLiquidity",
      "discriminator": [
        80,
        85,
        209,
        72,
        24,
        206,
        177,
        108
      ],
      "accounts": [
        {
          "name": "user",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "accounts": [
            {
              "name": "pool",
              "writable": true
            },
            {
              "name": "tokenMint",
              "relations": [
                "pool"
              ]
            },
            {
              "name": "wsolMint",
              "address": "So11111111111111111111111111111111111111112"
            },
            {
              "name": "vaultToken",
              "writable": true,
              "relations": [
                "pool"
              ]
            },
            {
              "name": "vaultSol",
              "writable": true,
              "relations": [
                "pool"
              ]
            }
          ]
        },
        {
          "name": "lpMint",
          "writable": true
        },
        {
          "name": "userToken",
          "writable": true
        },
        {
          "name": "userSol",
          "writable": true
        },
        {
          "name": "userLp",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "token2022Program",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        }
      ],
      "args": [
        {
          "name": "lpAmount",
          "type": "u64"
        },
        {
          "name": "minToken",
          "type": "u64"
        },
        {
          "name": "minSol",
          "type": "u64"
        }
      ]
    },
    {
      "name": "setPoolFeatures",
      "discriminator": [
        126,
        235,
        110,
        199,
        99,
        249,
        251,
        70
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "pool",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "refunds",
          "type": "bool"
        },
        {
          "name": "margin",
          "type": "bool"
        }
      ]
    },
    {
      "name": "setReferencePool",
      "discriminator": [
        114,
        7,
        14,
        115,
        206,
        213,
        220,
        167
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "pool",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "setTriggers",
      "discriminator": [
        28,
        175,
        115,
        134,
        112,
        29,
        71,
        250
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "position"
          ]
        },
        {
          "name": "position",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "takeProfit",
          "type": "u128"
        },
        {
          "name": "stopLoss",
          "type": "u128"
        }
      ]
    },
    {
      "name": "stake",
      "discriminator": [
        206,
        176,
        202,
        18,
        200,
        209,
        179,
        108
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "stakePool",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  116,
                  97,
                  107,
                  101,
                  95,
                  112,
                  111,
                  111,
                  108
                ]
              }
            ]
          }
        },
        {
          "name": "stake",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  116,
                  97,
                  107,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "owner"
              }
            ]
          }
        },
        {
          "name": "mswMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "stakeVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  116,
                  97,
                  107,
                  101,
                  95,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              }
            ]
          }
        },
        {
          "name": "ownerMsw",
          "writable": true
        },
        {
          "name": "mintTokenProgram"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    },
    {
      "name": "swapExactIn",
      "discriminator": [
        104,
        104,
        131,
        86,
        161,
        189,
        180,
        216
      ],
      "accounts": [
        {
          "name": "user",
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "accounts": [
            {
              "name": "pool",
              "writable": true
            },
            {
              "name": "tokenMint",
              "relations": [
                "pool"
              ]
            },
            {
              "name": "wsolMint",
              "address": "So11111111111111111111111111111111111111112"
            },
            {
              "name": "vaultToken",
              "writable": true,
              "relations": [
                "pool"
              ]
            },
            {
              "name": "vaultSol",
              "writable": true,
              "relations": [
                "pool"
              ]
            }
          ]
        },
        {
          "name": "userToken",
          "writable": true
        },
        {
          "name": "userSol",
          "writable": true
        },
        {
          "name": "refunds",
          "accounts": [
            {
              "name": "referencePool",
              "docs": [
                "Read-only on purpose: it may be the very pool that is being traded."
              ],
              "optional": true
            },
            {
              "name": "mswMint"
            },
            {
              "name": "rewardVault",
              "writable": true,
              "pda": {
                "seeds": [
                  {
                    "kind": "const",
                    "value": [
                      114,
                      101,
                      119,
                      97,
                      114,
                      100,
                      95,
                      118,
                      97,
                      117,
                      108,
                      116
                    ]
                  }
                ]
              }
            },
            {
              "name": "traderMsw",
              "docs": [
                "Where the trader receives MSW. Omit it to trade without refund."
              ],
              "writable": true,
              "optional": true
            }
          ]
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "token2022Program",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        }
      ],
      "args": [
        {
          "name": "isBuy",
          "type": "bool"
        },
        {
          "name": "amountIn",
          "type": "u64"
        },
        {
          "name": "minAmountOut",
          "type": "u64"
        }
      ]
    },
    {
      "name": "swapExactOut",
      "discriminator": [
        250,
        73,
        101,
        33,
        38,
        207,
        75,
        184
      ],
      "accounts": [
        {
          "name": "user",
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "accounts": [
            {
              "name": "pool",
              "writable": true
            },
            {
              "name": "tokenMint",
              "relations": [
                "pool"
              ]
            },
            {
              "name": "wsolMint",
              "address": "So11111111111111111111111111111111111111112"
            },
            {
              "name": "vaultToken",
              "writable": true,
              "relations": [
                "pool"
              ]
            },
            {
              "name": "vaultSol",
              "writable": true,
              "relations": [
                "pool"
              ]
            }
          ]
        },
        {
          "name": "userToken",
          "writable": true
        },
        {
          "name": "userSol",
          "writable": true
        },
        {
          "name": "refunds",
          "accounts": [
            {
              "name": "referencePool",
              "docs": [
                "Read-only on purpose: it may be the very pool that is being traded."
              ],
              "optional": true
            },
            {
              "name": "mswMint"
            },
            {
              "name": "rewardVault",
              "writable": true,
              "pda": {
                "seeds": [
                  {
                    "kind": "const",
                    "value": [
                      114,
                      101,
                      119,
                      97,
                      114,
                      100,
                      95,
                      118,
                      97,
                      117,
                      108,
                      116
                    ]
                  }
                ]
              }
            },
            {
              "name": "traderMsw",
              "docs": [
                "Where the trader receives MSW. Omit it to trade without refund."
              ],
              "writable": true,
              "optional": true
            }
          ]
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "token2022Program",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        }
      ],
      "args": [
        {
          "name": "isBuy",
          "type": "bool"
        },
        {
          "name": "amountOut",
          "type": "u64"
        },
        {
          "name": "maxAmountIn",
          "type": "u64"
        }
      ]
    },
    {
      "name": "swapTwoHop",
      "discriminator": [
        105,
        65,
        89,
        156,
        182,
        181,
        129,
        71
      ],
      "accounts": [
        {
          "name": "user",
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "accounts": [
            {
              "name": "pool",
              "writable": true
            },
            {
              "name": "tokenMint",
              "relations": [
                "pool"
              ]
            },
            {
              "name": "wsolMint",
              "address": "So11111111111111111111111111111111111111112"
            },
            {
              "name": "vaultToken",
              "writable": true,
              "relations": [
                "pool"
              ]
            },
            {
              "name": "vaultSol",
              "writable": true,
              "relations": [
                "pool"
              ]
            }
          ]
        },
        {
          "name": "poolOut",
          "writable": true
        },
        {
          "name": "tokenMint",
          "relations": [
            "poolOut"
          ]
        },
        {
          "name": "vaultToken",
          "writable": true,
          "relations": [
            "poolOut"
          ]
        },
        {
          "name": "vaultSol",
          "writable": true,
          "relations": [
            "poolOut"
          ]
        },
        {
          "name": "userIn",
          "writable": true
        },
        {
          "name": "userOut",
          "writable": true
        },
        {
          "name": "refunds",
          "accounts": [
            {
              "name": "referencePool",
              "docs": [
                "Read-only on purpose: it may be the very pool that is being traded."
              ],
              "optional": true
            },
            {
              "name": "mswMint"
            },
            {
              "name": "rewardVault",
              "writable": true,
              "pda": {
                "seeds": [
                  {
                    "kind": "const",
                    "value": [
                      114,
                      101,
                      119,
                      97,
                      114,
                      100,
                      95,
                      118,
                      97,
                      117,
                      108,
                      116
                    ]
                  }
                ]
              }
            },
            {
              "name": "traderMsw",
              "docs": [
                "Where the trader receives MSW. Omit it to trade without refund."
              ],
              "writable": true,
              "optional": true
            }
          ]
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "token2022Program",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        }
      ],
      "args": [
        {
          "name": "amountIn",
          "type": "u64"
        },
        {
          "name": "minAmountOut",
          "type": "u64"
        }
      ]
    },
    {
      "name": "unstake",
      "discriminator": [
        90,
        95,
        107,
        42,
        205,
        124,
        50,
        225
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true,
          "relations": [
            "stake"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "stakePool",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  116,
                  97,
                  107,
                  101,
                  95,
                  112,
                  111,
                  111,
                  108
                ]
              }
            ]
          }
        },
        {
          "name": "stake",
          "writable": true
        },
        {
          "name": "mswMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "wsolMint",
          "address": "So11111111111111111111111111111111111111112"
        },
        {
          "name": "stakeVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  116,
                  97,
                  107,
                  101,
                  95,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              }
            ]
          }
        },
        {
          "name": "stakeRewards",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  116,
                  97,
                  107,
                  101,
                  95,
                  114,
                  101,
                  119,
                  97,
                  114,
                  100,
                  115
                ]
              }
            ]
          }
        },
        {
          "name": "ownerMsw",
          "writable": true
        },
        {
          "name": "ownerSol",
          "writable": true
        },
        {
          "name": "mintTokenProgram"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    },
    {
      "name": "updateConfig",
      "discriminator": [
        29,
        158,
        252,
        191,
        10,
        83,
        219,
        99
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "params",
          "type": {
            "defined": {
              "name": "configParams"
            }
          }
        }
      ]
    },
    {
      "name": "withdraw",
      "discriminator": [
        183,
        18,
        70,
        156,
        148,
        109,
        161,
        34
      ],
      "accounts": [
        {
          "name": "user",
          "signer": true
        },
        {
          "name": "lendPool",
          "writable": true
        },
        {
          "name": "mint",
          "relations": [
            "lendPool"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "lendPool"
          ]
        },
        {
          "name": "shareMint",
          "writable": true,
          "relations": [
            "lendPool"
          ]
        },
        {
          "name": "userToken",
          "writable": true
        },
        {
          "name": "userShares",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "token2022Program",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        }
      ],
      "args": [
        {
          "name": "shares",
          "type": "u64"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "config",
      "discriminator": [
        155,
        12,
        170,
        224,
        30,
        250,
        204,
        130
      ]
    },
    {
      "name": "lendPool",
      "discriminator": [
        35,
        125,
        63,
        117,
        53,
        74,
        205,
        159
      ]
    },
    {
      "name": "order",
      "discriminator": [
        134,
        173,
        223,
        185,
        77,
        86,
        28,
        51
      ]
    },
    {
      "name": "pool",
      "discriminator": [
        241,
        154,
        109,
        4,
        17,
        177,
        109,
        188
      ]
    },
    {
      "name": "position",
      "discriminator": [
        170,
        188,
        143,
        228,
        122,
        64,
        247,
        208
      ]
    },
    {
      "name": "stakeAccount",
      "discriminator": [
        80,
        158,
        67,
        124,
        50,
        189,
        192,
        255
      ]
    },
    {
      "name": "stakePool",
      "discriminator": [
        121,
        34,
        206,
        21,
        79,
        127,
        255,
        28
      ]
    }
  ],
  "events": [
    {
      "name": "feePaid",
      "discriminator": [
        159,
        12,
        52,
        212,
        249,
        36,
        24,
        18
      ]
    },
    {
      "name": "feeRefunded",
      "discriminator": [
        174,
        73,
        232,
        90,
        116,
        128,
        229,
        22
      ]
    },
    {
      "name": "poolCreated",
      "discriminator": [
        202,
        44,
        41,
        88,
        104,
        220,
        157,
        82
      ]
    },
    {
      "name": "positionClosed",
      "discriminator": [
        157,
        163,
        227,
        228,
        13,
        97,
        138,
        121
      ]
    },
    {
      "name": "trade",
      "discriminator": [
        24,
        254,
        218,
        152,
        253,
        43,
        18,
        81
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "mathOverflow",
      "msg": "Arithmetic overflow"
    },
    {
      "code": 6001,
      "name": "zeroAmount",
      "msg": "Amount must be greater than zero"
    },
    {
      "code": 6002,
      "name": "slippageExceeded",
      "msg": "Result is worse than the slippage limit"
    },
    {
      "code": 6003,
      "name": "insufficientLiquidity",
      "msg": "Not enough liquidity"
    },
    {
      "code": 6004,
      "name": "invalidMint",
      "msg": "Every pool pairs a token with SOL; SOL itself cannot be the token"
    },
    {
      "code": 6005,
      "name": "unsupportedMintExtension",
      "msg": "Mint uses a Token-2022 extension that pools cannot support safely"
    },
    {
      "code": 6006,
      "name": "mintNotFixedSupply",
      "msg": "MSW must have a fixed supply: revoke mint and freeze authority first"
    },
    {
      "code": 6007,
      "name": "notUpgradeAuthority",
      "msg": "Only the program's upgrade authority may initialize MoonSwap"
    },
    {
      "code": 6008,
      "name": "unauthorized",
      "msg": "Signer is not allowed to do this"
    },
    {
      "code": 6009,
      "name": "invalidConfig",
      "msg": "Configuration value is out of range"
    },
    {
      "code": 6010,
      "name": "invalidReferencePool",
      "msg": "The reference pool must be the MSW/SOL pool"
    },
    {
      "code": 6011,
      "name": "marginDisabled",
      "msg": "Margin trading is not enabled for this pool"
    },
    {
      "code": 6012,
      "name": "leverageTooHigh",
      "msg": "Leverage is too high"
    },
    {
      "code": 6013,
      "name": "openInterestExceeded",
      "msg": "The margin limit of this pool is reached"
    },
    {
      "code": 6014,
      "name": "priceDeviation",
      "msg": "Price is too far from its recent average, try again shortly"
    },
    {
      "code": 6015,
      "name": "stopNeedsPool",
      "msg": "Stop orders need a pool that provides the price"
    },
    {
      "code": 6016,
      "name": "triggerNotReached",
      "msg": "Neither liquidation nor stop/take-profit price is reached"
    }
  ],
  "types": [
    {
      "name": "average",
      "docs": [
        "Time-weighted moving average. A price only gains weight by standing for a while, so",
        "moving it within one transaction (or one second) has no effect."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          "u128"
        ]
      }
    },
    {
      "name": "config",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "pendingAdmin",
            "type": {
              "option": "pubkey"
            }
          },
          {
            "name": "mswMint",
            "type": "pubkey"
          },
          {
            "name": "referencePool",
            "docs": [
              "MSW/SOL pool that prices the refunds. Nothing is refunded until it is set."
            ],
            "type": {
              "option": "pubkey"
            }
          },
          {
            "name": "params",
            "type": {
              "defined": {
                "name": "configParams"
              }
            }
          },
          {
            "name": "refundDay",
            "docs": [
              "UTC day `refunded_today` refers to."
            ],
            "type": "i64"
          },
          {
            "name": "refundedToday",
            "type": "u64"
          },
          {
            "name": "refundedTotal",
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "configParams",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "treasury",
            "docs": [
              "Owner of the token account that receives protocol fees."
            ],
            "type": "pubkey"
          },
          {
            "name": "lpFeeBps",
            "docs": [
              "Fee that stays in the pool for liquidity providers."
            ],
            "type": "u16"
          },
          {
            "name": "protocolFeeBps",
            "docs": [
              "Fee that goes to stakers and treasury."
            ],
            "type": "u16"
          },
          {
            "name": "stakerShareBps",
            "docs": [
              "Share of the protocol fee for MSW stakers; the treasury gets the rest."
            ],
            "type": "u16"
          },
          {
            "name": "refundBps",
            "docs": [
              "Share of the trading fee paid back in MSW; 10 000 = all of it."
            ],
            "type": "u16"
          },
          {
            "name": "dailyRefundCap",
            "docs": [
              "Most MSW (base units) all traders together can receive per UTC day."
            ],
            "type": "u64"
          },
          {
            "name": "priceWindowSecs",
            "docs": [
              "Averaging window of the MSW price used for refunds."
            ],
            "type": "u32"
          },
          {
            "name": "maxLeverage",
            "docs": [
              "Highest leverage for new positions."
            ],
            "type": "u8"
          },
          {
            "name": "maintenanceMarginBps",
            "docs": [
              "Positions with less equity than this share of their value can be liquidated."
            ],
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "feePaid",
      "docs": [
        "Trading fee of a swap that used outside liquidity in the same transaction."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "payer",
            "type": "pubkey"
          },
          {
            "name": "fee",
            "type": "u64"
          },
          {
            "name": "feeBps",
            "docs": [
              "Fee rate the app was supposed to charge, to tell the size of the trade."
            ],
            "type": "u16"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "feeRefunded",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "trader",
            "type": "pubkey"
          },
          {
            "name": "fee",
            "type": "u64"
          },
          {
            "name": "mswAmount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "lendPool",
      "docs": [
        "Lenders deposit one asset, margin traders borrow it."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "vault",
            "type": "pubkey"
          },
          {
            "name": "shareMint",
            "type": "pubkey"
          },
          {
            "name": "cash",
            "docs": [
              "Lendable balance, tracked separately from the vault."
            ],
            "type": "u64"
          },
          {
            "name": "debt",
            "docs": [
              "Outstanding debt including accrued interest."
            ],
            "type": "u64"
          },
          {
            "name": "debtShares",
            "type": "u64"
          },
          {
            "name": "lastAccrual",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "openParams",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "id",
            "type": "u64"
          },
          {
            "name": "isLong",
            "type": "bool"
          },
          {
            "name": "collateral",
            "docs": [
              "Own lamports."
            ],
            "type": "u64"
          },
          {
            "name": "borrow",
            "docs": [
              "Lamports (long) or tokens (short) to borrow."
            ],
            "type": "u64"
          },
          {
            "name": "minAmountOut",
            "docs": [
              "Least tokens bought (long) or lamports received (short)."
            ],
            "type": "u64"
          },
          {
            "name": "takeProfit",
            "type": "u128"
          },
          {
            "name": "stopLoss",
            "type": "u128"
          }
        ]
      }
    },
    {
      "name": "order",
      "docs": [
        "Resting order. The input sits in an escrow only this program can move."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "tokenMint",
            "type": "pubkey"
          },
          {
            "name": "pool",
            "docs": [
              "None if the token has no pool here; then only `fill_order` can complete the order."
            ],
            "type": {
              "option": "pubkey"
            }
          },
          {
            "name": "id",
            "type": "u64"
          },
          {
            "name": "isBuy",
            "type": "bool"
          },
          {
            "name": "amountIn",
            "docs": [
              "SOL for buys, tokens for sells."
            ],
            "type": "u64"
          },
          {
            "name": "minAmountOut",
            "docs": [
              "The limit: executing for less is impossible."
            ],
            "type": "u64"
          },
          {
            "name": "stopPrice",
            "docs": [
              "Zero for limit orders. Otherwise the order wakes up once the averaged price has",
              "fallen to (sell) or risen to (buy) this value."
            ],
            "type": "u128"
          },
          {
            "name": "createdAt",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "pool",
      "docs": [
        "TOKEN/SOL pool."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "tokenMint",
            "type": "pubkey"
          },
          {
            "name": "vaultToken",
            "type": "pubkey"
          },
          {
            "name": "vaultSol",
            "type": "pubkey"
          },
          {
            "name": "lpMint",
            "type": "pubkey"
          },
          {
            "name": "reserveToken",
            "docs": [
              "Tracked separately from vault balances, so donations cannot move the price."
            ],
            "type": "u64"
          },
          {
            "name": "reserveSol",
            "type": "u64"
          },
          {
            "name": "lpFees",
            "docs": [
              "Lamports earned by the liquidity providers. Kept out of the price curve: as part of",
              "the reserves they would raise the token price, and a trader selling back what they",
              "just bought would recover part of a fee that is refunded already."
            ],
            "type": "u64"
          },
          {
            "name": "protocolFees",
            "docs": [
              "Lamports waiting for stakers and treasury."
            ],
            "type": "u64"
          },
          {
            "name": "slowPrice",
            "docs": [
              "Averages of the price over `price_window_secs` and `MARGIN_WINDOW_SECS`."
            ],
            "type": {
              "defined": {
                "name": "average"
              }
            }
          },
          {
            "name": "fastPrice",
            "type": {
              "defined": {
                "name": "average"
              }
            }
          },
          {
            "name": "lastUpdate",
            "type": "i64"
          },
          {
            "name": "refundsEnabled",
            "docs": [
              "Both are set by the admin after vetting the pool; see README."
            ],
            "type": "bool"
          },
          {
            "name": "marginEnabled",
            "type": "bool"
          },
          {
            "name": "borrowedSol",
            "docs": [
              "Principal currently borrowed by long and short positions of this pool."
            ],
            "type": "u64"
          },
          {
            "name": "borrowedToken",
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "poolCreated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "tokenMint",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "position",
      "docs": [
        "Isolated margin position. Longs borrow SOL and hold tokens, shorts borrow tokens and",
        "hold SOL (collateral and sale proceeds). Holdings never leave the program."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "id",
            "type": "u64"
          },
          {
            "name": "isLong",
            "type": "bool"
          },
          {
            "name": "collateral",
            "docs": [
              "Lamports put in by the owner."
            ],
            "type": "u64"
          },
          {
            "name": "held",
            "docs": [
              "Tokens (long) or lamports (short)."
            ],
            "type": "u64"
          },
          {
            "name": "debtShares",
            "type": "u64"
          },
          {
            "name": "principal",
            "docs": [
              "Originally borrowed amount: lamports (long) or tokens (short)."
            ],
            "type": "u64"
          },
          {
            "name": "entrySol",
            "docs": [
              "SOL and tokens of the opening trade; their ratio is the entry price."
            ],
            "type": "u64"
          },
          {
            "name": "entryToken",
            "type": "u64"
          },
          {
            "name": "takeProfit",
            "docs": [
              "Zero = not set."
            ],
            "type": "u128"
          },
          {
            "name": "stopLoss",
            "type": "u128"
          },
          {
            "name": "openedAt",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "positionClosed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "position",
            "type": "pubkey"
          },
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "isLong",
            "type": "bool"
          },
          {
            "name": "liquidated",
            "type": "bool"
          },
          {
            "name": "collateral",
            "type": "u64"
          },
          {
            "name": "entrySol",
            "docs": [
              "Trades that opened and closed the position."
            ],
            "type": "u64"
          },
          {
            "name": "entryToken",
            "type": "u64"
          },
          {
            "name": "exitSol",
            "type": "u64"
          },
          {
            "name": "exitToken",
            "type": "u64"
          },
          {
            "name": "openedAt",
            "type": "i64"
          },
          {
            "name": "closedAt",
            "type": "i64"
          },
          {
            "name": "payout",
            "docs": [
              "Lamports paid out to the owner, without account rent and keeper tip."
            ],
            "type": "u64"
          },
          {
            "name": "badDebt",
            "docs": [
              "Debt the lenders could not recover, in units of the borrowed asset."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "stakeAccount",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "rewardPerToken",
            "docs": [
              "`StakePool::reward_per_token` up to which `pending` is settled."
            ],
            "type": "u128"
          },
          {
            "name": "pending",
            "docs": [
              "Lamports ready to be claimed."
            ],
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "stakePool",
      "docs": [
        "All staked MSW and the SOL that is being paid out to stakers."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "totalStaked",
            "type": "u64"
          },
          {
            "name": "rewardPerToken",
            "docs": [
              "Lamports earned so far by one base unit of MSW that was staked all along, Q64.64."
            ],
            "type": "u128"
          },
          {
            "name": "undistributed",
            "docs": [
              "Lamports that are released evenly until `period_end`."
            ],
            "type": "u64"
          },
          {
            "name": "periodEnd",
            "type": "i64"
          },
          {
            "name": "lastUpdate",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "trade",
      "docs": [
        "Emitted for every trade against a pool; charts are built from these. Orders filled with",
        "outside liquidity carry the token mint as `pool` and no reserves."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "trader",
            "type": "pubkey"
          },
          {
            "name": "kind",
            "type": {
              "defined": {
                "name": "tradeKind"
              }
            }
          },
          {
            "name": "isBuy",
            "type": "bool"
          },
          {
            "name": "solAmount",
            "docs": [
              "SOL the trader paid (buy, fee included) or received (sell, fee deducted)."
            ],
            "type": "u64"
          },
          {
            "name": "tokenAmount",
            "type": "u64"
          },
          {
            "name": "fee",
            "docs": [
              "Trading fee in lamports."
            ],
            "type": "u64"
          },
          {
            "name": "reserveSol",
            "type": "u64"
          },
          {
            "name": "reserveToken",
            "type": "u64"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "tradeKind",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "swap"
          },
          {
            "name": "limitOrder"
          },
          {
            "name": "openPosition"
          },
          {
            "name": "closePosition"
          },
          {
            "name": "liquidation"
          }
        ]
      }
    }
  ]
};
