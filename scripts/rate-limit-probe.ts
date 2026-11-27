// Child process for scripts/check-rate-limit.ts. Starts the real app against
// the disposable database in DATABASE_URL and prints the HTTP statuses of a
// fixed request sequence as JSON. Never run against a shared database.
import { createServer } from "node:http";

const phase = process.argv[2];
const { app } = await import("../app.js");

const server = createServer(app);
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address !== "object") throw new Error("no server address");
const base = `http://127.0.0.1:${address.port}/api/auth`;
const origin = process.env.TRUSTED_ORIGINS!.split(",")[0];

async function signIn(ip?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", origin };
  if (ip) headers["x-forwarded-for"] = ip;
  const response = await fetch(`${base}/sign-in/email`, {
    method: "POST",
    headers,
    body: JSON.stringify({ email: "nobody@example.test", password: "wrong-password-123" }),
  });
  await response.text();
  return { status: response.status, retryAfter: response.headers.get("retry-after") };
}

async function getSession(ip: string) {
  const response = await fetch(`${base}/get-session`, { headers: { origin, "x-forwarded-for": ip } });
  await response.text();
  return response.status;
}

const result: Record<string, unknown> = {};
try {
  if (phase === "first") {
    const attempts = [];
    for (let i = 0; i < 6; i++) attempts.push(await signIn("203.0.113.10"));
    result.ipA = attempts;
    result.ipB = await signIn("203.0.113.20");
    const sessions = [];
    for (let i = 0; i < 15; i++) sessions.push(await getSession("203.0.113.10"));
    result.sessions = sessions;
    const noIp = [];
    for (let i = 0; i < 7; i++) noIp.push((await signIn()).status);
    result.noIp = noIp;
  } else if (phase === "second") {
    result.ipAAfterRestart = await signIn("203.0.113.10");
    result.ipBAfterRestart = await signIn("203.0.113.20");
  } else {
    throw new Error(`unknown phase ${phase}`);
  }
  console.log(`RESULT ${JSON.stringify(result)}`);
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const { default: prisma } = await import("../lib/prisma.js");
  await prisma.$disconnect();
}
