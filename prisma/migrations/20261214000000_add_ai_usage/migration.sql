-- Additive: Ask box usage counters (src/services/ai-usage.ts).
-- CreateTable
CREATE TABLE "ai_usage" (
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "windowStart" BIGINT NOT NULL,

    CONSTRAINT "ai_usage_pkey" PRIMARY KEY ("key")
);
