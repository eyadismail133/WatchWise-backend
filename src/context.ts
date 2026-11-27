import type { CreateExpressContextOptions } from "@trpc/server/adapters/express";
import { fromNodeHeaders } from "better-auth/node";
import { auth } from "../lib/auth.js";
import { isPublicBatch, pathsFromTrpcUrl } from "./cache-policy.js";

export async function createContext({ req }: CreateExpressContextOptions) {
  // Public TMDB batches never read the session; skip the database round trip.
  const session = isPublicBatch(pathsFromTrpcUrl(req.path))
    ? null
    : await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });

  const userId = session?.user?.id ? Number(session.user.id) : null;

  return {
    session,
    user: session?.user ?? null,
    userId: Number.isFinite(userId) ? userId : null,
  };
}

export type Context = Awaited<ReturnType<typeof createContext>>;
