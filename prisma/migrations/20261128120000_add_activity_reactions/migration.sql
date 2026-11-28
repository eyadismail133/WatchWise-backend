-- Additive: emoji reactions on activity items, plus a notification type for them. No existing data changes.
-- CreateEnum
CREATE TYPE "ReactionType" AS ENUM ('fire', 'love', 'laugh', 'wow', 'sad');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'activity_reaction';

-- CreateTable
CREATE TABLE "activity_reactions" (
    "id" SERIAL NOT NULL,
    "activityId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "type" "ReactionType" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "activity_reactions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "activity_reactions_userId_idx" ON "activity_reactions"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "activity_reactions_activityId_userId_key" ON "activity_reactions"("activityId", "userId");

-- AddForeignKey
ALTER TABLE "activity_reactions" ADD CONSTRAINT "activity_reactions_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "activities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_reactions" ADD CONSTRAINT "activity_reactions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

