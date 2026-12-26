import { useWallet } from "@solana/wallet-adapter-react";
import { useEffect, useRef, useState } from "react";
import type { SiteInfo } from "../lib/api.ts";
import { percent } from "../lib/format.ts";
import { SOL } from "../lib/moonswap.ts";
import { useWalletPicker } from "./Wallet.tsx";

/** The parts of Jupiter's plugin used here: https://developers.jup.ag/docs/tool-kits/plugin */
interface Plugin {
  init: (options: Record<string, unknown>) => void;
  close: () => void;
  syncProps: (props: { passthroughWalletContextState: unknown }) => void;
}
declare global {
  interface Window {
    Jupiter?: Plugin;
  }
}

const TARGET = "jupiter-widget";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
let loading: Promise<Plugin> | undefined;
/** The script comes from Jupiter, so that it always matches their servers. */
function load(src: string): Promise<Plugin> {
  loading ??= new Promise<Plugin>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.dataset.preload = "";
    script.onload = () =>
      window.Jupiter ? resolve(window.Jupiter) : reject(new Error("The script is empty."));
    script.onerror = () => {
      script.remove();
      reject(new Error("The script did not load."));
    };
    document.head.append(script);
  }).catch((error) => {
    loading = undefined;
    throw error;
  });
  return loading;
}

/** Market orders at the best price of all Solana exchanges, in Jupiter's own swap form. */
export function JupiterWidget(props: {
  widget: SiteInfo["widget"];
  /** Keeps one side of the trade on this token. */
  mint?: string;
  /** Whether fees come back in MSW. */
  isRefunded: boolean;
  onTrade?: () => void;
}) {
  const { widget, mint, isRefunded } = props;
  const wallet = useWallet();
  const pickWallet = useWalletPicker();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // The plugin keeps the callbacks of its start; let them find the latest ones.
  const latest = useRef({ pickWallet, onTrade: props.onTrade, wallet });
  latest.current = { pickWallet, onTrade: props.onTrade, wallet };
  const plugin = useRef<Plugin>(null);

  useEffect(() => {
    if (!widget) return;
    let current = true;
    setFailed(false);
    load(widget.script).then(
      (jupiter) => {
        if (!current) return;
        plugin.current = jupiter;
        jupiter.init({
          displayMode: "integrated",
          integratedTargetId: TARGET,
          enableWalletPassthrough: true,
          passthroughWalletContextState: latest.current.wallet,
          onRequestConnectWallet: () => latest.current.pickWallet(),
          onSuccess: () => latest.current.onTrade?.(),
          containerStyles: { width: "100%", height: "100%" },
          branding: { name: "MoonSwap", logoUri: new URL("/moon.svg", location.href).href },
          formProps: {
            initialInputMint: SOL.mint.toBase58(),
            initialOutputMint: mint ?? USDC,
            ...(mint && { fixedMint: mint }),
            ...(widget.referralAccount && {
              referralAccount: widget.referralAccount,
              referralFee: widget.feeBps,
            }),
          },
        });
      },
      () => current && setFailed(true),
    );
    return () => {
      current = false;
      plugin.current?.close();
      plugin.current = null;
    };
  }, [widget, mint, attempt]);
  useEffect(() => {
    plugin.current?.syncProps({ passthroughWalletContextState: wallet });
  }, [wallet]);

  if (!widget)
    return (
      <p className="notice">Jupiter only works on Solana's mainnet, not on this test network.</p>
    );
  return (
    <>
      <div id={TARGET} className="widget" hidden={failed} />
      {failed && (
        <p className="notice error" role="alert">
          Jupiter's swap form could not be loaded. An ad blocker may be stopping it.{" "}
          <button type="button" className="link" onClick={() => setAttempt(attempt + 1)}>
            Try again
          </button>
        </p>
      )}
      {widget.referralAccount && (
        <p className="hint">
          Trading fee {percent(widget.feeBps / 10_000)}, already included in the price shown.
          {isRefunded && (
            <>
              {" "}
              Collect its value in MSW under <a href="#/earn/refunds">Fee refunds</a>.
            </>
          )}
        </p>
      )}
    </>
  );
}
