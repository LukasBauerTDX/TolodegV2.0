import { WalletAdapterNetwork } from "@solana/wallet-adapter-base";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import "@solana/wallet-adapter-react-ui/styles.css";
import { UnsafeBurnerWalletAdapter } from "@solana/wallet-adapter-unsafe-burner";
import { clusterApiUrl } from "@solana/web3.js";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";

const endpoint = import.meta.env.VITE_RPC_URL ?? clusterApiUrl(WalletAdapterNetwork.Devnet);
const isLocal = /\/\/(localhost|127\.0\.0\.1)[:/]/.test(endpoint);

// Installed wallets (Phantom, Solflare, ...) register themselves. The burner wallet
// keeps its key in the page and is therefore offered on the local network only.
const wallets = isLocal ? [new UnsafeBurnerWalletAdapter()] : [];

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ConnectionProvider endpoint={endpoint} config={{ commitment: "confirmed" }}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>
          <App isLocal={isLocal} />
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  </StrictMode>,
);
