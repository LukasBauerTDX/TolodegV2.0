# MoonSwap (MSW)

Dezentrale Exchange für Solana nach dem Vorbild von Uniswap v2. Bei jedem Tausch in einem
freigeschalteten Pool bekommt der Trader **die Netzwerkgebühr + 1 % des Ordervolumens in MSW**
ausgezahlt, in derselben Transaktion.

> **Nicht auditiert.** Vor einem Mainnet-Start gehören ein externes Audit und eine rechtliche
> Prüfung dazu (in der EU z. B. MiCA). Lies vorher unbedingt „Wirtschaftlichkeit der Rewards“.

| Uniswap v2 | MoonSwap |
| --- | --- |
| Factory, ein Pool pro Paar, für alle offen | `create_pool` |
| `x · y = k`, 0,30 % Gebühr | gleich: 0,25 % an LPs, 0,05 % an die Treasury |
| LP-Token, 1000 gesperrte Anteile | gleich, LP-Token sind normale SPL-Token |
| Router mit Zwischenstation | `swap_exact_in`, `swap_exact_out`, `swap_two_hop` |
| TWAP-Oracle | in jedem Pool eingebaut, bestimmt den MSW-Kurs für Rewards |
| – | MSW-Rewards |

## Aufbau

- `programs/moonswap` – On-Chain-Programm (Rust, Anchor) und Tests
- `app` – Web-App (React); `app/src/lib/moonswap.ts` ist der TypeScript-Client
- `scripts` – Start, Verwaltung, End-to-End-Test

## Lokal starten

Voraussetzungen: Rust, Node 22, [Solana CLI 4.5](https://docs.anza.xyz/cli/install),
`cargo install cargo-build-sbf --locked` und `cargo install anchor-cli --version 1.2.2 --locked`.

```bash
npm install
npm run build:program
npm run localnet                           # Terminal 1: lokale Blockchain mit MoonSwap
TWAP_WINDOW=60 npm run setup               # Terminal 2: MSW, Reward-Vorrat, MSW/SOL-Pool
VITE_RPC_URL=http://127.0.0.1:8899 npm run dev
```

Im lokalen Netz gibt es in der App eine Test-Wallet („Burner“) und Test-SOL auf Knopfdruck.

Tests:

```bash
npm run build:program && npm run test:program   # Programm im simulierten Solana
npm run test:client                             # Berechnungen im Client
npm run test:e2e                                # Client gegen das laufende lokale Netz
```

## Auf Devnet / Mainnet bringen

```bash
npm run new-program-id      # einmalig: eigene Programmadresse. Den Schlüssel
                            # target/deploy/moonswap-keypair.json sicher aufbewahren!
solana program deploy target/deploy/moonswap.so \
  --program-id target/deploy/moonswap-keypair.json --url devnet
RPC_URL=https://api.devnet.solana.com npm run setup
VITE_RPC_URL=https://api.devnet.solana.com npm run build    # Ergebnis: app/dist
```

`setup` muss mit der Wallet laufen, die das Programm deployt hat, und verlangt auf Mainnet
`npm run setup -- --mainnet`. Einstellbar per Umgebungsvariable: `WALLET`, `TREASURY`, `MSW_SUPPLY` (1 Mrd.),
`MSW_REWARDS` (600 Mio.), `POOL_MSW` (10 Mio.), `POOL_SOL` (10), `DAILY_REWARD_CAP` (1 Mio.),
`TWAP_WINDOW` (600 s), `MSW_METADATA_URI`. `POOL_MSW`/`POOL_SOL` legen den Startkurs fest.

Verwaltung: `npm run admin` zeigt alle Befehle. Neue Pools erhalten Rewards erst nach
`npm run admin -- rewards <mint> <mint> on`.

## Rewards

**Auszahlung.** `(1 % × Volumen in SOL + Netzwerkgebühr) ÷ MSW-Kurs`, überwiesen aus einem
Vorrat, den nur das Programm bewegen kann. MSW hat eine feste Menge; nachprägen kann niemand.
Eine Order über zwei Pools zählt einmal.

**Volumen.** Enthält die Order SOL oder MSW, zählt dieser Betrag. Sonst wird über einen
freigeschalteten Token/SOL-Pool umgerechnet; fehlt er, gibt es keinen Reward.

**Netzwerkgebühr.** Grundgebühr einer Signatur + Priority Fee, höchstens 100 000 Lamports,
einmal pro Transaktion und nur bei direktem Aufruf. Kosten für neue Token-Konten zählen nicht.

**Kurs.** Der niedrigere Wert aus aktuellem Kurs und 10-Minuten-Durchschnitt. Ein kurzer
Kursausschlag erhöht die Rewards deshalb nicht.

**Kein Reward** gibt es, solange das erste Preisfenster läuft, wenn das Tageslimit oder der Vorrat
erschöpft ist oder der Pool nicht freigeschaltet ist. Der Tausch selbst funktioniert immer.

### Wirtschaftlichkeit der Rewards

Mit den Standardwerten bekommt ein Trader mehr zurück, als er zahlt: 1 % Reward gegen 0,30 %
Gebühr. Wer nur hin- und hertauscht (Wash-Trading), macht Gewinn – im Test
`wash_trading_pays_unless_fees_cover_the_reward` rund **1,4 % pro Runde**, solange sich MSW zum
aktuellen Kurs verkaufen lässt. Es ist damit zu rechnen, dass Bots das Tageslimit regelmäßig
leeren und die MSW sofort verkaufen. Freischaltung, Tageslimit und Gebührendeckel begrenzen den
Schaden, beseitigen den Anreiz aber nicht.

Selbsttragend wird das Modell, wenn die Gebühr den Reward deckt:

```bash
npm run admin -- set protocolFeeBps 100    # 1,00 % Treasury + 0,25 % LPs
```

Dann kostet eine Runde im selben Test rund 0,5 %, und die Treasury nimmt für jeden Reward etwa
den Gegenwert ein. Alternativ `rewardBps` unter die Protokollgebühr senken. Entscheidend ist die
Protokollgebühr: LP-Gebühren fließen an einen Angreifer zurück, wenn ihm der Pool gehört.

## Sicherheitsmodell

- Der Admin kann Gebühren (zusammen max. 5 %), Rewards, Limits und Freischaltungen ändern. Er
  kann weder Pool-Guthaben noch den Reward-Vorrat abziehen und Pools nicht anhalten.
- Wer die **Upgrade-Berechtigung** des Programms besitzt, kann den Code austauschen und damit
  alles. Vor dem Mainnet-Start auf eine Multisig übertragen oder abgeben, ebenso Admin
  (`npm run admin -- propose …`, dann `accept`) und Treasury.
- Nur Pools mit echter, breit verteilter Liquidität freischalten. Der MSW/SOL-Pool bestimmt den
  Reward-Kurs; ist er dünn, lässt sich auch der Durchschnitt manipulieren.
- Token-2022-Mints mit Transfer-Gebühr, Transfer-Hook, Permanent Delegate o. Ä. werden abgelehnt.
- Jeder kann einen Token mit beliebigem Namen anlegen. Die App zeigt deshalb die Mint-Adresse an.
