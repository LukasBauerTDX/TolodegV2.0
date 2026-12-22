import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { clusterApiUrl } from "@solana/web3.js";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { WalletPicker } from "./components/Wallet.tsx";
import "@fontsource-variable/inter";
import "./styles.css";

const endpoint = import.meta.env.VITE_RPC_URL ?? clusterApiUrl("devnet");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ConnectionProvider endpoint={endpoint} config={{ commitment: "confirmed" }}>
      {/* Phantom, Solflare and all other installed wallets register themselves. */}
      <WalletProvider wallets={[]} autoConnect>
        <WalletPicker>
          <App endpoint={endpoint} />
        </WalletPicker>
      </WalletProvider>
    </ConnectionProvider>
  </StrictMode>,
);
