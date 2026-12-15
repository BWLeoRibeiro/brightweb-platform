import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export function forbiddenPublicPath(file) {
  return (/^distribution(?:\/|$)/i.test(file) && file !== "distribution/client-caller.yml")
    || /^apps\/operations(?:\/|$)/i.test(file)
    || (/^scripts\/distribution(?:\/|$)/i.test(file) && file !== "scripts/distribution/release.mjs")
    || /^\.github\/workflows\/distribute-release\.ya?ml$/i.test(file)
    || (/^supabase\/clients\//i.test(file) && file !== "supabase/clients/README.md"
      && !file.startsWith("supabase/clients/brightweb-platform/"))
    || (/(^|\/)\.env($|\.)/i.test(file) && !file.endsWith("/.env.example") && file !== ".env.example")
    || /(^|\/)\.npmrc$/i.test(file)
    || (/(^|\/)supabase\/\.temp\//i.test(file) && file !== "supabase/.temp/cli-latest");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0");
  const removed = new Set(execFileSync("git", ["ls-files", "--deleted", "-z"], { encoding: "utf8" }).split("\0"));
  if (files.some(file => !removed.has(file) && forbiddenPublicPath(file))) {
    console.error("Public source must exclude Operations, distribution inventory, dispatch tooling and local configuration.");
    process.exitCode = 1;
  }
}
