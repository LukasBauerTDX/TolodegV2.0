import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { WalletPicker } from "./components/Wallet.tsx";
import "@fontsource-variable/inter";
import "./styles.css";

/** The server passes requests on, so that its RPC address stays private. */
const endpoint = new URL("/rpc", location.href).href;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ConnectionProvider endpoint={endpoint} config={{ commitment: "confirmed" }}>
      {/* Phantom, Solflare and all other installed wallets register themselves. */}
      <WalletProvider wallets={[]} autoConnect>
        <WalletPicker>
          <App />
        </WalletPicker>
      </WalletProvider>
    </ConnectionProvider>
  </StrictMode>,
);
