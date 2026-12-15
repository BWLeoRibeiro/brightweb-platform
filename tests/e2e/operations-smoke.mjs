// Runtime smoke for private BrightWeb Operations (apps/operations).
//
// Serves the built Next.js production bundle on an ephemeral loopback port with
// synthetic public Supabase config only (never real Supabase, GitHub, or
// distribution credentials), and verifies public /login rendering,
// unauthenticated /overview -> /login redirect, and security headers.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const operationsDir = path.join(repoRoot, "apps", "operations");
const nextCli = path.join(operationsDir, "node_modules", "next", "dist", "bin", "next");
const READY_TIMEOUT_MS = 30_000;

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : null;
      server.close(() => (port ? resolve(port) : reject(new Error("Could not allocate loopback port."))));
    });
  });
}

async function waitForReady(baseUrl, timeoutMs = READY_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/login`, {
        redirect: "manual",
        signal: AbortSignal.timeout(2_000),
      });
      await response.arrayBuffer();
      if (response.status < 500) return;
      lastError = new Error(`GET /login returned ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Operations server did not become ready within ${timeoutMs / 1_000}s: ${lastError}`);
}

function assertSecurityHeaders(response, label) {
  assert.equal(response.headers.get("x-frame-options"), "DENY", `${label}: X-Frame-Options must be DENY`);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff", `${label}: X-Content-Type-Options must be nosniff`);
  assert.equal(response.headers.get("referrer-policy"), "no-referrer", `${label}: Referrer-Policy must be no-referrer`);
  assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow", `${label}: X-Robots-Tag must be noindex, nofollow`);
  assert.equal(response.headers.get("x-powered-by"), null, `${label}: X-Powered-By must be omitted`);
}

function isDeterministicLoginRedirect(response, bodyText, baseUrl) {
  if (response.status === 307 || response.status === 308 || response.status === 302 || response.status === 303) {
    const location = response.headers.get("location");
    if (!location) return false;
    return new URL(location, baseUrl).pathname === "/login";
  }
  const nextRedirectHeader = response.headers.get("x-nextjs-redirect") ?? response.headers.get("x-action-redirect");
  if (nextRedirectHeader && new URL(nextRedirectHeader.split(";")[0], baseUrl).pathname === "/login") {
    return true;
  }
  if (response.status === 200) {
    const hasMetaRefreshToLogin = /<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^"']*url=\/login(?:["'?#]|$)/i.test(bodyText);
    const hasNextRedirectToken = /NEXT_REDIRECT;(?:replace|push);\/login(?:[;"]|$)/.test(bodyText);
    return hasMetaRefreshToLogin || hasNextRedirectToken;
  }
  return false;
}

async function stopProcess(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Process already exited.
      }
      resolve();
    }, 5_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function main() {
  try {
    await fs.access(path.join(operationsDir, ".next", "BUILD_ID"));
  } catch {
    throw new Error("Operations build output (.next/BUILD_ID) is missing. Run `pnpm --filter brightweb-operations build` first.");
  }

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let serverOutput = "";

  // Isolated runtime environment: synthetic public Supabase env only.
  // Explicitly excludes GitHub, distribution, and real Supabase credentials.
  const sanitizedEnv = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    TMPDIR: process.env.TMPDIR ?? "",
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    NEXT_PUBLIC_APP_URL: baseUrl,
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY: "sb_publishable_operations_smoke_synthetic",
  };

  const server = spawn(process.execPath, [nextCli, "start", "--hostname", "127.0.0.1", "-p", String(port)], {
    cwd: operationsDir,
    stdio: ["ignore", "pipe", "pipe"],
    env: sanitizedEnv,
  });
  server.stdout.setEncoding("utf8");
  server.stderr.setEncoding("utf8");
  server.stdout.on("data", (chunk) => { serverOutput += chunk; });
  server.stderr.on("data", (chunk) => { serverOutput += chunk; });

  try {
    await waitForReady(baseUrl);

    const loginResponse = await fetch(`${baseUrl}/login`, {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    const loginHtml = await loginResponse.text();
    assert.equal(loginResponse.status, 200, `GET /login must return 200 (got ${loginResponse.status})`);
    assertSecurityHeaders(loginResponse, "GET /login");
    assert.match(loginHtml, /<html\b/i, "GET /login must return an HTML document");
    assert.match(loginHtml, /auth-layout|<form\b/i, "GET /login must render the auth login page shell");
    assert.match(loginHtml, /Operações · BrightWeb/i, "GET /login must render the Operations title");
    assert.doesNotMatch(loginHtml, /Application error/i, "GET /login must not render an application error");

    const overviewResponse = await fetch(`${baseUrl}/overview`, {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    const overviewBody = await overviewResponse.text();
    assertSecurityHeaders(overviewResponse, "GET /overview");
    assert.equal(
      isDeterministicLoginRedirect(overviewResponse, overviewBody, baseUrl),
      true,
      `Unauthenticated GET /overview must redirect deterministically to /login (got status ${overviewResponse.status}, location=${overviewResponse.headers.get("location") ?? "none"})`,
    );

    console.log("[operations-smoke] PASS: /login 200 + form markup, unauthenticated /overview -> /login redirect, and security headers verified.");
  } catch (error) {
    if (serverOutput) {
      const tail = serverOutput.split("\n").slice(-40).join("\n");
      console.error(`[operations-smoke] server output (tail):\n${tail}`);
    }
    throw error;
  } finally {
    await stopProcess(server);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
