import { isDevSite } from "@/dev-site";

const REPORTED_KEY = "forge.presence.reported.v1";

/**
 * Tell the admin directory that this account signed up or signed in.
 * The password and the safety form are not sent.
 */
export function reportAccountPresence(input: {
  username: string;
  displayName?: string;
  event: "signup" | "login";
}): void {
  const username = input.username.trim().toLowerCase();
  if (!username || typeof fetch === "undefined") return;
  const mark = `${username}:${input.event}`;
  try {
    if (sessionStorage.getItem(REPORTED_KEY) === mark) return;
    sessionStorage.setItem(REPORTED_KEY, mark);
  } catch {
    /* private mode still attempts the report */
  }
  let site: "product" | "development" = "product";
  try {
    if (isDevSite()) site = "development";
  } catch {
    site = "product";
  }
  void fetch("/api/forge-profile/v1/presence", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      username,
      displayName: (input.displayName || "").trim().slice(0, 48),
      event: input.event,
      site,
    }),
  }).catch(() => undefined);
}
