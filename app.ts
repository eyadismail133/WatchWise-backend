import express, { Request, Response } from "express";
import cors from "cors";
import { toNodeHandler } from "better-auth/node";
import { auth } from "./lib/auth.js";
import * as trpcExpress from "@trpc/server/adapters/express";
import { appRouter } from "./src/router.js";
import { createContext } from "./src/context.js";
import { isPublicBatch, PUBLIC_CACHE_CONTROL } from "./src/cache-policy.js";

export const app = express();

const trustedOrigins = process.env.TRUSTED_ORIGINS?.split(",")
  .map((origin) => origin.trim())
  .filter(Boolean) ?? ["http://localhost:5173"];

app.use(
  cors({
    origin: trustedOrigins,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  }),
);
app.use(express.json());

app.all("/api/auth/{*any}", toNodeHandler(auth));
// tRPC replaces cors' `Vary: Origin` with its own value. Keep Origin in it so a
// cached response never serves one origin's Access-Control-Allow-Origin to another.
app.use("/api/trpc", (_request, response, next) => {
  const setHeader = response.setHeader.bind(response);
  response.setHeader = (name, value) => {
    if (name.toLowerCase() === "vary" && !/\borigin\b/i.test(String(value))) {
      return setHeader(name, `Origin, ${String(value)}`);
    }
    return setHeader(name, value);
  };
  next();
});
app.use(
  "/api/trpc",
  trpcExpress.createExpressMiddleware({
    router: appRouter,
    createContext,
    // Let the Vercel edge cache successful batches of public TMDB queries.
    responseMeta({ paths, type, errors }) {
      if (type === "query" && errors.length === 0 && paths && isPublicBatch(paths)) {
        return { headers: { "cache-control": PUBLIC_CACHE_CONTROL } };
      }
      return {};
    },
  }),
);

// Public read-only MCP server for AI clients (see src/mcp.ts). Loaded on first
// use so the MCP SDK stays out of every other route's cold start.
const loadMcp = () => import("./src/mcp.js");
app.post("/api/mcp", async (request, response) => (await loadMcp()).handleMcpPost(request, response));
app.get("/api/mcp", async (request, response) => (await loadMcp()).handleMcpNotAllowed(request, response));
app.delete("/api/mcp", async (request, response) => (await loadMcp()).handleMcpNotAllowed(request, response));

app.get("/", (_request: Request, response: Response) => {
  response.send("Server is Live!");
});

export default app;
