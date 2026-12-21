import { useSyncExternalStore } from "react";

const subscribe = (onChange: () => void) => {
  addEventListener("hashchange", onChange);
  return () => removeEventListener("hashchange", onChange);
};
const decode = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};
/** Path after "#/", split at slashes: "#/post/12" -> ["post", "12"]. */
export function useRoute(): string[] {
  const hash = useSyncExternalStore(subscribe, () => location.hash);
  return hash.replace(/^#\/?/, "").split("/").map(decode);
}
export const go = (path: string) => {
  location.hash = `#/${path}`;
};
