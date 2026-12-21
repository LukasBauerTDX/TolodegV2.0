import { useWallet } from "@solana/wallet-adapter-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { dateTime, percent, sol } from "../lib/format.ts";
import { describeError } from "../lib/moonswap.ts";
import { go } from "../lib/route.ts";
import {
  HANDLE,
  MAX_BIO,
  MAX_NAME,
  call,
  displayName,
  shortAddress,
  type Feed,
  type Me,
  type Notification,
  type Post,
  type Profile,
  type Thread,
  type TopTrader,
} from "../lib/social.ts";
import { useRemote, type Exchange } from "../lib/useMoonSwap.ts";
import { useSocial } from "../lib/useSocial.tsx";
import { Composer, SignIn } from "./Composer.tsx";
import { AuthorName, Avatar, Count, PostView, profileLink } from "./Post.tsx";
import { Choice } from "./ui.tsx";

/** `route` is one of [social], [notifications], [post, id], [u, address or handle]. */
export function SocialView({ exchange, route }: { exchange: Exchange; route: string[] }) {
  const [page, id = ""] = route;
  return (
    <div className="social">
      <div className="panel column">
        {page === "post" ? (
          <ThreadPage key={id} id={Number(id)} exchange={exchange} />
        ) : page === "u" ? (
          <ProfilePage key={id} id={id} exchange={exchange} />
        ) : page === "notifications" ? (
          <Notifications exchange={exchange} />
        ) : (
          <Home exchange={exchange} />
        )}
      </div>
      <aside>
        <Account />
        <TopTraders />
      </aside>
    </div>
  );
}

function Account() {
  const { publicKey } = useWallet();
  const { me, signOut } = useSocial();
  if (!me)
    return (
      <section className="panel">
        <h2>Your profile</h2>
        <SignIn>
          {publicKey
            ? "Your profile belongs to your wallet. Sign in to set it up."
            : "Your wallet is your account. There is no password."}
        </SignIn>
      </section>
    );
  return (
    <section className="panel">
      <div className="person">
        <a href={profileLink(me)} tabIndex={-1} aria-hidden>
          <Avatar author={me} />
        </a>
        <AuthorName author={me} />
      </div>
      <p className="muted">
        <Count n={me.followers} one="follower" many="followers" /> · <b>{me.following}</b> following
      </p>
      <p className="links">
        <a href="#/social">Feed</a>
        <a href="#/notifications">
          Notifications{me.unread > 0 && <span className="count">{me.unread}</span>}
        </a>
        <button type="button" className="link" onClick={() => void signOut()}>
          Sign out
        </button>
      </p>
    </section>
  );
}

function TopTraders() {
  const load = useCallback(() => call<TopTrader[]>(null, "GET", "/top"), []);
  const { data } = useRemote(load, 30_000);
  return (
    <section className="panel">
      <h2>Top traders this week</h2>
      {!data?.length && <p className="muted">No closed positions with a profit yet.</p>}
      <ol className="top">
        {data?.map((t) => (
          <li key={t.address} className="person">
            <a href={profileLink(t.author)} tabIndex={-1} aria-hidden>
              <Avatar author={t.author} size={32} />
            </a>
            <AuthorName author={t.author} />
            <span>
              {sol(BigInt(t.profit), true)} SOL
              <small>{percent(t.profit / t.cost, 1, true)}</small>
            </span>
          </li>
        ))}
      </ol>
      <p className="muted small">Realized profit of margin positions, from on-chain data.</p>
    </section>
  );
}

// --- feeds --------------------------------------------------------------------

function Home({ exchange }: { exchange: Exchange }) {
  const { me } = useSocial();
  const [feed, setFeed] = useState<Feed>("latest");
  const [posted, setPosted] = useState(0);
  const options: Partial<Record<Feed, string>> = {
    latest: "Latest",
    trades: "Shared trades",
    ...(me && { following: "Following" }),
    ...(me?.isModerator && { reported: "Reported" }),
  };
  const current = options[feed] ? feed : "latest";
  return (
    <>
      <Choice
        label="Feed"
        className="tabs"
        options={options as Record<Feed, string>}
        value={current}
        onChange={setFeed}
      />
      <Composer exchange={exchange} onPosted={() => setPosted((n) => n + 1)} />
      <Posts key={`${current} ${posted} ${me?.address}`} feed={current} exchange={exchange} />
    </>
  );
}

function Posts({ feed, exchange }: { feed: Feed; exchange: Exchange }) {
  const { request } = useSocial();
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(
    async (before?: number) => {
      const path = `/posts?feed=${feed}${before ? `&before=${before}` : ""}`;
      try {
        const page = await request<Post[]>("GET", path);
        setPosts((old) => (before ? [...(old ?? []), ...page] : page));
        setHasMore(page.length === 20);
        setProblem(null);
      } catch (error) {
        setProblem(describeError(error));
      }
    },
    [feed, request],
  );
  useEffect(() => void load(), [load]);
  if (problem) return <p className="empty">{problem}</p>;
  if (!posts) return <p className="empty">Loading…</p>;
  if (posts.length === 0)
    return (
      <p className="empty">
        {feed === "trades"
          ? "No trades shared yet. Close a trade and share it from Results on the Trade page."
          : feed === "following"
            ? "Follow other traders to see their posts here."
            : "No posts yet."}
      </p>
    );
  return (
    <>
      {posts.map((p) => (
        <PostView key={p.id} post={p} exchange={exchange} />
      ))}
      {hasMore && (
        <button type="button" className="ghost more" onClick={() => void load(posts.at(-1)!.id)}>
          Show more
        </button>
      )}
    </>
  );
}

function ThreadPage({ id, exchange }: { id: number; exchange: Exchange }) {
  const { request } = useSocial();
  const [thread, setThread] = useState<Thread | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(
    () =>
      request<Thread>("GET", `/posts/${id}`).then(setThread, (e) => setProblem(describeError(e))),
    [id, request],
  );
  useEffect(() => void load(), [load]);
  return (
    <>
      <Back />
      {problem && !thread && <p className="empty">{problem}</p>}
      {thread && (
        <>
          {thread.parents.map((p) => (
            <PostView key={p.id} post={p} exchange={exchange} />
          ))}
          <PostView
            post={thread.post}
            exchange={exchange}
            isMain
            onGone={() => history.back()}
          />
          <Composer exchange={exchange} replyTo={id} onPosted={() => void load()} />
          {thread.replies.map((p) => (
            <PostView key={p.id} post={p} exchange={exchange} />
          ))}
        </>
      )}
    </>
  );
}

const Back = () => (
  <a className="back" href="#/social">
    ← Feed
  </a>
);

function Notifications({ exchange }: { exchange: Exchange }) {
  const { me, request, refresh } = useSocial();
  const [list, setList] = useState<Notification[] | null>(null);
  const address = me?.address;
  useEffect(() => {
    if (!address) return;
    // Loading them marks them as read, so update the counter afterwards.
    void request<Notification[]>("GET", "/notifications").then(
      (n) => (setList(n), refresh()),
      () => setList([]),
    );
  }, [address, request, refresh]);
  const what = { like: "liked your post", follow: "follows you" };
  return (
    <>
      <Back />
      <h1>Notifications</h1>
      {!me ? (
        <p className="empty">Sign in to see your notifications.</p>
      ) : !list ? (
        <p className="empty">Loading…</p>
      ) : list.length === 0 ? (
        <p className="empty">Replies, mentions, likes and new followers show up here.</p>
      ) : (
        list.map((n, i) =>
          n.kind === "like" || n.kind === "follow" ? (
            <div key={i} className={`post ${n.isNew ? "new" : ""}`}>
              <Avatar author={n.author} />
              <div>
                <p className="post-head event">
                  <AuthorName author={n.author} /> {what[n.kind]}
                </p>
                {n.post && (
                  <a className="muted quote" href={`#/post/${n.post.id}`}>
                    {n.post.text || "Shared trade"}
                  </a>
                )}
              </div>
            </div>
          ) : (
            <div key={i} className={n.isNew ? "new" : undefined}>
              <PostView post={n.post!} exchange={exchange} />
            </div>
          ),
        )
      )}
    </>
  );
}

// --- profiles -----------------------------------------------------------------

function ProfilePage({ id, exchange }: { id: string; exchange: Exchange }) {
  const { publicKey } = useWallet();
  const { me, request, refresh, signIn } = useSocial();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const load = useCallback(
    () =>
      request<Profile>("GET", `/users/${encodeURIComponent(id)}`).then(setProfile, (e) =>
        setProblem(describeError(e)),
      ),
    [id, request],
  );
  useEffect(() => void load(), [load]);
  if (!profile)
    return (
      <>
        <Back />
        <p className="empty">{problem ?? "Loading…"}</p>
      </>
    );
  const isOwn = publicKey?.toBase58() === profile.address;
  const follow = async () => {
    if (!me) return void signIn();
    try {
      await request(profile.isFollowed ? "DELETE" : "PUT", `/users/${profile.address}/follow`);
      setProblem(null);
      await Promise.all([load(), refresh()]);
    } catch (error) {
      setProblem(describeError(error));
    }
  };
  return (
    <>
      <Back />
      <section className="profile">
        <Avatar author={profile} size={84} />
        <div className="profile-action">
          {isOwn ? (
            me ? (
              <button type="button" className="ghost" onClick={() => setEditing(!editing)}>
                {editing ? "Cancel" : "Edit profile"}
              </button>
            ) : null
          ) : profile.joined ? (
            <button
              type="button"
              className={profile.isFollowed ? "ghost" : "connect"}
              onClick={() => void follow()}
            >
              {profile.isFollowed ? "Unfollow" : "Follow"}
            </button>
          ) : null}
        </div>
        {editing && me ? (
          <EditProfile
            me={me}
            onSaved={async () => {
              await refresh();
              await load();
              setEditing(false);
            }}
          />
        ) : (
          <>
            <h1>{displayName(profile)}</h1>
            <p className="muted">
              {profile.handle && <>@{profile.handle} · </>}
              <span title={profile.address}>{shortAddress(profile.address)}</span>
            </p>
            {profile.bio && <p className="post-text">{profile.bio}</p>}
            <p className="muted">
              <Count n={profile.followers} one="follower" many="followers" /> · <b>{profile.following}</b> following ·{" "}
              <Count n={profile.posts} one="post" many="posts" />
            </p>
            <p className="muted small">
              {profile.joined
                ? `Joined ${dateTime(profile.joined).split(",")[0]}`
                : "This wallet has not signed in to MoonSwap yet."}
            </p>
            {isOwn && !me && <SignIn>Sign in to set up your profile.</SignIn>}
          </>
        )}
        {problem && (
          <p className="error" role="alert">
            {problem}
          </p>
        )}
      </section>
      {/* Loads again after name or picture have changed. */}
      <Posts
        key={`${profile.name} ${profile.handle} ${profile.avatar}`}
        feed={`user:${profile.address}`}
        exchange={exchange}
      />
    </>
  );
}

const AVATAR_SIZE = 200;
/** Cuts out the middle square and returns it as small JPEG in base64. */
async function toAvatar(file: File): Promise<string> {
  const image = await createImageBitmap(file);
  const side = Math.min(image.width, image.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = AVATAR_SIZE;
  const [x, y] = [(image.width - side) / 2, (image.height - side) / 2];
  canvas.getContext("2d")!.drawImage(image, x, y, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
  return canvas.toDataURL("image/jpeg", 0.85).split(",")[1]!;
}

function EditProfile({ me, onSaved }: { me: Me; onSaved: () => Promise<void> }) {
  const { request, deleteProfile } = useSocial();
  const [name, setName] = useState(me.name ?? "");
  const [handle, setHandle] = useState(me.handle ?? "");
  const [bio, setBio] = useState(me.bio);
  /** undefined keeps the current picture, null removes it. */
  const [avatar, setAvatar] = useState<string | null>();
  const [problem, setProblem] = useState<ReactNode>(null);
  const [busy, setBusy] = useState(false);
  const isHandleOk = handle === "" || HANDLE.test(handle);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    try {
      setAvatar(await toAvatar(file));
      setProblem(null);
    } catch {
      setProblem("This file is not a picture your browser can read.");
    }
  };
  const save = async () => {
    setBusy(true);
    try {
      await request("PUT", "/me", { name, handle, bio, avatar });
      await onSaved();
    } catch (error) {
      setProblem(describeError(error));
      setBusy(false);
    }
  };
  const erase = async () => {
    if (!confirm("Delete your profile with all posts? This cannot be undone.")) return;
    await deleteProfile().then(
      () => go("social"),
      (error) => setProblem(describeError(error)),
    );
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="text">
        Picture
        <input type="file" accept="image/*" onChange={(e) => void pick(e.target.files?.[0])} />
      </label>
      {avatar && (
        <img
          className="avatar"
          src={`data:image/jpeg;base64,${avatar}`}
          alt="New picture"
          width={84}
          height={84}
        />
      )}
      {me.avatar !== null && avatar === undefined && (
        <button type="button" className="link" onClick={() => setAvatar(null)}>
          Remove picture
        </button>
      )}
      <label className="text">
        Name
        <input value={name} maxLength={MAX_NAME} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="text">
        Username
        <input
          value={handle}
          maxLength={20}
          autoCapitalize="none"
          spellCheck={false}
          onChange={(e) => setHandle(e.target.value.toLowerCase().replace(/^@/, ""))}
        />
        {!isHandleOk && <span className="error">3 to 20 letters, digits or underscores</span>}
      </label>
      <label className="text">
        Bio
        <textarea
          rows={3}
          value={bio}
          maxLength={MAX_BIO}
          onChange={(e) => setBio(e.target.value)}
        />
      </label>
      <button type="submit" className="connect" disabled={busy || !isHandleOk}>
        {busy ? "Saving…" : "Save"}
      </button>
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      <p className="muted small">Your profile, posts and trades are visible to everyone.</p>
      <button type="button" className="link" onClick={() => void erase()}>
        Delete profile
      </button>
    </form>
  );
}
