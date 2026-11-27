/*
 * Security headers for every route (next.config.ts). Pure, so it is unit-tested.
 * The CSP follows Clerk's guidance (its scripts, frames and images, and its
 * abuse and fraud protection on *.protect.clerk.com, which sign-up needs) plus
 * Convex (HTTP and websocket) and the Solana RPC the wallet and the escrow pages
 * read (HTTP for requests, websocket for confirmations). Next's inline bootstrap scripts need
 * 'unsafe-inline'; a nonce-based policy would make every page dynamic, which
 * Cache Components is built to avoid. Development adds 'unsafe-eval' and local
 * websockets for Next's hot reload.
 */

export type HeaderEnv = {
  production: boolean;
  /** NEXT_PUBLIC_CONVEX_URL, e.g. http://127.0.0.1:3210 or https://x.convex.cloud */
  convexUrl?: string;
  /** NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY; its encoded host is the Clerk Frontend API. */
  clerkPublishableKey?: string;
  /** Extra hosts (space separated) for a custom Clerk domain, if the key does not give it. */
  clerkExtraHosts?: string;
  /** NEXT_PUBLIC_SOLANA_RPC_URL, if set; devnet's public RPC is always allowed. */
  solanaRpcUrl?: string;
};

export const DEVNET_RPC = "https://api.devnet.solana.com";

/** An RPC's origin and its websocket twin (https -> wss), without path or query (API keys stay out). */
function rpcOrigins(url: string | undefined): string[] {
  const u = origin(url);
  if (!u || (u.protocol !== "https:" && u.protocol !== "http:")) return [];
  return [u.origin, `${u.protocol === "https:" ? "wss:" : "ws:"}//${u.host}`];
}

/** The Frontend API host encoded in a publishable key ("pk_test_<base64 of host$>"), or null. */
export function clerkFrontendHost(key: string | undefined): string | null {
  const encoded = key?.split("_")[2];
  if (!encoded) return null;
  try {
    const host = atob(encoded).replace(/\$$/, "");
    return /^[a-z0-9.-]+$/i.test(host) ? host : null;
  } catch {
    return null;
  }
}

function origin(url: string | undefined): URL | null {
  try {
    return url ? new URL(url) : null;
  } catch {
    return null;
  }
}

export function buildCsp(env: HeaderEnv): string {
  const clerkHost = clerkFrontendHost(env.clerkPublishableKey);
  const clerk = [
    "https://*.clerk.accounts.dev",
    ...(clerkHost ? [`https://${clerkHost}`] : []),
    ...(env.clerkExtraHosts ?? "")
      .split(/\s+/)
      .filter((h) => /^[a-z0-9.-]+$/i.test(h))
      .map((h) => `https://${h}`),
  ];
  const convex = origin(env.convexUrl);
  const convexSockets = convex
    ? [convex.origin, `${convex.protocol === "https:" ? "wss:" : "ws:"}//${convex.host}`]
    : [];
  const dev = !env.production;
  const solana = [...rpcOrigins(DEVNET_RPC), ...rpcOrigins(env.solanaRpcUrl)];

  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": [
      "'self'",
      "'unsafe-inline'",
      ...(dev ? ["'unsafe-eval'"] : []),
      ...clerk,
      "https://challenges.cloudflare.com",
      "https://*.protect.clerk.com",
    ],
    "connect-src": [
      "'self'",
      ...clerk,
      // A host with no port matches 443 only; Clerk's protection is also called on other ports.
      "https://*.protect.clerk.com:*",
      "https://*.convex.cloud",
      "wss://*.convex.cloud",
      ...convexSockets,
      ...solana,
      ...(dev ? ["ws://localhost:*", "ws://127.0.0.1:*"] : []),
    ],
    "img-src": ["'self'", "https://img.clerk.com", "data:"],
    "worker-src": ["'self'", "blob:"],
    "style-src": ["'self'", "'unsafe-inline'"],
    "font-src": ["'self'"],
    "frame-src": ["https://challenges.cloudflare.com", "https://*.protect.clerk.com", ...clerk],
    "object-src": ["'none'"],
    "frame-ancestors": ["'none'"],
    "form-action": ["'self'"],
    "base-uri": ["'self'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${[...new Set(values)].join(" ")}`)
    .join("; ");
}

export function securityHeaders(env: HeaderEnv): { key: string; value: string }[] {
  return [
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    { key: "X-Frame-Options", value: "DENY" },
    ...(env.production
      ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]
      : []),
    { key: "Content-Security-Policy", value: buildCsp(env) },
  ];
}
