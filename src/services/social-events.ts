import prisma from "../../lib/prisma.js";
import { NotificationType, type TmdbMediaType } from "../../generated/prisma/index.js";

/**
 * Side effects of social actions (in-app notifications). Every function is
 * best-effort, like recordActivity: a failure is logged and never breaks the
 * mutation that triggered it.
 */

const DEDUPE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** Upper bound on notifications fanned out by one "watched" action. */
export const MAX_FANOUT = 200;

async function bestEffort(label: string, work: () => Promise<void>) {
  try {
    await work();
  } catch (err) {
    console.error(`[social-events] ${label} failed:`, err);
  }
}

/** Tell someone they have a new follower, at most once per unread follow from that person. */
export function onFollowed(followerId: number, followingId: number) {
  return bestEffort("onFollowed", async () => {
    const existing = await prisma.notification.findFirst({
      where: { userId: followingId, actorId: followerId, type: NotificationType.new_follower, readAt: null },
      select: { id: true },
    });
    if (existing) return;
    await prisma.notification.create({
      data: { userId: followingId, actorId: followerId, type: NotificationType.new_follower },
    });
  });
}

/** A suggestion was (re)sent: replace any unread notification for it with a fresh one. */
export function onSuggestionSent(suggestion: { id: number; senderId: number; recipientId: number; tmdbId: number; mediaType: TmdbMediaType }) {
  return bestEffort("onSuggestionSent", async () => {
    await prisma.notification.deleteMany({
      where: { suggestionId: suggestion.id, type: NotificationType.suggestion_received, readAt: null },
    });
    await prisma.notification.create({
      data: {
        userId: suggestion.recipientId,
        actorId: suggestion.senderId,
        type: NotificationType.suggestion_received,
        tmdbId: suggestion.tmdbId,
        mediaType: suggestion.mediaType,
        suggestionId: suggestion.id,
      },
    });
  });
}

/**
 * Someone marked a title watched:
 * 1. suggestions they received for it become `watched`, and each sender hears about it;
 * 2. followers who have it on their want-to-watch list hear that this person watched it,
 *    but only when this person's watchlist and activity are public.
 */
export function onTitleWatched(userId: number, ref: { tmdbId: number; mediaType: TmdbMediaType }) {
  return bestEffort("onTitleWatched", async () => {
    const pending = await prisma.titleSuggestion.findMany({
      where: { recipientId: userId, tmdbId: ref.tmdbId, mediaType: ref.mediaType, status: { in: ["pending", "added"] } },
      select: { id: true, senderId: true },
    });
    if (pending.length > 0) {
      await prisma.titleSuggestion.updateMany({
        where: { id: { in: pending.map((s) => s.id) } },
        data: { status: "watched", respondedAt: new Date() },
      });
      await prisma.notification.createMany({
        data: pending.map((s) => ({
          userId: s.senderId,
          actorId: userId,
          type: NotificationType.suggestion_watched,
          tmdbId: ref.tmdbId,
          mediaType: ref.mediaType,
          suggestionId: s.id,
        })),
      });
    }

    const me = await prisma.user.findUnique({
      where: { id: userId },
      select: { isWatchlistPublic: true, isActivityPublic: true },
    });
    if (!me?.isWatchlistPublic || !me.isActivityPublic) return;

    const waiting = await prisma.watchlistItem.findMany({
      where: {
        tmdbId: ref.tmdbId,
        mediaType: ref.mediaType,
        status: "want_to_watch",
        userId: { not: userId },
        user: { following: { some: { followingId: userId } } },
      },
      select: { userId: true },
      take: MAX_FANOUT,
    });
    // Senders already got a suggestion_watched notification above.
    const alreadyTold = new Set(pending.map((s) => s.senderId));
    let recipients = waiting.map((w) => w.userId).filter((id) => !alreadyTold.has(id));
    if (recipients.length === 0) return;

    const recent = await prisma.notification.findMany({
      where: {
        userId: { in: recipients },
        actorId: userId,
        type: NotificationType.friend_watched_from_list,
        tmdbId: ref.tmdbId,
        mediaType: ref.mediaType,
        createdAt: { gte: new Date(Date.now() - DEDUPE_WINDOW_MS) },
      },
      select: { userId: true },
    });
    const skip = new Set(recent.map((r) => r.userId));
    recipients = recipients.filter((id) => !skip.has(id));
    if (recipients.length === 0) return;

    await prisma.notification.createMany({
      data: recipients.map((id) => ({
        userId: id,
        actorId: userId,
        type: NotificationType.friend_watched_from_list,
        tmdbId: ref.tmdbId,
        mediaType: ref.mediaType,
      })),
    });
  });
}
