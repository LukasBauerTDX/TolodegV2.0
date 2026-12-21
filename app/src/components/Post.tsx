import { useState, type MouseEvent } from "react";
import { dateTime, formatPrice, percent, sol } from "../lib/format.ts";
import { describeError } from "../lib/moonswap.ts";
import { go } from "../lib/route.ts";
import {
  avatarUrl,
  displayName,
  shortAddress,
  type Author,
  type Post,
  type TradeResult,
} from "../lib/social.ts";
import type { Exchange } from "../lib/useMoonSwap.ts";
import { useSocial } from "../lib/useSocial.tsx";

export const profileLink = (a: Author) => `#/u/${a.handle ?? a.address}`;

/** The user's picture, or a moon whose colour and phase come from the address. */
export function Avatar({ author, size = 40 }: { author: Author; size?: number }) {
  const url = avatarUrl(author);
  if (url) return <img className="avatar" src={url} alt="" width={size} height={size} />;
  const at = (i: number) => author.address.charCodeAt(i * 7 + 3);
  const hue = (at(0) * 37 + at(1) * 11) % 360;
  const shift = 4 + (at(2) % 14);
  const id = `moon-${author.address}`;
  return (
    <svg className="avatar" viewBox="0 0 40 40" width={size} height={size} aria-hidden>
      <mask id={id}>
        <rect width="40" height="40" fill="#fff" />
        <circle cx={20 + shift} cy={20 - shift / 2} r="13" fill="#000" />
      </mask>
      <rect width="40" height="40" fill={`hsl(${hue} 35% 22%)`} />
      <circle cx="20" cy="20" r="13" fill={`hsl(${hue} 25% 34%)`} />
      <circle cx="20" cy="20" r="13" fill={`hsl(${hue} 70% 74%)`} mask={`url(#${id})`} />
    </svg>
  );
}

/** <b>1</b> post, <b>2</b> posts */
export const Count = ({ n, one, many }: { n: number; one: string; many: string }) => (
  <>
    <b>{n}</b> {n === 1 ? one : many}
  </>
);

export const AuthorName = ({ author }: { author: Author }) => (
  <a className="author" href={profileLink(author)}>
    <strong>{displayName(author)}</strong>
    {/* Names can be chosen freely, so handle or address always stand next to them. */}
    {(author.handle || author.name) && (
      <span>{author.handle ? `@${author.handle}` : shortAddress(author.address)}</span>
    )}
  </a>
);

const KIND = { spot: "Spot", long: "Long", short: "Short" };

export function ResultCard({ result: r, exchange }: { result: TradeResult; exchange: Exchange }) {
  const pool = exchange.pools.find((p) => p.address.toBase58() === r.pool);
  const token = pool && exchange.tokenOf(pool);
  const scale = token ? 10 ** (token.decimals - 9) : 1;
  const share = r.proceeds / r.cost - 1;
  const tone = share >= 0 ? "up" : "down";
  return (
    <div className={`result ${tone}`}>
      <div>
        {token ? (
          <a href={`#/trade/${token.mint.toBase58()}`}>
            <strong>{token.symbol}/SOL</strong>
          </a>
        ) : (
          <strong>Unknown market</strong>
        )}
        <span className={`tag ${r.kind === "short" ? "down" : "up"}`}>
          {KIND[r.kind]}
          {r.kind !== "spot" && ` ${r.leverage.toFixed(1)}×`}
        </span>
        {r.liquidated && <span className="tag down">Liquidated</span>}
      </div>
      <p className="roi">
        <i className={`arrow ${tone}`} aria-hidden />
        {percent(share, 1, true)}
        <small>{sol(BigInt(r.proceeds - r.cost), true)} SOL</small>
      </p>
      {token && (
        <p>
          {formatPrice(r.entryPrice * scale)} → {formatPrice(r.exitPrice * scale)} SOL
        </p>
      )}
      <p className="verified" title="Calculated by the server from on-chain trades">
        Verified on-chain · {dateTime(r.time)}
      </p>
    </div>
  );
}

const ago = (time: number) => {
  const seconds = Math.max(0, Date.now() / 1_000 - time);
  if (seconds < 60) return "now";
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h`;
  return new Date(time * 1_000).toLocaleDateString("en-GB", { dateStyle: "medium" });
};

/** Text with links to mentioned users. Other links stay plain text to make phishing harder. */
const Text = ({ children }: { children: string }) => (
  <p className="post-text">
    {children.split(/(@\w{3,20})/g).map((part, i) =>
      i % 2 ? (
        <a key={i} href={`#/u/${part.slice(1).toLowerCase()}`}>
          {part}
        </a>
      ) : (
        part
      ),
    )}
  </p>
);

export function PostView(props: {
  post: Post;
  exchange: Exchange;
  onGone?: () => void;
  /** Shown large, as the subject of the page. */
  isMain?: boolean;
}) {
  const { post, exchange, onGone, isMain } = props;
  const { me, request, signIn } = useSocial();
  const [liked, setLiked] = useState<boolean | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  if (gone) return null;
  const isLiked = liked ?? post.isLiked;
  const likes = post.likes + Number(isLiked) - Number(post.isLiked);

  const act = async (action: () => Promise<unknown>, done?: string) => {
    setNote(null);
    // After signing in the click has to be repeated with the new session.
    if (!me) return void signIn();
    try {
      await action();
      if (done) setNote(done);
    } catch (error) {
      setNote(describeError(error));
    }
  };
  const like = () =>
    act(async () => {
      setLiked(!isLiked);
      await request(isLiked ? "DELETE" : "PUT", `/posts/${post.id}/like`).catch((error) => {
        setLiked(isLiked);
        throw error;
      });
    });
  const remove = () =>
    act(async () => {
      if (!confirm("Delete this post?")) return;
      await request("DELETE", `/posts/${post.id}`);
      setGone(true);
      onGone?.();
    });
  const open = (e: MouseEvent) => {
    if (isMain || (e.target as Element).closest("a, button, details")) return;
    if (!getSelection()?.toString()) go(`post/${post.id}`);
  };
  const isOwn = me?.address === post.author.address;

  return (
    <article className={isMain ? "post main" : "post"} onClick={open}>
      <a href={profileLink(post.author)} tabIndex={-1} aria-hidden>
        <Avatar author={post.author} />
      </a>
      <div>
        <div className="post-head">
          <AuthorName author={post.author} />
          <a className="muted" href={`#/post/${post.id}`} title={dateTime(post.time)}>
            {isMain ? dateTime(post.time) : ago(post.time)}
          </a>
        </div>
        {post.replyTo && !isMain && (
          <p className="muted small">
            Replying to <a href={`#/post/${post.replyTo.id}`}>{displayName(post.replyTo.author)}</a>
          </p>
        )}
        {post.text && <Text>{post.text}</Text>}
        {post.result && <ResultCard result={post.result} exchange={exchange} />}
        <div className="post-actions">
          <a href={`#/post/${post.id}`} aria-label={`Reply, ${post.replies} replies`}>
            <svg viewBox="0 0 20 20" aria-hidden>
              <path d="M3 4.5h14v9H9l-4 3v-3H3z" />
            </svg>
            {post.replies || ""}
          </a>
          <button
            type="button"
            aria-pressed={isLiked}
            aria-label={`Like, ${likes} likes`}
            onClick={() => void like()}
          >
            <svg viewBox="0 0 20 20" aria-hidden>
              <path d="M10 16.5C2 11.5 3 5 6.7 5 8.5 5 10 6.8 10 6.8S11.5 5 13.3 5C17 5 18 11.5 10 16.5z" />
            </svg>
            {likes || ""}
          </button>
          {(isOwn || me?.isModerator) && (
            <button type="button" onClick={() => void remove()}>
              Delete
            </button>
          )}
          {!isOwn && (
            <button
              type="button"
              onClick={() =>
                void act(
                  () => request("POST", `/posts/${post.id}/report`),
                  "Thanks, moderators will look at it.",
                )
              }
            >
              Report
            </button>
          )}
          {note && (
            <span className="muted" role="status">
              {note}
            </span>
          )}
        </div>
      </div>
    </article>
  );
}
