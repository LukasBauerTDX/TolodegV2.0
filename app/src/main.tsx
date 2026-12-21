import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { clusterApiUrl } from "@solana/web3.js";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { WalletPicker } from "./components/Wallet.tsx";
import { SocialProvider } from "./lib/useSocial.tsx";
import "./styles.css";

const endpoint = import.meta.env.VITE_RPC_URL ?? clusterApiUrl("devnet");
const isLocal = /\/\/(localhost|127\.0\.0\.1)[:/]/.test(endpoint);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ConnectionProvider endpoint={endpoint} config={{ commitment: "confirmed" }}>
      {/* Phantom, Solflare and all other installed wallets register themselves. */}
      <WalletProvider wallets={[]} autoConnect>
        <WalletPicker>
          <SocialProvider>
            <App isLocal={isLocal} />
          </SocialProvider>
        </WalletPicker>
      </WalletProvider>
    </ConnectionProvider>
  </StrictMode>,
);
