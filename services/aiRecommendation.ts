import { z } from "zod";
import type { NormalizedTitle } from "./tmdb.js";

// Loaded on first use so the OpenAI SDK stays out of other routes' cold start.
const loadOpenAI = async () => (await import("../lib/openai.js")).openai;

const MODEL = "qwen/qwen3.8-27b";

interface RecommendationInput {
  userPrompt?: string;
  topGenres?: string[];
  topMoods?: string[];
  watchHistory?: string[];
}

export async function getAiRecommendation(
  input: RecommendationInput,
): Promise<AiPick | null> {
  const systemPrompt = `You are a professional movie and TV show recommendation expert.

Rules:
- Recommend EXACTLY ONE real movie or TV show that exists and can be found on TMDB.
- The title must be the exact, full, official title (e.g. "Get Out", "A Quiet Place", "Titanic").
- Prefer critically acclaimed films or strong hidden gems that genuinely fit the user's request.
- Never invent fictional titles.
- Return JSON only — no extra text.

Response format:
{
  "title": "Exact Official Title",
  "mediaType": "movie" or "tv",
  "explanation": "2-3 sentences explaining why this fits the user's request."
}`;

  const userContext = `User request: ${input.userPrompt ?? "Suggest something based on my taste."}

Favorite genres: ${input.topGenres?.join(", ") || "Unknown"}
Favorite moods: ${input.topMoods?.join(", ") || "Unknown"}
Recently watched: ${input.watchHistory?.join(", ") || "None"}`;

  const completion = await (await loadOpenAI()).chat.completions.create({
    model: MODEL,
    temperature: 0.8,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userContext },
    ],
  });

  const content = completion.choices[0]?.message?.content;
  if (!content) throw new Error("AI recommendation failed");

  return parsePick(content);
}

// The model's reply is untrusted input: check its shape before using it.
const AiPick = z.object({
  title: z.string().trim().min(1).max(200),
  mediaType: z.enum(["movie", "tv"]),
  explanation: z.string().trim().min(1).max(600),
});
export type AiPick = z.infer<typeof AiPick>;

/** Returns the pick, or null when the reply is not valid JSON in the expected shape. */
export function parsePick(content: string): AiPick | null {
  const result = AiPick.safeParse(parseJson(content));
  return result.success ? result.data : null;
}

function parseJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    return null;
  }
}

/** Lower-case, accent-free, punctuation-free title, without a trailing "(2001)". */
export function normalizeTitle(title: string) {
  return title
    .replace(/\s*\(\d{4}\)\s*$/, "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The search result that is the title the model named, or null. */
export function findMatch(
  pick: AiPick,
  results: NormalizedTitle[],
): NormalizedTitle | null {
  const wanted = normalizeTitle(pick.title);
  if (!wanted) return null;
  return (
    results.find(
      (r) =>
        r.mediaType === pick.mediaType && normalizeTitle(r.title) === wanted,
    ) ?? null
  );
}

interface TasteActivityItem {
  title: string;
  genres: string[];
  mediaType: string;
  userRating?: number | null;
  status?: string;
  isFavorite: boolean;
  year?: number | null;
}

export interface AiTasteResult {
  narrative: number;
  visual: number;
  emotional: number;
  pacing: number;
  era: number;
  breadth: number;
  topGenres: string[];
  topMoods: string[];
  personality: string;
  summary: string;
}

export async function getAiTasteProfile(
  activity: TasteActivityItem[],
): Promise<AiTasteResult> {
  const systemPrompt = `You are a cinematic taste analyst. Given a user's watch history, ratings, and favorites, deeply analyze their viewing personality.

Return ONLY valid JSON with these exact fields (all numbers 0-100):
{
  "narrative": <number>,
  "visual": <number>,
  "emotional": <number>,
  "pacing": <number>,
  "era": <number>,
  "breadth": <number>,
  "topGenres": ["Genre1", "Genre2", "Genre3", "Genre4", "Genre5"],
  "topMoods": ["mood1", "mood2", "mood3", "mood4", "mood5", "mood6"],
  "personality": "Unique 2-3 word cinematic archetype label",
  "summary": "3-4 sentence personalized analysis of their taste and viewing identity."
}

Scoring guide:
- narrative: preference for complex, layered storytelling vs. simple plots
- visual: appreciation for cinematography, visual style, effects
- emotional: tendency toward emotional, character-driven content
- pacing: preference for fast-paced (high) vs. slow, contemplative (low)
- era: modern films/shows (high=recent) vs. classics (low=older)
- breadth: genre diversity (high=varied, low=focused on one genre)`;

  const activityText = activity
    .slice(0, 40)
    .map(
      (a) =>
        `"${a.title}" (${a.mediaType}, ${a.year ?? "?"}) — genres: ${a.genres.join(", ")}${a.userRating ? `, rating: ${a.userRating}/5` : ""}${a.isFavorite ? ", FAVORITED" : ""}${a.status === "watched" ? ", watched" : ""}`,
    )
    .join("\n");

  const completion = await (await loadOpenAI()).chat.completions.create({
    model: MODEL,
    temperature: 0.7,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: `Here is my watch/favorite activity:\n\n${activityText || "No activity yet."}`,
      },
    ],
  });

  const content = completion.choices[0]?.message?.content;
  if (!content) throw new Error("AI taste profile generation failed");

  // A reply that is not a JSON object fails outright, so it is never cached.
  const raw = parseJson(content);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("AI taste profile generation failed");
  }
  return TasteResult.parse(raw);
}

// Each field falls back on its own, so one bad value never discards the rest.
const Score = z
  .number()
  .finite()
  .transform((n) => Math.max(0, Math.min(100, Math.round(n))))
  .catch(50);

const Words = (max: number) =>
  z
    .array(z.string().trim().min(1).max(40))
    .catch([])
    .transform((list) => list.slice(0, max));

const TasteResult = z.object({
  narrative: Score,
  visual: Score,
  emotional: Score,
  pacing: Score,
  era: Score,
  breadth: Score,
  topGenres: Words(5),
  topMoods: Words(6),
  personality: z.string().trim().min(1).max(40).catch("Cinema Wanderer"),
  summary: z
    .string()
    .trim()
    .min(1)
    .max(800)
    .catch("Start watching and rating titles to build your taste profile."),
});
