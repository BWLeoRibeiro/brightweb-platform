// Disposable local Postgres 17 + PostgREST stack in Docker. Uses only locally
// cached Supabase images, binds to 127.0.0.1, never accepts a database URL,
// and removes every container/network it creates.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";

const run = promisify(execFile);
export const POSTGRES_IMAGE = process.env.BW_PERF_POSTGRES_IMAGE ?? "public.ecr.aws/supabase/postgres:17.6.1.139";
export const POSTGREST_IMAGE = process.env.BW_PERF_POSTGREST_IMAGE ?? "public.ecr.aws/supabase/postgrest:v14.13";

async function docker(...args) {
  const { stdout, stderr } = await run("docker", args, { maxBuffer: 64 * 1024 * 1024 });
  return args[0] === "logs" ? `${stdout}${stderr}`.trim() : stdout.trim();
}

export async function psql(container, sql, { tuples = false } = {}) {
  return await new Promise((resolve, reject) => {
    const args = ["exec", "-i", container, "psql", "-U", "supabase_admin", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q"];
    if (tuples) args.push("-At");
    const child = spawn("docker", args);
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    child.on("close", (code) => code === 0 ? resolve(out.trim()) : reject(new Error(err.trim() || `psql exited ${code}`)));
    child.stdin.end(sql);
  });
}

async function waitFor(fn, label, timeoutMs = 90_000) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeoutMs) {
    try { return await fn(); } catch (error) { lastError = error; }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${label} not ready: ${lastError?.message ?? "timeout"}`);
}

export async function startStack({ dbPool = 10, maxRows = 1000 } = {}) {
  await docker("image", "inspect", POSTGRES_IMAGE).catch(() => { throw new Error(`Missing local image ${POSTGRES_IMAGE}; pull it first (benchmark never pulls).`); });
  await docker("image", "inspect", POSTGREST_IMAGE).catch(() => { throw new Error(`Missing local image ${POSTGREST_IMAGE}; pull it first (benchmark never pulls).`); });
  const id = randomBytes(4).toString("hex");
  const password = randomBytes(18).toString("hex");
  const jwtSecret = randomBytes(32).toString("hex");
  const network = `bw-perf-${id}`;
  const pg = `bw-perf-pg-${id}`;
  const rest = `bw-perf-rest-${id}`;
  const created = { network: null, containers: [] };
  const stop = async () => {
    for (const name of created.containers.reverse()) await docker("rm", "-f", "-v", name).catch(() => {});
    if (created.network) await docker("network", "rm", created.network).catch(() => {});
  };
  try {
    await docker("network", "create", network);
    created.network = network;
    await docker("run", "-d", "--name", pg, "--network", network, "--label", "bw-perf=1",
      "-e", `POSTGRES_PASSWORD=${password}`, "-e", `JWT_SECRET=${jwtSecret}`, POSTGRES_IMAGE,
      "postgres", "-c", "config_file=/etc/postgresql/postgresql.conf", "-c", "shared_buffers=256MB", "-c", "fsync=off");
    created.containers.push(pg);
    // The image restarts Postgres once after init scripts; require two stable probes.
    await waitFor(async () => {
      await psql(pg, "select 1");
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await psql(pg, "select 1");
    }, "postgres");
    return {
      pg, rest, network, password, jwtSecret, stop,
      async startRest() {
        await psql(pg, `ALTER ROLE authenticator WITH LOGIN PASSWORD '${password}'`);
        await docker("run", "-d", "--name", rest, "--network", network, "--label", "bw-perf=1", "-p", "127.0.0.1::3000",
          "-e", `PGRST_DB_URI=postgres://authenticator:${password}@${pg}:5432/postgres`,
          "-e", "PGRST_DB_SCHEMAS=public", "-e", "PGRST_DB_ANON_ROLE=anon",
          "-e", `PGRST_JWT_SECRET=${jwtSecret}`, "-e", `PGRST_DB_POOL=${dbPool}`,
          "-e", `PGRST_DB_MAX_ROWS=${maxRows}`,
          POSTGREST_IMAGE);
        created.containers.push(rest);
        await new Promise((resolve) => setTimeout(resolve, 300));
        const state = await docker("inspect", "-f", "{{.State.Status}}", rest);
        if (state !== "running") throw new Error(`postgrest ${state}: ${await docker("logs", "--tail", "20", rest).catch(() => "")}`);
        const port = (await docker("port", rest, "3000/tcp")).split("\n")[0].split(":").pop();
        const url = `http://127.0.0.1:${port}`;
        await waitFor(async () => {
          const response = await fetch(`${url}/`);
          if (response.status >= 500) throw new Error(`status ${response.status}`);
        }, "postgrest");
        return url;
      },
      async restLogs() { return await docker("logs", "--tail", "40", rest).catch((e) => e.message); },
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
