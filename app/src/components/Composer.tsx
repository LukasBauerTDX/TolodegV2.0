import { useWallet } from "@solana/wallet-adapter-react";
import { useState } from "react";
import { describeError } from "../lib/moonswap.ts";
import { go } from "../lib/route.ts";
import { MAX_POST, type Post, type TradeResult } from "../lib/social.ts";
import type { Exchange } from "../lib/useMoonSwap.ts";
import { useSocial } from "../lib/useSocial.tsx";
import { Avatar, ResultCard } from "./Post.tsx";

/** Trade picked on another page, waiting for the composer to open. */
let picked: TradeResult | null = null;
export function shareTrade(result: TradeResult) {
  picked = result;
  go("social");
}

/** Leads from no wallet over an unproven wallet to a signed-in profile. */
export function SignIn({ children }: { children: string }) {
  const { publicKey } = useWallet();
  const { signIn, busy, problem } = useSocial();
  return (
    <div className="sign-in">
      <p>{children}</p>
      <button
        type="button"
        className="connect"
        disabled={busy}
        onClick={() => void signIn()}
      >
        {busy ? "Waiting for wallet…" : publicKey ? "Sign in with wallet" : "Connect wallet"}
      </button>
      {publicKey && !problem && (
        <p className="muted small">You sign a message. It costs nothing and moves no funds.</p>
      )}
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

export function Composer(props: {
  exchange: Exchange;
  replyTo?: number;
  onPosted: (post: Post) => void;
}) {
  const { exchange, replyTo, onPosted } = props;
  const { me, request } = useSocial();
  const [result, setResult] = useState(() => (replyTo ? null : picked));
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const left = MAX_POST - [...text].length;

  const drop = () => {
    picked = null;
    setResult(null);
  };
  const submit = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const post = await request<Post>("POST", "/posts", { text, replyTo, result: result?.key });
      setText("");
      drop();
      onPosted(post);
    } catch (error) {
      setProblem(describeError(error));
    } finally {
      setBusy(false);
    }
  };

  const preview = result && (
    <div className="attached">
      <ResultCard result={result} exchange={exchange} />
      <button type="button" className="link" onClick={drop}>
        Remove trade
      </button>
    </div>
  );
  if (!me)
    return (
      <div className="composer">
        <SignIn>
          {replyTo
            ? "Sign in to reply."
            : result
              ? "Sign in to share this trade."
              : "Sign in to post, follow traders and share your trades."}
        </SignIn>
        {preview}
      </div>
    );
  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Avatar author={me} />
      <div>
        <textarea
          aria-label={replyTo ? "Your reply" : "New post"}
          placeholder={
            replyTo ? "Post your reply" : result ? "Say something about this trade" : "What are you trading?"
          }
          rows={replyTo ? 2 : 3}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {preview}
        <div className="composer-foot">
          <span className={left < 0 ? "error" : "muted"}>{left < 100 ? left : ""}</span>
          <button
            type="submit"
            className="connect"
            disabled={busy || left < 0 || (!text.trim() && !result)}
          >
            {busy ? "Posting…" : replyTo ? "Reply" : "Post"}
          </button>
        </div>
        {problem && (
          <p className="error" role="alert">
            {problem}
          </p>
        )}
      </div>
    </form>
  );
}
