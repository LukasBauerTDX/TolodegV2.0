import { useWallet } from "@solana/wallet-adapter-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useWalletPicker } from "../components/Wallet.tsx";
import { describeError } from "./moonswap.ts";
import { ApiError, call, type Me } from "./social.ts";

type Method = Parameters<typeof call>[1];

interface Social {
  /** Profile of the connected wallet; null until its owner has signed in. */
  me: Me | null;
  request: <T>(method: Method, path: string, body?: object) => Promise<T>;
  /** Proves ownership of the wallet with a signed message. Resolves to success. */
  signIn: () => Promise<boolean>;
  signOut: () => Promise<void>;
  /** Erases profile and posts, then signs out. */
  deleteProfile: () => Promise<void>;
  refresh: () => Promise<void>;
  busy: boolean;
  problem: string | null;
}

const SocialContext = createContext<Social | null>(null);
export const useSocial = () => useContext(SocialContext)!;

const storageKey = (address: string) => `moonswap-session-${address}`;
const REFRESH_MS = 30_000;

export function SocialProvider({ children }: { children: ReactNode }) {
  const { publicKey, signMessage } = useWallet();
  const pickWallet = useWalletPicker();
  const address = publicKey?.toBase58();
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Every wallet has its own session.
  useEffect(() => {
    setMe(null);
    setProblem(null);
    setToken(address ? localStorage.getItem(storageKey(address)) : null);
  }, [address]);

  const forget = useCallback(() => {
    if (address) localStorage.removeItem(storageKey(address));
    setToken(null);
    setMe(null);
  }, [address]);

  const request = useCallback(
    async <T,>(method: Method, path: string, body?: object) => {
      try {
        return await call<T>(token, method, path, body);
      } catch (error) {
        if (token && error instanceof ApiError && error.status === 401) forget();
        throw error;
      }
    },
    [token, forget],
  );

  const refresh = useCallback(async () => {
    if (token) await request<Me>("GET", "/me").then(setMe, () => {});
  }, [token, request]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => document.hidden || void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const signIn = useCallback(async () => {
    if (!address) {
      pickWallet();
      return false;
    }
    setBusy(true);
    setProblem(null);
    try {
      if (!signMessage) throw new Error("This wallet cannot sign messages.");
      const { nonce, message } = await call<{ nonce: string; message: string }>(
        null,
        "POST",
        "/challenge",
        { address },
      );
      const bytes = await signMessage(new TextEncoder().encode(message));
      const signature = btoa(String.fromCharCode(...bytes));
      const session = await call<{ token: string }>(null, "POST", "/session", { nonce, signature });
      localStorage.setItem(storageKey(address), session.token);
      setMe(await call<Me>(session.token, "GET", "/me"));
      setToken(session.token);
      return true;
    } catch (error) {
      setProblem(describeError(error));
      return false;
    } finally {
      setBusy(false);
    }
  }, [address, signMessage, pickWallet]);

  const signOut = useCallback(async () => {
    await request("DELETE", "/session").catch(() => {});
    forget();
  }, [request, forget]);

  const deleteProfile = useCallback(async () => {
    await request("DELETE", "/me");
    forget();
  }, [request, forget]);

  const value = useMemo(
    () => ({ me, request, signIn, signOut, deleteProfile, refresh, busy, problem }),
    [me, request, signIn, signOut, deleteProfile, refresh, busy, problem],
  );
  return <SocialContext value={value}>{children}</SocialContext>;
}
