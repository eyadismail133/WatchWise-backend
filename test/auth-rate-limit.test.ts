import assert from "node:assert/strict";
import test from "node:test";

process.env.GROQ_API_KEY = "test-key";
const { authRateLimit, hasClientIp } = await import("../lib/auth.js");

type Rule = { window: number; max: number };
type RuleValue = Rule | false | ((request: Request, current: Rule) => Rule | false);
const rules = authRateLimit.customRules as Record<string, RuleValue>;

const request = (headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/auth/sign-in/email", { method: "POST", headers });

const resolve = (path: string, req: Request, current: Rule = { window: 60, max: 100 }) => {
  const rule = rules[path];
  return typeof rule === "function" ? rule(req, current) : rule;
};

test("counters are stored in the database, not per-instance memory", () => {
  assert.equal(authRateLimit.storage, "database");
});

test("sign-in allows 5 attempts per 5 minutes per client IP", () => {
  assert.deepEqual(resolve("/sign-in/email", request({ "x-vercel-forwarded-for": "203.0.113.7" })), {
    window: 300,
    max: 5,
  });
  assert.deepEqual(resolve("/sign-up/email", request({ "x-forwarded-for": "203.0.113.7" })), {
    window: 600,
    max: 3,
  });
});

test("requests without a single trusted IP are not put in a shared bucket", () => {
  assert.equal(resolve("/sign-in/email", request()), false);
  assert.equal(resolve("/sign-in/email", request({ "x-forwarded-for": "198.51.100.1, 203.0.113.7" })), false);
  assert.equal(resolve("/**", request()), false);
});

test("other auth routes keep the default limit per IP; the session check is never limited", () => {
  const current = { window: 60, max: 100 };
  assert.deepEqual(resolve("/**", request({ "x-forwarded-for": "203.0.113.7" }), current), current);
  assert.equal(rules["/get-session"], false);
  // The catch-all must come last because the first matching key wins.
  const keys = Object.keys(rules);
  assert.equal(keys[keys.length - 1], "/**");
});

test("hasClientIp accepts exactly one address in a trusted header", () => {
  assert.equal(hasClientIp(request({ "x-vercel-forwarded-for": "2001:db8::1" })), true);
  assert.equal(hasClientIp(request({ "x-real-ip": "203.0.113.7" })), false);
  assert.equal(hasClientIp(request({ "x-forwarded-for": " " })), false);
});
