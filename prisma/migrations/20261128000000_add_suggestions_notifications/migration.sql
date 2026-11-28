-- Additive: "send to a friend" suggestions and in-app notifications. No existing table changes.
-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('new_follower', 'suggestion_received', 'suggestion_watched', 'friend_watched_from_list');

-- CreateEnum
CREATE TYPE "SuggestionStatus" AS ENUM ('pending', 'added', 'watched', 'dismissed');

-- CreateTable
CREATE TABLE "title_suggestions" (
    "id" SERIAL NOT NULL,
    "senderId" INTEGER NOT NULL,
    "recipientId" INTEGER NOT NULL,
    "tmdbId" INTEGER NOT NULL,
    "mediaType" "TmdbMediaType" NOT NULL,
    "note" VARCHAR(280),
    "status" "SuggestionStatus" NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "respondedAt" TIMESTAMP(3),

    CONSTRAINT "title_suggestions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "actorId" INTEGER NOT NULL,
    "type" "NotificationType" NOT NULL,
    "tmdbId" INTEGER,
    "mediaType" "TmdbMediaType",
    "suggestionId" INTEGER,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "title_suggestions_recipientId_status_createdAt_idx" ON "title_suggestions"("recipientId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "title_suggestions_recipientId_tmdbId_mediaType_idx" ON "title_suggestions"("recipientId", "tmdbId", "mediaType");

-- CreateIndex
CREATE UNIQUE INDEX "title_suggestions_senderId_recipientId_tmdbId_mediaType_key" ON "title_suggestions"("senderId", "recipientId", "tmdbId", "mediaType");

-- CreateIndex
CREATE INDEX "notifications_userId_createdAt_idx" ON "notifications"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "notifications_userId_readAt_idx" ON "notifications"("userId", "readAt");

-- CreateIndex
CREATE INDEX "notifications_actorId_idx" ON "notifications"("actorId");

-- AddForeignKey
ALTER TABLE "title_suggestions" ADD CONSTRAINT "title_suggestions_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "title_suggestions" ADD CONSTRAINT "title_suggestions_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_suggestionId_fkey" FOREIGN KEY ("suggestionId") REFERENCES "title_suggestions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

