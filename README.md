# MoonSwap (MSW)

Dezentrale Börse für Solana nach dem Vorbild von Uniswap v2, mit Trading-Oberfläche: Kerzencharts,
Limit- und Stop-Orders, Long/Short mit Hebel. Die Handelsgebühr wird in SOL bezahlt und kommt
**im vollen Gegenwert in MSW zurück**, in derselben Transaktion.

> **Nicht auditiert.** Vor einem Start mit echtem Geld gehören ein externes Audit und eine
> rechtliche Prüfung dazu. Gehebelter Handel kann in der EU als Finanzinstrument gelten und eine
> Erlaubnis brauchen (MiFID II, in Deutschland BaFin), dazu kommt MiCA für den Token.

## Funktionen

| | |
| --- | --- |
| Pools | `x · y = k`, jeder kann einen Token gegen SOL listen |
| Gebühr | 0,30 % je Trade, immer in SOL: 0,25 % an die Einzahler, 0,05 % an die Treasury |
| Erstattung | die ganze Handelsgebühr in MSW, in freigeschalteten Märkten |
| Orders | Markt, Limit, Stop; Tausch Token → Token läuft über SOL |
| Margin | Long und Short bis 5×, Take-Profit, Stop-Loss, Liquidation |
| Verleihen | Einzahler finanzieren die Margin-Positionen und erhalten Zinsen |
| Wallets | Phantom, Solflare und alle anderen mit Wallet-Standard. Die App hat keine eigene Wallet und verwahrt keine Schlüssel |

## Aufbau

- `programs/moonswap` – On-Chain-Programm (Rust, Anchor) und Tests
- `app` – Web-App (React); `app/src/lib/moonswap.ts` ist der TypeScript-Client
- `services/indexer.ts` – liest alle Trades aus der Blockchain und liefert Kerzen, Trades und
  24-h-Werte. Ohne ihn fehlen die Charts, der Handel geht trotzdem
- `services/keeper.ts` – führt Orders, Take-Profit, Stop-Loss und Liquidationen aus
- `scripts` – Start, Verwaltung, Demo-Markt, End-to-End-Test

**Ein Keeper muss laufen**, sonst wird keine Limit-Order ausgeführt und keine Position
liquidiert. Ein Solana-Programm kann nicht von selbst aktiv werden. Jeder darf einen betreiben und
bekommt pro Ausführung 0,0002 SOL, bei Liquidationen zusätzlich 1 % der Positionsgröße.

## Lokal starten

Voraussetzungen: Rust, Node ab 22.13, [Solana CLI 4.5](https://docs.anza.xyz/cli/install),
`cargo install cargo-build-sbf --locked` und `cargo install anchor-cli --version 1.2.2 --locked`.

```bash
npm install
npm run build:program
npm run localnet                  # Terminal 1: lokale Blockchain mit MoonSwap
POOL_SOL=10000 npm run setup      # Terminal 2: MSW, Vorrat, MSW/SOL-Pool
npm run indexer                   # Terminal 2
npm run keeper                    # Terminal 3
npm run demo                      # Terminal 4: zwei Demo-Token mit Zufallshandel
VITE_RPC_URL=http://127.0.0.1:8899 VITE_API_URL=http://127.0.0.1:8787 npm run dev
```

Auf dem lokalen Netz gibt es in der App Test-SOL auf Knopfdruck. Phantom unterschreibt die
Transaktionen, gesendet werden sie über die Verbindung der App. Phantom kann dabei warnen, weil
es das lokale Netz nicht kennt.

Tests:

```bash
npm run build:program && npm run test:program   # Programm im simulierten Solana
npm run test:client                             # Berechnungen im Client
npm run test:e2e                                # Client, Keeper und Indexer am lokalen Netz
```

## Auf Devnet / Mainnet bringen

```bash
npm run new-program-id      # einmalig: eigene Programmadresse. Den Schlüssel
                            # target/deploy/moonswap-keypair.json sicher aufbewahren!
solana program deploy target/deploy/moonswap.so \
  --program-id target/deploy/moonswap-keypair.json --url devnet
RPC_URL=https://api.devnet.solana.com npm run setup
VITE_RPC_URL=… VITE_API_URL=https://<dein-indexer> npm run build    # Ergebnis: app/dist
```

`setup` muss mit der Wallet laufen, die das Programm deployt hat, und verlangt auf Mainnet
`npm run setup -- --mainnet`; `keeper` und `admin` ebenso. Einstellbar per Umgebungsvariable:

- `setup`: `WALLET`, `TREASURY`, `MSW_SUPPLY` (1 Mrd.), `MSW_REFUNDS` (600 Mio. Vorrat), `POOL_MSW`
  (10 Mio.) und `POOL_SOL` (10) legen den Startkurs fest, `DAILY_REFUND_CAP` (1 Mio.),
  `MSW_METADATA_URI`
- `indexer`: `RPC_URL`, `PORT` (8787), `DB` · `keeper`: `RPC_URL`, `WALLET` mit etwas SOL

App, Indexer und Keeper fragen den RPC-Server alle paar Sekunden ab. Die öffentlichen Server
bremsen das aus, für den Betrieb braucht es einen eigenen RPC-Anbieter.

Märkte freischalten (`npm run admin` zeigt alle Befehle):

```bash
npm run admin -- market <mint> refund    # Erstattung in MSW
npm run admin -- market <mint> margin    # Erstattung und Margin-Handel
```

## Regeln im Detail

**Erstattung.** Gebühr in SOL ÷ MSW-Kurs, aus einem Vorrat, den nur das Programm bewegen kann. Als
Kurs gilt der höhere Wert aus aktuellem Kurs und 10-Minuten-Durchschnitt; den MSW-Kurs kurz zu
drücken bringt also nichts. Die Solana-Netzwerkgebühr wird nicht erstattet. Ist das Tageslimit
oder der Vorrat erschöpft, geht der Handel ohne Erstattung weiter. MSW hat eine feste Menge, der
Vorrat ist endlich.

**Limit- und Stop-Orders.** Der Einsatz liegt bis zur Ausführung im Programm; Stornieren geht
jederzeit. Orders werden ganz oder gar nicht ausgeführt, nie schlechter als zum Limit-Preis
(Gebühr eingerechnet). Stops reagieren auf den 60-Sekunden-Durchschnitt, nicht auf einzelne
Ausschläge. Fällt der Kurs unter den Limit-Preis eines Stops, bleibt die Order liegen.

**Margin.** Longs leihen SOL und kaufen den Token, Shorts leihen den Token und verkaufen ihn, beides
im echten Pool. Der Verlust ist auf die Sicherheit der Position begrenzt. Pro Markt und Richtung
sind höchstens 10 % der Pool-Reserve leihbar. Unter 8 % Eigenanteil wird liquidiert, sofern
aktueller Kurs *und* 60-Sekunden-Durchschnitt darunter liegen und höchstens 5 % auseinander sind.
Leihzins: 5 % p. a. plus bis zu 45 % je nach Auslastung.

## Risiken für Betreiber

- **Wash-Trading.** Hin- und Herhandeln bringt einem normalen Trader nichts: Die Erstattung
  gleicht höchstens die Gebühr aus. Wer aber den größten Teil eines Pools selbst besitzt, erhält
  die 0,25 % LP-Gebühr zurück *und* die Erstattung. Deshalb nur Pools mit breit verteilter
  Liquidität freischalten; das Tageslimit begrenzt den Schaden.
- **Verkaufsdruck.** Jede erstattete Gebühr bringt neue MSW in Umlauf. Die Treasury nimmt nur ein
  Sechstel der Gebühr ein und kann damit nicht alle erstatteten MSW zurückkaufen.
- **Verleiher tragen Ausfälle.** Fällt der Kurs schneller, als liquidiert werden kann, oder ziehen
  Einzahler Liquidität ab, reicht der Erlös womöglich nicht. Alle Märkte teilen sich denselben
  SOL-Leihtopf, ein schlechter Markt trifft also alle. Margin nur für tiefe, geprüfte Pools
  freischalten, denn bei dünnen Pools lässt sich auch der Durchschnitt manipulieren.
- **Admin.** Kann Gebühren (zusammen höchstens 5 %), Limits und Freischaltungen ändern, aber weder
  Pools noch Leihtöpfe noch den Vorrat leeren und das Abheben nicht sperren. Eine höhere
  Mindestsicherheit kann offene Positionen allerdings liquidierbar machen.
- **Upgrade-Berechtigung.** Wer sie besitzt, kann den Code austauschen und damit alles. Vor dem
  Start auf eine Multisig übertragen oder abgeben, ebenso Admin (`npm run admin -- propose …`, dann
  `accept`) und Treasury.
- **Token.** Token-2022-Mints mit Transfer-Gebühr, Transfer-Hook, Permanent Delegate o. Ä. werden
  abgelehnt. Jeder kann einen Token mit beliebigem Namen anlegen, die App zeigt deshalb immer den
  Anfang der Mint-Adresse.
