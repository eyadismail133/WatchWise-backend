import { betterAuth, type BetterAuthOptions } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import prisma from "./prisma.js";
import "dotenv/config";

const trustedOrigins = process.env.TRUSTED_ORIGINS?.split(",")
  .map((o) => o.trim())
  .filter(Boolean) ?? ["http://localhost:5173"];

const isProduction = process.env.NODE_ENV === "production";

// FIX: Separate backend baseURL from frontend trustedOrigins completely.
const baseURL = process.env.BETTER_AUTH_URL?.trim().replace(/\/$/, "");

// Safety guard: Crash early during deployment if you forgot to set it on your server host
if (isProduction && !baseURL) {
  throw new Error(
    "❌ CRITICAL DEPLOYMENT ERROR: BETTER_AUTH_URL environment variable is missing on the backend server!",
  );
}

export const AUTH_IP_HEADERS = ["x-vercel-forwarded-for", "x-forwarded-for"];

/** A single client address in one of the trusted IP headers. */
export function hasClientIp(request: Request): boolean {
  return AUTH_IP_HEADERS.some((name) => {
    const value = request.headers.get(name)?.trim();
    return Boolean(value) && !value!.includes(",");
  });
}

// Strict per-IP rule. Without a resolvable IP Better Auth would put every
// visitor in one shared bucket, letting anyone lock everyone out, so such a
// request falls back to no limit (the previous behavior) instead.
const perIp = (rule: { window: number; max: number }) => (request: Request) =>
  hasClientIp(request) ? rule : false;

export const authRateLimit = {
  // On in production; tests and local runs can opt in with AUTH_RATE_LIMIT=on.
  enabled: isProduction || process.env.AUTH_RATE_LIMIT === "on",
  storage: "database",
  window: 60,
  max: 100,
  customRules: {
    "/sign-in/email": perIp({ window: 300, max: 5 }),
    "/sign-up/email": perIp({ window: 600, max: 3 }),
    "/change-password": perIp({ window: 600, max: 3 }),
    "/change-email": perIp({ window: 600, max: 3 }),
    // Checked on every page view; limiting it would only add a database write.
    "/get-session": false,
    // Every other auth route keeps the default limit, but only per client IP.
    // Must stay last: the first matching key wins.
    "/**": (request: Request, current: { window: number; max: number }) =>
      hasClientIp(request) ? current : false,
  },
} satisfies BetterAuthOptions["rateLimit"];

export const auth = betterAuth({
  database: prismaAdapter(prisma, {
    provider: "postgresql",
  }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
  },
  // Counters live in the database ("rateLimit" table) so every serverless
  // instance shares them; in-memory counters reset per instance on Vercel and
  // gave no real brute-force protection. Limits are per client IP.
  rateLimit: authRateLimit,
  trustedOrigins, // This stays as your Frontend URL(s)
  baseURL: baseURL,
  secret: process.env.BETTER_AUTH_SECRET!,
  advanced: {
    // Client IP for rate limiting. Vercel sets x-vercel-forwarded-for itself
    // (clients cannot override it); x-forwarded-for covers local runs. If no
    // IP resolves, Better Auth falls back to one shared bucket and logs a
    // warning — check production logs for it after deploying.
    ipAddress: {
      ipAddressHeaders: AUTH_IP_HEADERS,
    },
    database: {
      generateId: "serial",
    },
    cookies: {
      session_token: {
        name: "auth_session",
        attributes: {
          httpOnly: true,
          secure: isProduction,
          sameSite: isProduction ? "none" : "lax",
          path: "/",
        },
      },
    },
  },
});
