// Local release verification runner matching CI parity.
// Resolves and validates the base commit cleanly so secret scanning and
// package-changeset checks never silently skip or scan an empty range.

import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const SHA_RE = /^[0-9a-f]{40}$/;

function git(args) {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function tryGit(args) {
  try {
    return git(args);
  } catch {
    return null;
  }
}

function parseBaseArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--base") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) {
        throw new Error("--base requires a git ref or 40-char commit SHA.");
      }
      return value;
    }
    throw new Error(`Unknown argument: ${argv[i]}. Usage: verify-release.mjs [--base <ref>]`);
  }
  return null;
}

function resolveBase(explicitRef) {
  const head = git(["rev-parse", "HEAD"]);
  if (explicitRef) {
    const resolved = git(["rev-parse", "--verify", `${explicitRef}^{commit}`]);
    if (!SHA_RE.test(resolved)) {
      throw new Error(`Resolved base commit is not a valid 40-char SHA: ${resolved}`);
    }
    if (resolved === head) {
      throw new Error(`Refusing to scan an empty history range (${explicitRef} resolves to HEAD ${head}).`);
    }
    return { baseRef: explicitRef, baseSha: resolved };
  }

  for (const ref of ["origin/main", "main"]) {
    const mergeBase = tryGit(["merge-base", ref, "HEAD"]);
    if (mergeBase && SHA_RE.test(mergeBase)) {
      if (mergeBase !== head) {
        return { baseRef: ref, baseSha: mergeBase };
      }
      // On main itself: scan the incoming commit relative to its first parent
      // rather than silently scanning an empty HEAD..HEAD range.
      const parent = tryGit(["rev-parse", "--verify", "HEAD^^{commit}"]);
      if (parent && SHA_RE.test(parent)) {
        return { baseRef: parent, baseSha: parent };
      }
      throw new Error(`Cannot determine a non-empty secret-scan base commit from ${ref} (HEAD has no parent).`);
    }
  }

  const parent = tryGit(["rev-parse", "--verify", "HEAD^^{commit}"]);
  if (parent && SHA_RE.test(parent)) {
    return { baseRef: parent, baseSha: parent };
  }
  throw new Error("Could not resolve a base commit for secret scanning and changeset verification. Pass --base <ref>.");
}

function runStep(label, command, args) {
  console.log(`\n==> [verify:release] ${label}`);
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    stdio: "inherit",
    env: process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Step failed (${result.status}): ${label}`);
  }
}

function main() {
  const explicitBase = parseBaseArg(process.argv.slice(2));
  const { baseRef, baseSha } = resolveBase(explicitBase);
  console.log(`[verify:release] Using baseRef=${baseRef} baseSha=${baseSha}`);

  const steps = [
    ["Check public source inventory", process.execPath, ["scripts/check-public-source.mjs"]],
    ["Scan tracked files and incoming history for secrets", "bash", ["scripts/scan-secrets.sh", baseSha]],
    ["Check changeset release state", "pnpm", ["release:check"]],
    ["Require changesets for changed publishable packages", "pnpm", ["check:package-changesets", "--base", baseRef]],
    ["Validate distribution registry", "pnpm", ["check:distribution-registry"]],
    ["Check module manifests", "pnpm", ["check:module-manifest"]],
    ["Check base contract", "pnpm", ["check:base-contract"]],
    ["Check compatibility set", "pnpm", ["check:compatibility-set"]],
    ["Check create-bw-app template contracts", "pnpm", ["check:create-bw-app-templates"]],
    ["Check canonical database module parity", "pnpm", ["check:db-module-parity"]],
    ["Typecheck platform-preview", "pnpm", ["lint"]],
    ["Typecheck dev-docs", "pnpm", ["lint:docs"]],
    ["Verify docs typecheck left no tracked diff", "git", ["diff", "--exit-code"]],
    ["Strict TypeScript check across packages and tests", "pnpm", ["typecheck"]],
    ["Run unit and contract tests", "pnpm", ["test"]],
    ["Run database transaction tests", "pnpm", ["test:database"]],
    ["Run CRM database aggregate tests", "pnpm", ["test:database:crm"]],
    ["Run admin database RLS tests", "pnpm", ["test:database:admin"]],
    ["Check packed release install and historical upgrades", "pnpm", ["check:packed-release"]],
    ["Build starter app", "pnpm", ["build"]],
    ["Typecheck Operations", "pnpm", ["--filter", "brightweb-operations", "lint"]],
    ["Build Operations", "pnpm", ["--filter", "brightweb-operations", "build"]],
    ["Run Operations runtime smoke", "pnpm", ["test:operations"]],
    ["Build docs", "pnpm", ["build:docs"]],
    ["Check docs runtime sources", process.execPath, ["scripts/check-docs-runtime-files.mjs"]],
    ["Run generated app runtime smoke", "pnpm", ["test:runtime"]],
    ["Run real Supabase consumer acceptance", "pnpm", ["test:consumer"]],
    ["Audit production dependencies", "pnpm", ["audit", "--prod", "--audit-level", "high"]],
  ];

  for (const [label, command, args] of steps) {
    runStep(label, command, args);
  }
  console.log("\n[verify:release] PASS: all release verification gates succeeded.");
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
