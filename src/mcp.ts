// Public, read-only MCP server (Streamable HTTP, stateless) at POST /api/mcp.
// AI clients can search titles, list what is trending and read a title's
// details. Everything comes from the same cached TMDB service the site uses;
// nothing here reads sessions or user data. Described by the MCP server card
// that the frontend publishes at /.well-known/mcp/server-card.json.
import type { Request, Response } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { getDetails, getTrending, searchByMedia, type NormalizedTitle } from "../services/tmdb.js";

export const MCP_SERVER_INFO = { name: "watchwise", title: "WatchWise", version: "1.0.0" } as const;

const siteUrl = () =>
  (process.env.TRUSTED_ORIGINS?.split(",")[0]?.trim() || "https://watchwise.eioverse.com").replace(/\/$/, "");

const titleLine = (t: NormalizedTitle) =>
  `- ${t.title} (${t.mediaType}, ${t.releaseDate?.slice(0, 4) ?? "n/a"}, rating ${t.rating || "n/a"}) ` +
  `id=${t.id}: ${siteUrl()}/title/${t.mediaType}/${t.id}`;

const listResult = (results: NormalizedTitle[]) => ({
  content: [
    {
      type: "text" as const,
      text: results.length ? results.slice(0, 10).map(titleLine).join("\n") : "No titles found.",
    },
  ],
});

const readOnly = { readOnlyHint: true, openWorldHint: true } as const;

export function createMcpServer(): McpServer {
  const server = new McpServer(MCP_SERVER_INFO);

  server.registerTool(
    "search_titles",
    {
      title: "Search titles",
      description: "Search WatchWise for movies or TV shows by name. Returns up to 10 matches with ids and links.",
      inputSchema: {
        query: z.string().trim().min(1).max(200).describe("Title or keywords"),
        mediaType: z.enum(["movie", "tv"]).describe("Search movies or TV shows"),
        year: z.number().int().min(1870).max(2100).optional().describe("Release year filter"),
      },
      annotations: readOnly,
    },
    async ({ query, mediaType, year }) => listResult((await searchByMedia(query, mediaType, 1, year)).results),
  );

  server.registerTool(
    "get_trending",
    {
      title: "Trending titles",
      description: "List the movies and TV shows trending today or this week.",
      inputSchema: {
        timeWindow: z.enum(["day", "week"]).default("day"),
        mediaType: z.enum(["all", "movie", "tv"]).default("all"),
      },
      annotations: readOnly,
    },
    async ({ timeWindow, mediaType }) => listResult((await getTrending(timeWindow, mediaType)).results),
  );

  server.registerTool(
    "get_title_details",
    {
      title: "Title details",
      description: "Read a movie's or TV show's synopsis, genres, rating, runtime, director and main cast.",
      inputSchema: {
        id: z.number().int().positive().describe("TMDB id from search_titles or get_trending"),
        mediaType: z.enum(["movie", "tv"]),
      },
      annotations: readOnly,
    },
    async ({ id, mediaType }) => {
      const t = await getDetails(id, mediaType);
      const lines = [
        `${t.title}${t.releaseYear ? ` (${t.releaseYear})` : ""} — ${mediaType === "tv" ? "TV series" : "Movie"}`,
        t.tagline ? `Tagline: ${t.tagline}` : null,
        `Genres: ${t.genres.join(", ") || "n/a"}`,
        `Rating: ${t.rating || "n/a"}/10 from ${t.voteCount} votes`,
        t.runtime ? `Runtime: ${t.runtime} min` : null,
        t.numberOfSeasons ? `Seasons: ${t.numberOfSeasons}, episodes: ${t.numberOfEpisodes ?? "n/a"}` : null,
        t.director ? `Director: ${t.director}` : null,
        t.cast.length ? `Cast: ${t.cast.slice(0, 8).join(", ")}` : null,
        "",
        t.description,
        "",
        `More (trailer, where to watch): ${siteUrl()}/title/${mediaType}/${id}`,
      ].filter((line) => line !== null);
      return { content: [{ type: "text" as const, text: lines.join("\n") }] };
    },
  );

  return server;
}

/** POST /api/mcp: one stateless server and transport per request. */
export async function handleMcpPost(req: Request, res: Response) {
  const server = createMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch {
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
    }
  }
}

/** GET/DELETE /api/mcp: no sessions or server-sent streams in stateless mode. */
export function handleMcpNotAllowed(_req: Request, res: Response) {
  res
    .status(405)
    .set("Allow", "POST")
    .json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed. Use POST." }, id: null });
}
