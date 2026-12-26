import { useWallet } from "@solana/wallet-adapter-react";
import { Transaction } from "@solana/web3.js";
import { useCallback } from "react";
import { fetchPaidFees, requestRefund } from "../lib/api.ts";
import { display, percent } from "../lib/format.ts";
import { big, estimateRefund, feeBps, limitFeeBps, remainingToday } from "../lib/moonswap.ts";
import { useRemote, useSend, type Exchange } from "../lib/useMoonSwap.ts";
import { ActionButton, StatusMessage } from "./ui.tsx";

export function RefundView({ exchange }: { exchange: Exchange }) {
  const { config, msw, rewardVault, widget } = exchange;
  const fee = (bps: bigint | number) => percent(Number(bps) / 10_000);
  const left = remainingToday(config);
  const amount = (n: bigint) => `${display(n, msw.decimals)} MSW`;
  const stats = [
    ["Left for today", amount(left < rewardVault ? left : rewardVault)],
    ["Daily limit for everyone", amount(big(config.params.dailyRefundCap))],
    ["Refunded so far", amount(big(config.refundedTotal))],
    ["Reserve", amount(rewardVault)],
  ];
  return (
    <section className="card wide">
      <h1>Fees back in MSW</h1>
      <p>
        {widget?.referralAccount &&
          `Swaps and market orders through Jupiter cost ${fee(widget.feeBps)}. `}
        Limit and stop orders cost {fee(limitFeeBps(config))}, market orders for MSW{" "}
        {fee(feeBps(config))}. You get{" "}
        {config.params.refundBps === 10_000
          ? "the full value"
          : `${percent(config.params.refundBps / 10_000)} of the value`}{" "}
        back in MSW: orders and MSW trades pay it out right away, fees of Jupiter's swap form add
        up here until you collect them.
      </p>
      <Claim exchange={exchange} />
      <dl className="stats">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="small">
        Solana's network fee is not refunded. The refund uses the current MSW price or its average
        over {config.params.priceWindowSecs / 60} minutes, whichever is higher. When the daily limit
        (UTC) or the reserve is used up, trading continues; fees of the swap form can still be
        collected on another day. MSW has a fixed supply, so the reserve is finite.
      </p>
      <p className="small">
        MSW address: <code>{msw.mint.toBase58()}</code>
      </p>
    </section>
  );
}

function Claim({ exchange }: { exchange: Exchange }) {
  const { client, msw, version } = exchange;
  const { publicKey } = useWallet();
  const trader = publicKey?.toBase58();
  const load = useCallback(async () => {
    if (!publicKey) return 0n;
    const [paid, refunded] = await Promise.all([
      fetchPaidFees(publicKey.toBase58()),
      client.refundedFees(publicKey),
    ]);
    const open = BigInt(paid.total) - refunded;
    return open > 0n ? open : 0n;
    // `version` reloads the amount after a claim.
  }, [client, trader, version]);
  const { data, failed } = useRemote(load, 10_000);
  const { status, send, busy } = useSend(exchange.refresh);
  const open = data ?? 0n;
  const refund = estimateRefund(open, exchange);
  const claim = () =>
    send(async (user) => {
      const { transaction } = await requestRefund(user.toBase58());
      return Transaction.from(Buffer.from(transaction, "base64"));
    });
  return (
    <>
      <div className="claim">
        <div>
          <span className="muted">Ready to collect</span>
          <strong>{refund > 0n ? `≈ ${display(refund, msw.decimals)} MSW` : "0 MSW"}</strong>
          <small className="muted">
            {failed ? "Not available right now" : `for ${display(open, 9)} SOL of fees`}
          </small>
        </div>
        <ActionButton disabled={refund === 0n} busy={busy} onClick={() => void claim()}>
          Collect
        </ActionButton>
      </div>
      <StatusMessage status={status} />
    </>
  );
}
