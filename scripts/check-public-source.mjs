import { execFileSync } from "node:child_process";
import { readFileSync, lstatSync } from "node:fs";
import { pathToFileURL } from "node:url";

const registry = "distribution/clients.json";

// Check bytes before parsing so duplicate keys and invalid JSON cannot hide
// inventory or echo private input in a parser diagnostic.
export function isPublicRegistry(source) {
  return /^\s*\{\s*"schemaVersion"\s*:\s*1\s*,\s*"owner"\s*:\s*""\s*,\s*"clients"\s*:\s*\[\s*\]\s*\}\s*$/.test(source);
}

export function forbiddenPublicPath(file) {
  return (/^distribution\//i.test(file) && ![registry, "distribution/client-caller.yml"].includes(file))
    || (/^supabase\/clients\//i.test(file) && file !== "supabase/clients/README.md"
      && !file.startsWith("supabase/clients/brightweb-platform/"))
    || (/(^|\/)\.env($|\.)/i.test(file) && !file.endsWith("/.env.example") && file !== ".env.example")
    || /(^|\/)\.npmrc$/i.test(file)
    || (/(^|\/)supabase\/\.temp\//i.test(file) && file !== "supabase/.temp/cli-latest");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0");
  if (files.some(forbiddenPublicPath) || !files.includes(registry) ||
      !lstatSync(registry).isFile() || !isPublicRegistry(readFileSync(registry, "utf8"))) {
    console.error("Public source must exclude local configuration and keep the distribution registry empty.");
    process.exitCode = 1;
  }
}
