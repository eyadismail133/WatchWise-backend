import prisma from "../../lib/prisma.js";
import type { ReactionType } from "../../generated/prisma/index.js";

export const REACTION_TYPES = ["fire", "love", "laugh", "wow", "sad"] as const;

export interface ReactionSummary {
  counts: Partial<Record<ReactionType, number>>;
  mine: ReactionType | null;
}

/** Reaction counts and the viewer's own reaction for a page of activity items. */
export async function reactionSummaries(activityIds: number[], viewerId: number | null) {
  const result = new Map<number, ReactionSummary>();
  for (const id of activityIds) result.set(id, { counts: {}, mine: null });
  if (activityIds.length === 0) return result;

  const rows = await prisma.activityReaction.findMany({
    where: { activityId: { in: activityIds } },
    select: { activityId: true, userId: true, type: true },
  });
  for (const r of rows) {
    const s = result.get(r.activityId)!;
    s.counts[r.type] = (s.counts[r.type] ?? 0) + 1;
    if (viewerId != null && r.userId === viewerId) s.mine = r.type;
  }
  return result;
}

export async function withReactions<T extends { id: number }>(items: T[], viewerId: number | null) {
  const summaries = await reactionSummaries(
    items.map((i) => i.id),
    viewerId,
  );
  return items.map((item) => ({ ...item, reactions: summaries.get(item.id)! }));
}
