// Best-effort bounded pre-pull of Supabase 2.116.0 ECR images used by
// tests/e2e/consumer-backend.mjs (`supabase start --exclude ...`).
//
// Starts postgres first, bounds concurrency to 2, skips images already present,
// and always exits 0 so warming failures never fail CI or block supabase start.

import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

export const EXPECTED_SUPABASE_VERSION = "2.116.0";
export const MAX_CONCURRENCY = 2;
export const SUPABASE_CONSUMER_IMAGES = [
  "public.ecr.aws/supabase/postgres:17.6.1.165",
  "public.ecr.aws/supabase/kong:2.8.1",
  "public.ecr.aws/supabase/mailpit:v1.30.2",
  "public.ecr.aws/supabase/postgrest:v16.1",
  "public.ecr.aws/supabase/gotrue:v2.196.0",
  "public.ecr.aws/supabase/realtime:v2.129.3",
  "public.ecr.aws/supabase/storage-api:v1.70.3",
];

const DEFAULT_TIMEOUT_MS = 180_000;
const activeChildren = new Set();
let aborted = false;

function killActiveChildren(signal = "SIGTERM") {
  for (const child of activeChildren) {
    try {
      child.kill(signal);
    } catch {
      // Child already exited.
    }
  }
}

function runDocker(args, timeoutMs = 120_000) {
  return new Promise((resolve) => {
    if (aborted) return resolve({ ok: false, aborted: true });
    const child = spawn("docker", args, {
      stdio: ["ignore", "ignore", "pipe"],
    });
    activeChildren.add(child);
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 4096) stderr += chunk;
    });
    const timer = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Already exited.
      }
    }, timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      activeChildren.delete(child);
      resolve({ ok: false, error: error.message });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      activeChildren.delete(child);
      resolve({ ok: code === 0, code, stderr: stderr.trim() });
    });
  });
}

async function warmImage(image, deadline) {
  if (aborted || Date.now() >= deadline) return { image, status: "skipped-timeout" };
  const inspect = await runDocker(["image", "inspect", image], 10_000);
  if (inspect.ok) return { image, status: "cached" };
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 2_000) return { image, status: "skipped-timeout" };
  const pulled = await runDocker(["pull", "--quiet", image], remainingMs);
  return { image, status: pulled.ok ? "pulled" : "failed" };
}

async function main() {
  const onSignal = () => {
    aborted = true;
    killActiveChildren("SIGTERM");
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);

  try {
    const pkg = JSON.parse(await fs.readFile(path.join(repoRoot, "package.json"), "utf8"));
    const configuredVersion = pkg.devDependencies?.supabase;
    if (configuredVersion !== EXPECTED_SUPABASE_VERSION) {
      console.log(`[warm-supabase] skipped: package.json pins supabase=${String(configuredVersion)}, expected ${EXPECTED_SUPABASE_VERSION}.`);
      return;
    }

    const dockerCheck = await runDocker(["info", "--format", "{{.ServerVersion}}"], 10_000);
    if (!dockerCheck.ok) {
      console.log("[warm-supabase] skipped: Docker daemon unavailable.");
      return;
    }

    const parsedTimeout = Number(process.env.BW_WARM_IMAGES_TIMEOUT_MS);
    const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : DEFAULT_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;

    const queue = [...SUPABASE_CONSUMER_IMAGES];
    const results = [];
    const workerCount = Math.min(MAX_CONCURRENCY, queue.length);

    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (!aborted && queue.length > 0 && Date.now() < deadline) {
        const image = queue.shift();
        if (!image) break;
        const result = await warmImage(image, deadline);
        results.push(result);
        console.log(`[warm-supabase] ${result.status}: ${result.image}`);
      }
    }));

    const pulledCount = results.filter((entry) => entry.status === "pulled").length;
    const cachedCount = results.filter((entry) => entry.status === "cached").length;
    console.log(`[warm-supabase] done (${cachedCount} cached, ${pulledCount} pulled, ${results.length}/${SUPABASE_CONSUMER_IMAGES.length} processed).`);
  } catch (error) {
    console.log(`[warm-supabase] non-fatal error: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    process.off("SIGTERM", onSignal);
    process.off("SIGINT", onSignal);
  }
}

await main();
