// Applies the real module migration history (worktree or a git ref) in timestamp
// order, with module order breaking ties.
import { execFile } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { psql } from "./stack.mjs";

const run = promisify(execFile);
export const MODULES = ["core", "admin", "orgs", "crm", "projects"];

async function listMigrations(root, ref) {
  const migrations = [];
  for (const [moduleIndex, module] of MODULES.entries()) {
    const folder = `supabase/modules/${module}/migrations`;
    let files;
    if (ref === "worktree") {
      files = (await readdir(path.join(root, folder))).filter((file) => file.endsWith(".sql"));
    } else {
      const { stdout } = await run("git", ["ls-tree", "--name-only", `${ref}:${folder}`], { cwd: root });
      files = stdout.split("\n").filter((file) => file.endsWith(".sql"));
    }
    for (const file of files) migrations.push({ module, moduleIndex, file, rel: `${folder}/${file}` });
  }
  return migrations.sort((a, b) => a.file.split("_")[0].localeCompare(b.file.split("_")[0]) || a.moduleIndex - b.moduleIndex);
}

async function readMigration(root, ref, rel) {
  if (ref === "worktree") return await readFile(path.join(root, rel), "utf8");
  const { stdout } = await run("git", ["show", `${ref}:${rel}`], { cwd: root, maxBuffer: 16 * 1024 * 1024 });
  return stdout;
}

// `through` (optional, 14-digit timestamp) skips migrations whose timestamp is later.
export async function applyMigrations(container, root, ref = "worktree", through = "") {
  let migrations = await listMigrations(root, ref);
  if (through) {
    if (!/^\d{14}$/.test(through)) throw new Error(`--schema-through must be a 14-digit migration timestamp, got ${through}`);
    if (!migrations.some((migration) => migration.file.split("_")[0] === through)) throw new Error(`--schema-through ${through} matches no migration in ${ref}`);
    migrations = migrations.filter((migration) => migration.file.split("_")[0] <= through);
  }
  // Match hosted Supabase auth helpers: this image's bare auth schema lacks
  // auth.jwt() and reads only the legacy per-claim GUCs PostgREST 14 no longer sets.
  await psql(container, `CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
    SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'))::text $$;
    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role;
    ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz,
      ADD COLUMN IF NOT EXISTS email_change text DEFAULT '',
      ADD COLUMN IF NOT EXISTS raw_user_meta_data jsonb DEFAULT '{}',
      ADD COLUMN IF NOT EXISTS raw_app_meta_data jsonb DEFAULT '{}';`);
  for (const migration of migrations) {
    try {
      await psql(container, `SET client_min_messages = warning;\n${await readMigration(root, ref, migration.rel)}`);
    } catch (error) {
      throw new Error(`Migration ${migration.rel}: ${error.message}`);
    }
  }
  return migrations.map((migration) => migration.rel);
}
