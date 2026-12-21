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
    "description": "MoonSwap: constant-product AMM for Solana with MSW trading rewards"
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
          "name": "pool",
          "writable": true
        },
        {
          "name": "mintA",
          "relations": [
            "pool"
          ]
        },
        {
          "name": "mintB",
          "relations": [
            "pool"
          ]
        },
        {
          "name": "vaultA",
          "writable": true,
          "relations": [
            "pool"
          ]
        },
        {
          "name": "vaultB",
          "writable": true,
          "relations": [
            "pool"
          ]
        },
        {
          "name": "lpMint",
          "writable": true,
          "relations": [
            "pool"
          ]
        },
        {
          "name": "userA",
          "writable": true
        },
        {
          "name": "userB",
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
          "name": "desiredA",
          "type": "u64"
        },
        {
          "name": "desiredB",
          "type": "u64"
        },
        {
          "name": "minA",
          "type": "u64"
        },
        {
          "name": "minB",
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
          "name": "pool",
          "writable": true
        },
        {
          "name": "mintA",
          "relations": [
            "pool"
          ]
        },
        {
          "name": "mintB",
          "relations": [
            "pool"
          ]
        },
        {
          "name": "vaultA",
          "writable": true,
          "relations": [
            "pool"
          ]
        },
        {
          "name": "vaultB",
          "writable": true,
          "relations": [
            "pool"
          ]
        },
        {
          "name": "treasuryA",
          "writable": true
        },
        {
          "name": "treasuryB",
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
                "path": "mintA"
              },
              {
                "kind": "account",
                "path": "mintB"
              }
            ]
          }
        },
        {
          "name": "mintA"
        },
        {
          "name": "mintB"
        },
        {
          "name": "vaultA",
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
                "path": "mintA"
              }
            ]
          }
        },
        {
          "name": "vaultB",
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
                "path": "mintB"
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
          "name": "tokenProgramA"
        },
        {
          "name": "tokenProgramB"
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
          "name": "pool",
          "writable": true
        },
        {
          "name": "mintA",
          "relations": [
            "pool"
          ]
        },
        {
          "name": "mintB",
          "relations": [
            "pool"
          ]
        },
        {
          "name": "vaultA",
          "writable": true,
          "relations": [
            "pool"
          ]
        },
        {
          "name": "vaultB",
          "writable": true,
          "relations": [
            "pool"
          ]
        },
        {
          "name": "lpMint",
          "writable": true,
          "relations": [
            "pool"
          ]
        },
        {
          "name": "userA",
          "writable": true
        },
        {
          "name": "userB",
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
          "name": "minA",
          "type": "u64"
        },
        {
          "name": "minB",
          "type": "u64"
        }
      ]
    },
    {
      "name": "setPoolRewards",
      "discriminator": [
        146,
        131,
        87,
        184,
        82,
        68,
        58,
        183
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
          "name": "enabled",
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
          "name": "pool",
          "writable": true
        },
        {
          "name": "mintIn"
        },
        {
          "name": "mintOut"
        },
        {
          "name": "vaultIn",
          "writable": true
        },
        {
          "name": "vaultOut",
          "writable": true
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
          "name": "rewards",
          "accounts": [
            {
              "name": "referencePool",
              "docs": [
                "Read-only on purpose: it may be the very pool that is being traded."
              ],
              "optional": true
            },
            {
              "name": "volumePool",
              "docs": [
                "Vetted X/WSOL pool that values orders containing neither WSOL nor MSW."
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
              "name": "userMsw",
              "docs": [
                "Where the trader receives MSW. Omit it to trade without rewards."
              ],
              "writable": true,
              "optional": true
            },
            {
              "name": "instructions",
              "address": "Sysvar1nstructions1111111111111111111111111"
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
          "name": "pool",
          "writable": true
        },
        {
          "name": "mintIn"
        },
        {
          "name": "mintOut"
        },
        {
          "name": "vaultIn",
          "writable": true
        },
        {
          "name": "vaultOut",
          "writable": true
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
          "name": "rewards",
          "accounts": [
            {
              "name": "referencePool",
              "docs": [
                "Read-only on purpose: it may be the very pool that is being traded."
              ],
              "optional": true
            },
            {
              "name": "volumePool",
              "docs": [
                "Vetted X/WSOL pool that values orders containing neither WSOL nor MSW."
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
              "name": "userMsw",
              "docs": [
                "Where the trader receives MSW. Omit it to trade without rewards."
              ],
              "writable": true,
              "optional": true
            },
            {
              "name": "instructions",
              "address": "Sysvar1nstructions1111111111111111111111111"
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
          "name": "pool1",
          "writable": true
        },
        {
          "name": "pool2",
          "writable": true
        },
        {
          "name": "mintIn"
        },
        {
          "name": "mintMid"
        },
        {
          "name": "mintOut"
        },
        {
          "name": "vault1In",
          "writable": true
        },
        {
          "name": "vault1Out",
          "writable": true
        },
        {
          "name": "vault2In",
          "writable": true
        },
        {
          "name": "vault2Out",
          "writable": true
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
          "name": "rewards",
          "accounts": [
            {
              "name": "referencePool",
              "docs": [
                "Read-only on purpose: it may be the very pool that is being traded."
              ],
              "optional": true
            },
            {
              "name": "volumePool",
              "docs": [
                "Vetted X/WSOL pool that values orders containing neither WSOL nor MSW."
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
              "name": "userMsw",
              "docs": [
                "Where the trader receives MSW. Omit it to trade without rewards."
              ],
              "writable": true,
              "optional": true
            },
            {
              "name": "instructions",
              "address": "Sysvar1nstructions1111111111111111111111111"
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
    }
  ],
  "events": [
    {
      "name": "liquidityAdded",
      "discriminator": [
        154,
        26,
        221,
        108,
        238,
        64,
        217,
        161
      ]
    },
    {
      "name": "liquidityRemoved",
      "discriminator": [
        225,
        105,
        216,
        39,
        124,
        116,
        169,
        189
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
      "name": "swapped",
      "discriminator": [
        217,
        52,
        52,
        83,
        147,
        135,
        96,
        109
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
      "msg": "Pool does not have enough liquidity"
    },
    {
      "code": 6004,
      "name": "invalidMintOrder",
      "msg": "Mints must be passed in ascending order and differ"
    },
    {
      "code": 6005,
      "name": "invalidMint",
      "msg": "Mint does not belong to this pool"
    },
    {
      "code": 6006,
      "name": "invalidVault",
      "msg": "Vault does not belong to this pool"
    },
    {
      "code": 6007,
      "name": "unsupportedMintExtension",
      "msg": "Mint uses a Token-2022 extension that pools cannot support safely"
    },
    {
      "code": 6008,
      "name": "mintNotFixedSupply",
      "msg": "MSW must have a fixed supply: revoke mint and freeze authority first"
    },
    {
      "code": 6009,
      "name": "notUpgradeAuthority",
      "msg": "Only the program's upgrade authority may initialize MoonSwap"
    },
    {
      "code": 6010,
      "name": "unauthorized",
      "msg": "Signer is not the admin"
    },
    {
      "code": 6011,
      "name": "invalidConfig",
      "msg": "Configuration value is out of range"
    },
    {
      "code": 6012,
      "name": "invalidReferencePool",
      "msg": "The reference pool must be the MSW/WSOL pool"
    },
    {
      "code": 6013,
      "name": "invalidRoute",
      "msg": "The two hops do not share an intermediate token"
    }
  ],
  "types": [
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
              "MSW/WSOL pool used to price rewards. No rewards are paid until it is set."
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
            "name": "rewardDay",
            "docs": [
              "UTC day `rewards_today` refers to."
            ],
            "type": "i64"
          },
          {
            "name": "rewardsToday",
            "type": "u64"
          },
          {
            "name": "rewardsTotal",
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "rewardVaultBump",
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
              "Owner of the token accounts that receive protocol fees."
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
              "Fee that goes to the treasury."
            ],
            "type": "u16"
          },
          {
            "name": "rewardBps",
            "docs": [
              "Share of the order volume paid back in MSW."
            ],
            "type": "u16"
          },
          {
            "name": "dailyRewardCap",
            "docs": [
              "Most MSW (base units) all traders together can receive per UTC day."
            ],
            "type": "u64"
          },
          {
            "name": "maxTxCostLamports",
            "docs": [
              "Most lamports of network fees refunded per transaction."
            ],
            "type": "u64"
          },
          {
            "name": "twapWindowSecs",
            "docs": [
              "Averaging window of the price oracle."
            ],
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "liquidityAdded",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "amountA",
            "type": "u64"
          },
          {
            "name": "amountB",
            "type": "u64"
          },
          {
            "name": "lpMinted",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "liquidityRemoved",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "amountA",
            "type": "u64"
          },
          {
            "name": "amountB",
            "type": "u64"
          },
          {
            "name": "lpBurned",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "oracle",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "windowStart",
            "type": "i64"
          },
          {
            "name": "lastUpdate",
            "type": "i64"
          },
          {
            "name": "accumulatorA",
            "docs": [
              "Sum of price * seconds since `window_start`."
            ],
            "type": "u128"
          },
          {
            "name": "accumulatorB",
            "type": "u128"
          },
          {
            "name": "twapA",
            "docs": [
              "Average of the last completed window: value of one A in B (and vice versa).",
              "Zero means \"not available\"."
            ],
            "type": "u128"
          },
          {
            "name": "twapB",
            "type": "u128"
          }
        ]
      }
    },
    {
      "name": "pool",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mintA",
            "type": "pubkey"
          },
          {
            "name": "mintB",
            "type": "pubkey"
          },
          {
            "name": "vaultA",
            "type": "pubkey"
          },
          {
            "name": "vaultB",
            "type": "pubkey"
          },
          {
            "name": "lpMint",
            "type": "pubkey"
          },
          {
            "name": "reserveA",
            "docs": [
              "Tracked separately from vault balances, so donations cannot move the price."
            ],
            "type": "u64"
          },
          {
            "name": "reserveB",
            "type": "u64"
          },
          {
            "name": "protocolFeesA",
            "type": "u64"
          },
          {
            "name": "protocolFeesB",
            "type": "u64"
          },
          {
            "name": "rewardsEnabled",
            "docs": [
              "Set by the admin after vetting the pool; see README \"Rewards\"."
            ],
            "type": "bool"
          },
          {
            "name": "oracle",
            "type": {
              "defined": {
                "name": "oracle"
              }
            }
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
            "name": "mintA",
            "type": "pubkey"
          },
          {
            "name": "mintB",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "swapped",
      "docs": [
        "One event per order; a two-hop order is still a single order."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "secondPool",
            "type": {
              "option": "pubkey"
            }
          },
          {
            "name": "mintIn",
            "type": "pubkey"
          },
          {
            "name": "mintOut",
            "type": "pubkey"
          },
          {
            "name": "amountIn",
            "type": "u64"
          },
          {
            "name": "amountOut",
            "type": "u64"
          },
          {
            "name": "reward",
            "docs": [
              "MSW paid to the user."
            ],
            "type": "u64"
          },
          {
            "name": "txCostLamports",
            "docs": [
              "Network fee in lamports that is included in `reward`."
            ],
            "type": "u64"
          }
        ]
      }
    }
  ],
  "constants": [
    {
      "name": "configSeed",
      "type": "bytes",
      "value": "[99, 111, 110, 102, 105, 103]"
    },
    {
      "name": "lpMintSeed",
      "type": "bytes",
      "value": "[108, 112, 95, 109, 105, 110, 116]"
    },
    {
      "name": "poolSeed",
      "type": "bytes",
      "value": "[112, 111, 111, 108]"
    },
    {
      "name": "rewardVaultSeed",
      "type": "bytes",
      "value": "[114, 101, 119, 97, 114, 100, 95, 118, 97, 117, 108, 116]"
    },
    {
      "name": "vaultSeed",
      "type": "bytes",
      "value": "[118, 97, 117, 108, 116]"
    }
  ]
};
