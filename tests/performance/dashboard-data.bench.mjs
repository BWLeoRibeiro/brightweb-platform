#!/usr/bin/env node
// Baseline-vs-candidate benchmark for getTasksDashboardData and getCrmReportData.
// Runs both implementations through the real supabase-js client against a real
// PostgREST 14 + Postgres 17 stack in throwaway local Docker containers, seeded
// with deterministic synthetic data. See tests/performance/README.md.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire, register } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { applyMigrations } from "./lib/schema.mjs";
import { BENCH_NOW, seed, seedSize, uuidOf } from "./lib/seed.mjs";
import { psql, startStack } from "./lib/stack.mjs";

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, "../..");
const SOURCE_DIRS = ["packages/module-projects/src", "packages/module-crm/src"];
const TASKS_FILE = "packages/module-projects/src/dashboard.ts";
const CRM_FILE = "packages/module-crm/src/data.ts";

const { values: args } = parseArgs({
  options: {
    "baseline-ref": { type: "string", default: "983a617" },
    candidate: { type: "string", default: "worktree" }, // worktree | <git ref> | none
    "schema-ref": { type: "string", default: "worktree" }, // migrations applied once for both
    "schema-through": { type: "string", default: "" }, // optional migration timestamp cutoff (inclusive)
    "compare-results": { type: "string", default: "" }, // reference results JSON; fail on output-hash mismatch
    scale: { type: "string", default: "1" },
    iterations: { type: "string", default: "10" },
    warmup: { type: "string", default: "2" },
    rtt: { type: "string", default: "0,25" }, // simulated extra ms per request, comma list
    auth: { type: "string", default: "admin" }, // admin | staff (both authenticated, RLS applies) | service (bypasses RLS)
    "db-pool": { type: "string", default: "10" },
    only: { type: "string", default: "" }, // comma list of scenario ids
    out: { type: "string", default: "" },
    "keep-stack": { type: "boolean", default: false },
  },
});
const iterations = Number(args.iterations);
const warmup = Number(args.warmup);
const rtts = args.rtt.split(",").map(Number);
const scale = Number(args.scale);

// ---------- source snapshots ----------
async function snapshot(ref, label, workdir) {
  const dir = path.join(workdir, label);
  await mkdir(dir, { recursive: true });
  if (ref === "worktree") {
    for (const rel of SOURCE_DIRS) await cp(path.join(root, rel), path.join(dir, rel), { recursive: true });
  } else {
    const { stdout } = await run("git", ["archive", "--format=tar", ref, ...SOURCE_DIRS], { cwd: root, encoding: "buffer", maxBuffer: 256 * 1024 * 1024 });
    await new Promise((resolve, reject) => {
      const tar = execFile("tar", ["-x", "-C", dir], (error) => error ? reject(error) : resolve());
      tar.stdin.end(stdout);
    });
  }
  await writeFile(path.join(dir, "package.json"), '{"type":"module"}\n');
  const hash = async (rel) => createHash("sha256").update(await readFile(path.join(dir, rel))).digest("hex").slice(0, 12);
  return { dir, ref, tasksSha: await hash(TASKS_FILE), crmSha: await hash(CRM_FILE) };
}

// ---------- instrumented transport ----------
let recorder = null;
let simulatedRtt = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function instrumentedFetch(input, init = {}) {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  url.pathname = url.pathname.replace(/^\/rest\/v1/, "");
  const entry = { method: init.method ?? "GET", target: url.pathname.replace(/^\//, ""), start: performance.now(), end: 0, status: 0, bytes: 0 };
  recorder?.push(entry);
  if (simulatedRtt > 0) await sleep(simulatedRtt);
  const response = await fetch(url, init);
  const body = await response.arrayBuffer();
  entry.end = performance.now();
  entry.status = response.status;
  entry.bytes = body.byteLength;
  if (process.env.BW_PERF_DEBUG || response.status >= 400) {
    console.error(`[http] ${entry.status} ${entry.method} ${url.pathname}${url.search.slice(0, 300)} ${response.status >= 400 ? new TextDecoder().decode(body).slice(0, 300) : ""}`);
  }
  return new Response(entry.method === "HEAD" ? null : body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

function sequentialDepth(entries) {
  const depth = [];
  entries.forEach((entry, index) => {
    let max = 0;
    for (let j = 0; j < index; j++) if (entries[j].end <= entry.start && depth[j] > max) max = depth[j];
    depth[index] = max + 1;
  });
  return Math.max(0, ...depth);
}

function maxInFlight(entries) {
  const events = entries.flatMap((e) => [[e.start, 1], [e.end, -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let current = 0;
  let max = 0;
  for (const [, delta] of events) max = Math.max(max, (current += delta));
  return max;
}

function signJwt(payload, secret) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}`;
  return `${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
}

// ---------- stats / parity ----------
const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
function summarize(samples) {
  const ms = samples.map((s) => s.ms).sort((a, b) => a - b);
  const first = samples[0];
  const byTarget = {};
  for (const e of first.entries) byTarget[`${e.method} ${e.target}`] = (byTarget[`${e.method} ${e.target}`] ?? 0) + 1;
  return {
    medianMs: +quantile(ms, 0.5).toFixed(2),
    p95Ms: +quantile(ms, 0.95).toFixed(2),
    minMs: +ms[0].toFixed(2),
    requests: first.entries.length,
    requestsStable: samples.every((s) => s.entries.length === first.entries.length),
    sequentialDepth: Math.max(...samples.map((s) => sequentialDepth(s.entries))),
    maxInFlight: Math.max(...samples.map((s) => maxInFlight(s.entries))),
    responseKB: +(first.entries.reduce((sum, e) => sum + e.bytes, 0) / 1024).toFixed(1),
    byTarget,
  };
}

function stripVolatile(value) {
  return JSON.parse(JSON.stringify(value, (key, inner) => key === "generatedAt" ? undefined : inner));
}

// Key-order-independent hash of an output (generatedAt already stripped).
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
const resultHash = (value) => createHash("sha256").update(canonical(value)).digest("hex").slice(0, 16);

// Compares this run's per-scenario output hashes with a reference results file.
function compareResultHashes(reference, current) {
  const problems = [];
  for (const key of ["auth", "scale"]) {
    if (String(reference.args?.[key]) !== String(args[key])) problems.push(`args.${key}: reference ${reference.args?.[key]} != current ${args[key]}`);
  }
  const ref = reference.resultHashes;
  if (!ref) return [...problems, "reference has no resultHashes (produced before output hashing was added)"];
  for (const id of Object.keys(ref)) if (!current[id]) problems.push(`scenario ${id}: missing in current run`);
  for (const [id, hashes] of Object.entries(current)) {
    if (!ref[id]) { problems.push(`scenario ${id}: missing in reference`); continue; }
    for (const [label, hash] of Object.entries(hashes)) {
      const expected = ref[id][label] ?? ref[id].baseline;
      if (hash !== expected) problems.push(`scenario ${id} ${label}: ${hash} != reference ${expected}`);
    }
  }
  return problems;
}

function diffPaths(a, b, at = "$", out = []) {
  if (out.length >= 8) return out;
  if (typeof a !== typeof b || Array.isArray(a) !== Array.isArray(b) || a === null || b === null || typeof a !== "object") {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${at}: ${JSON.stringify(a)?.slice(0, 80)} != ${JSON.stringify(b)?.slice(0, 80)}`);
    return out;
  }
  if (Array.isArray(a) && a.length !== b.length) out.push(`${at}.length: ${a.length} != ${b.length}`);
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) diffPaths(a[key], b[key], `${at}.${key}`, out);
  return out;
}

// ---------- independent SQL oracle for headline numbers ----------
// Runs as the same caller as the benchmark so RLS scoping matches.
let oracleCaller = "";
const asCaller = (sql) => oracleCaller ? `BEGIN; ${oracleCaller} ${sql}; COMMIT;` : sql;
async function oracle(pg, profileId) {
  const today = BENCH_NOW.toISOString().slice(0, 10);
  const next7 = new Date(BENCH_NOW.getTime() + 7 * 864e5).toISOString().slice(0, 10);
  const mine = profileId ? `AND assignee_profile_id = '${profileId}'` : "";
  const [total, dueThisWeek, overdue, blocked, attention] = (await psql(pg, asCaller(`SELECT
    count(*), count(*) FILTER (WHERE status <> 'blocked' AND due_date BETWEEN '${today}' AND '${next7}'),
    count(*) FILTER (WHERE status <> 'blocked' AND due_date < '${today}'), count(*) FILTER (WHERE status = 'blocked'),
    count(*) FILTER (WHERE status = 'blocked' OR due_date <= '${next7}')
    FROM public.project_tasks WHERE status <> 'done' ${mine}`), { tuples: true })).split("|").map(Number);
  return { kpis: { total, dueThisWeek, overdue, blocked }, attentionTotal: attention };
}
async function crmOracle(pg) {
  const [totalContacts, wonContacts, lostContacts, totalOrganizations] = (await psql(pg, asCaller(`SELECT
    (SELECT count(*) FROM public.crm_contacts), (SELECT count(*) FROM public.crm_contacts WHERE status = 'won'),
    (SELECT count(*) FROM public.crm_contacts WHERE status = 'lost'), (SELECT count(*) FROM public.organizations)`), { tuples: true })).split("|").map(Number);
  return { totalContacts, wonContacts, lostContacts, totalOrganizations };
}

// ---------- main ----------
// Read the reference before starting Docker so a bad path fails fast.
const reference = args["compare-results"] ? JSON.parse(await readFile(path.resolve(args["compare-results"]), "utf8")) : null;
const workdir = await realpath(await mkdtemp(path.join(tmpdir(), "bw-perf-src-")));
let stack;
const started = new Date();
try {
  const implementations = [{ label: "baseline", ...(await snapshot(args["baseline-ref"], "baseline", workdir)) }];
  if (args.candidate !== "none") implementations.push({ label: "candidate", ...(await snapshot(args.candidate, "candidate", workdir)) });
  // Repo test loader (server-only/next shims, .tsx) runs after ours; ours runs first.
  register("../support/ts-extension-loader.mjs", import.meta.url);
  register("./lib/loader.mjs", import.meta.url, {
    data: implementations.map((impl) => [pathToFileURL(impl.dir).href + "/", pathToFileURL(root).href + "/"]),
  });
  for (const impl of implementations) {
    impl.tasks = (await import(pathToFileURL(path.join(impl.dir, TASKS_FILE)).href)).getTasksDashboardData;
    impl.crm = (await import(pathToFileURL(path.join(impl.dir, CRM_FILE)).href)).getCrmReportData;
    assert.equal(typeof impl.tasks, "function", `${impl.label}: getTasksDashboardData export missing`);
    assert.equal(typeof impl.crm, "function", `${impl.label}: getCrmReportData export missing`);
  }
  const requireFromProjects = createRequire(path.join(root, "packages/module-projects/package.json"));
  const { createClient } = await import(pathToFileURL(requireFromProjects.resolve("@supabase/supabase-js")).href);

  console.error("starting disposable postgres + postgrest ...");
  stack = await startStack({ dbPool: Number(args["db-pool"]) });
  const migrations = await applyMigrations(stack.pg, root, args["schema-ref"], args["schema-through"]);
  const sizes = await seed(stack.pg, scale, { role: args.auth === "staff" ? "staff" : "admin" });
  const restUrl = await stack.startRest();
  const claims = args.auth === "service"
    ? { role: "service_role" }
    : { role: "authenticated", sub: uuidOf("user", 0), aud: "authenticated" };
  if (args.auth !== "service") oracleCaller = `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claims = '${JSON.stringify(claims)}';`;
  const token = signJwt({ ...claims, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 * 6 }, stack.jwtSecret);
  const supabase = createClient(restUrl, token, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: instrumentedFetch, headers: { Authorization: `Bearer ${token}` } },
  });

  const heavy = uuidOf("profile", 0);
  const light = uuidOf("profile", sizes.profiles - 1);
  const scenarios = [
    { id: "tasks-all", fn: "tasks", call: (f) => f(supabase, undefined, BENCH_NOW, {}), oracle: () => oracle(stack.pg) },
    { id: "tasks-mine-heavy", fn: "tasks", call: (f) => f(supabase, heavy, BENCH_NOW, {}), oracle: () => oracle(stack.pg, heavy) },
    { id: "tasks-mine-light", fn: "tasks", call: (f) => f(supabase, light, BENCH_NOW, {}), oracle: () => oracle(stack.pg, light) },
    { id: "tasks-all-page3x100", fn: "tasks", call: (f) => f(supabase, undefined, BENCH_NOW, { page: 3, pageSize: 100 }), oracle: () => oracle(stack.pg) },
    { id: "crm-report", fn: "crm", call: (f) => f(supabase), oracle: () => crmOracle(stack.pg) },
  ].filter((s) => !args.only || args.only.split(",").includes(s.id));

  const results = [];
  const resultHashes = {};
  for (const scenario of scenarios) {
    const expected = await scenario.oracle();
    const outputs = {};
    for (const impl of implementations) {
      recorder = [];
      simulatedRtt = 0;
      const output = await scenario.call(impl[scenario.fn]);
      outputs[impl.label] = stripVolatile(output);
      const got = scenario.fn === "tasks"
        ? { kpis: output.kpis, attentionTotal: output.attention.total }
        : { totalContacts: output.summary.totalContacts, wonContacts: output.summary.wonContacts, lostContacts: output.summary.lostContacts, totalOrganizations: output.organizationCoverage.totalOrganizations };
      impl[`oracle:${scenario.id}`] = diffPaths(got, expected);
    }
    resultHashes[scenario.id] = Object.fromEntries(Object.entries(outputs).map(([label, output]) => [label, resultHash(output)]));
    const parity = outputs.candidate ? diffPaths(outputs.baseline, outputs.candidate) : null;
    for (const rtt of rtts) {
      simulatedRtt = rtt;
      const samples = Object.fromEntries(implementations.map((impl) => [impl.label, []]));
      for (let i = 0; i < warmup + iterations; i++) {
        // Alternate order each round so drift and cache warmth hit both sides equally.
        const order = i % 2 === 0 ? implementations : [...implementations].reverse();
        for (const impl of order) {
          recorder = [];
          const t0 = performance.now();
          await scenario.call(impl[scenario.fn]);
          const ms = performance.now() - t0;
          if (i >= warmup) samples[impl.label].push({ ms, entries: recorder });
        }
      }
      for (const impl of implementations) {
        results.push({ scenario: scenario.id, rtt, impl: impl.label, ...summarize(samples[impl.label]), oracleMismatches: impl[`oracle:${scenario.id}`], parityDiffs: impl.label === "candidate" ? parity : undefined });
      }
    }
    recorder = null;
  }

  // ---------- report ----------
  const pad = (v, n) => String(v).padEnd(n);
  console.log(`\nBrightWeb dashboard data benchmark  ${started.toISOString()}`);
  console.log(`baseline ${args["baseline-ref"]} (dashboard.ts ${implementations[0].tasksSha}, crm data.ts ${implementations[0].crmSha})`);
  if (implementations[1]) console.log(`candidate ${args.candidate} (dashboard.ts ${implementations[1].tasksSha}, crm data.ts ${implementations[1].crmSha})`);
  console.log(`stack: local Docker Postgres 17 + PostgREST 14 (db-pool ${args["db-pool"]}, max-rows 1000), auth=${args.auth}, schema=${args["schema-ref"]}${args["schema-through"] ? ` through ${args["schema-through"]}` : ""} (${migrations.length} migrations, last ${path.basename(migrations.at(-1))})`);
  console.log(`data: ${JSON.stringify(sizes)}  iterations=${iterations} warmup=${warmup}`);
  console.log(`rtt = SIMULATED extra latency added before every HTTP request (0 = loopback only)\n`);
  console.log([pad("scenario", 22), pad("rtt", 4), pad("impl", 10), pad("reqs", 5), pad("depth", 6), pad("inflt", 6), pad("median", 9), pad("p95", 9), pad("KB", 8), "checks"].join(""));
  for (const r of results) {
    const checks = [r.requestsStable ? "" : "UNSTABLE-REQS", r.oracleMismatches.length ? `ORACLE-MISMATCH ${r.oracleMismatches.join("; ")}` : "oracle ok", r.parityDiffs ? (r.parityDiffs.length ? `PARITY-DIFF ${r.parityDiffs.join("; ")}` : "parity ok") : ""].filter(Boolean).join(", ");
    console.log([pad(r.scenario, 22), pad(r.rtt, 4), pad(r.impl, 10), pad(r.requests, 5), pad(r.sequentialDepth, 6), pad(r.maxInFlight, 6), pad(r.medianMs, 9), pad(r.p95Ms, 9), pad(r.responseKB, 8), checks].join(""));
  }
  console.log("\nrequest mix per call (first measured sample, rtt 0):");
  for (const r of results.filter((x) => x.rtt === rtts[0])) console.log(`  ${pad(r.scenario, 22)}${pad(r.impl, 10)}${Object.entries(r.byTarget).map(([k, v]) => `${k} x${v}`).join(", ")}`);

  console.log("\noutput hashes (sha256 of canonical output without generatedAt):");
  for (const [id, hashes] of Object.entries(resultHashes)) console.log(`  ${pad(id, 22)}${Object.entries(hashes).map(([k, v]) => `${k} ${v}`).join(", ")}`);
  let compareProblems = [];
  if (args["compare-results"]) {
    compareProblems = compareResultHashes(reference, resultHashes);
    console.log(`\ncompare-results ${args["compare-results"]}: ${compareProblems.length ? `MISMATCH\n  ${compareProblems.join("\n  ")}` : "all scenario outputs match"}`);
  }

  const outFile = args.out || path.join(import.meta.dirname, "results", `${started.toISOString().replace(/[:.]/g, "-")}.json`);
  await mkdir(path.dirname(outFile), { recursive: true });
  await writeFile(outFile, JSON.stringify({
    startedAt: started.toISOString(), args, sizes, migrations: migrations.length, node: process.version,
    implementations: implementations.map(({ label, ref, tasksSha, crmSha }) => ({ label, ref, tasksSha, crmSha })),
    migrationFiles: migrations, resultHashes, compareProblems, results,
  }, null, 2));
  console.log(`\nraw results: ${outFile}`);
  const failed = compareProblems.length > 0 || results.some((r) => r.oracleMismatches.length || (r.parityDiffs && r.parityDiffs.length));
  process.exitCode = failed ? 1 : 0;
} finally {
  if (stack && !args["keep-stack"]) await stack.stop();
  else if (stack) console.error(`kept stack: ${stack.pg}, ${stack.rest} (docker rm -f them and network ${stack.network})`);
  await rm(workdir, { recursive: true, force: true });
}
