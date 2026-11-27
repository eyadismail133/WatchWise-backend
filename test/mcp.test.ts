import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test, { after, before } from "node:test";

process.env.TMDB_API_KEY = "test-key";
process.env.GROQ_API_KEY = "test-key";
process.env.TRUSTED_ORIGINS = "https://watchwise.example";

const tmdbModule = await import("../services/tmdb.js");
const { app } = await import("../app.js");

// Deterministic TMDB responses (no network).
const responses: Record<string, unknown> = {
  "/genre/movie/list": { genres: [{ id: 18, name: "Drama" }] },
  "/genre/tv/list": { genres: [] },
  "/search/movie": {
    page: 1,
    total_pages: 1,
    total_results: 1,
    results: [{ id: 550, title: "Fight Club", release_date: "1999-10-15", vote_average: 8.4, vote_count: 30000, genre_ids: [18], overview: "An insomniac office worker..." }],
  },
};
(tmdbModule.default as unknown as { get: unknown }).get = async (path: string) => {
  if (!(path in responses)) throw new Error(`Unexpected TMDB path ${path}`);
  return { data: responses[path] };
};

let server: Server;
let base = "";
before(async () => {
  tmdbModule.clearTmdbCache();
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  base = `http://127.0.0.1:${address.port}/api/mcp`;
});
after(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function rpc(method: string, params: unknown, id = 1) {
  const response = await fetch(base, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  assert.equal(response.status, 200);
  return (await response.json()) as { result?: Record<string, unknown>; error?: unknown };
}

test("the MCP endpoint initializes and lists only the three read-only tools", async () => {
  const init = await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1.0.0" },
  });
  assert.equal((init.result?.serverInfo as { name: string }).name, "watchwise");

  const list = await rpc("tools/list", {}, 2);
  const tools = list.result?.tools as { name: string; annotations?: { readOnlyHint?: boolean } }[];
  assert.deepEqual(tools.map((t) => t.name), ["search_titles", "get_trending", "get_title_details"]);
  assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true));
});

test("search_titles returns matches with links to the site", async () => {
  const call = await rpc("tools/call", { name: "search_titles", arguments: { query: "fight club", mediaType: "movie" } }, 3);
  const text = (call.result?.content as { text: string }[])[0].text;
  assert.match(text, /Fight Club \(movie, 1999, rating 8\.4\) id=550/);
  assert.match(text, /https:\/\/watchwise\.example\/title\/movie\/550/);
});

test("GET is rejected because the server is stateless", async () => {
  const response = await fetch(base);
  assert.equal(response.status, 405);
});
