import { formatAmount, priceToNumber } from "./math.ts";

/** Thin spaces as separators: "1,000" would be ambiguous next to decimal inputs. */
const join = (parts: Intl.NumberFormatPart[]) =>
  parts.map((p) => (p.type === "group" ? "\u202f" : p.value)).join("");

const rounded = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6 });
const short = new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 4 });

/** Rounded for reading. */
export const display = (amount: bigint, decimals: number) =>
  join(rounded.formatToParts(Number(formatAmount(amount, decimals))));
/** Six significant digits. */
export const significant = (amount: number) => join(rounded.formatToParts(amount));
/** Rounded, with "M" and the like for big numbers. */
export const compact = (amount: number) =>
  Math.abs(amount) < 100_000
    ? join(
        new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4 }).formatToParts(amount),
      )
    : short.format(amount);
export const usd = (amount: number) =>
  `$${short.format(amount >= 1 ? Math.round(amount) : amount)}`;
/** "$1 234.50" */
export const money = (amount: number, signed = false) =>
  join(
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      signDisplay: signed ? "exceptZero" : "auto",
    }).formatToParts(amount),
  );
/** Lamports as SOL with at most four decimals, for tables. */
export const sol = (lamports: bigint, signed = false) =>
  join(
    new Intl.NumberFormat("en-US", {
      maximumFractionDigits: 4,
      signDisplay: signed ? "exceptZero" : "auto",
    }).formatToParts(Number(lamports) / 1e9),
  );
/** Exact value, ready to be put into an input. */
export const editable = (amount: bigint, decimals: number, maxFraction?: number) =>
  formatAmount(amount, decimals, maxFraction);
export const percent = (share: number, digits = 2, signed = false) =>
  share.toLocaleString("en-US", {
    style: "percent",
    maximumFractionDigits: digits,
    signDisplay: signed ? "exceptZero" : "auto",
  });

/** Decimals that show five significant digits of `price`. */
export const priceDigits = (price: number) =>
  price > 0 ? Math.min(12, Math.max(2, 4 - Math.floor(Math.log10(price)))) : 2;
/** SOL per token. `like` keeps all prices of a list at the same number of decimals. */
export const formatPrice = (price: number, like = price) => {
  const digits = priceDigits(like);
  return join(
    new Intl.NumberFormat("en-US", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).formatToParts(price),
  );
};
export const formatQ64 = (price: bigint, decimals: number) =>
  price > 0n ? formatPrice(priceToNumber(price, decimals)) : "–";
/** Price as input text. */
export const editablePrice = (price: number) => price.toFixed(priceDigits(price));
export const clock = (seconds: number) => new Date(seconds * 1_000).toLocaleTimeString("en-GB");
/** "21 Dec 2026, 23:59" */
export const dateTime = (seconds: number) =>
  new Date(seconds * 1_000).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
