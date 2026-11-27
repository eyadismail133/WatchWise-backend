import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isPublicBatch, isPublicCacheablePath, pathsFromTrpcUrl } from "../src/cache-policy.js";

test("the cacheable list matches exactly the public procedures of the movie router", () => {
  const source = readFileSync(new URL("../src/routers/movie.router.ts", import.meta.url), "utf8");
  const procedures = [...source.matchAll(/^ {2}(\w+): (publicProcedure|protectedProcedure)/gm)];
  assert.ok(procedures.length > 0, "movie router procedures not found");

  for (const [, name, kind] of procedures) {
    assert.equal(
      isPublicCacheablePath(`movie.${name}`),
      kind === "publicProcedure",
      `movie.${name} is a ${kind} but its cache policy disagrees`,
    );
  }
});

test("a batch is public only when every path is public", () => {
  assert.equal(isPublicBatch(["movie.trending", "movie.list"]), true);
  assert.equal(isPublicBatch(["movie.trending", "watchlist.statusMap"]), false);
  assert.equal(isPublicBatch(["movie.surprise"]), false);
  assert.equal(isPublicBatch([]), false);
});

test("tRPC request paths are split from the batched URL", () => {
  assert.deepEqual(pathsFromTrpcUrl("/movie.trending,movie.list?batch=1"), ["movie.trending", "movie.list"]);
  assert.deepEqual(pathsFromTrpcUrl("/user.getMyProfile"), ["user.getMyProfile"]);
  assert.deepEqual(pathsFromTrpcUrl("/"), []);
});
