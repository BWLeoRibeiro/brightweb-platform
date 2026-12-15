import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assertRecord, fetchArchive, packageNames, publicationDigest, publisher } from "./publication.mjs";
import { parsePublishedPackages, parseReleaseSet, verifyPublication } from "./distribution/release.mjs";

const env = process.env;
const releaseSet = parseReleaseSet(JSON.parse(await readFile("brightweb-release.json", "utf8")));
const publishedPackages = parsePublishedPackages(env.PUBLISHED_PACKAGES);
const record = {
  schema: 1, publisher, commit: env.CI_HEAD_SHA, runId: Number(env.GITHUB_RUN_ID),
  attempt: Number(env.GITHUB_RUN_ATTEMPT), ciRunId: Number(env.CI_RUN_ID),
  ciAttempt: Number(env.CI_ATTEMPT), releaseSet, publishedPackages, integrity: {},
};
if (env.GITHUB_REPOSITORY !== publisher.repository || Number(env.GITHUB_REPOSITORY_ID) !== publisher.repositoryId
    || env.GITHUB_SHA !== record.commit || execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() !== record.commit) {
  throw new Error("Publication must originate from the tested main commit");
}
const result = await verifyPublication({ releaseSet, publishedPackages });
if (!result.ok) throw new Error("Incomplete npm metadata or missing provenance for published packages");

// Rebuild every package, including carried-forward versions. A registry
// checksum alone cannot establish that the package came from this checkout.
const scratch = await mkdtemp(join(tmpdir(), "bw-packs-"));
try {
  for (const name of packageNames) {
    const slug = name.split("/").at(-1);
    const dir = join(scratch, slug);
    await mkdir(dir);
    execFileSync("pnpm", ["pack", "--pack-destination", dir], { cwd: join("packages", slug) });
    const files = await readdir(dir);
    if (files.length !== 1) throw new Error("Expected one package archive");
    const archive = await fetchArchive(name, releaseSet.packages[name]);
    const remote = join(dir, "registry.tgz");
    await writeFile(remote, archive.bytes, { flag: "wx" });
    execFileSync("python3", ["scripts/compare-package.py", join(dir, files[0]), remote]);
    record.integrity[name] = archive.digest;
  }
} finally {
  await rm(scratch, { recursive: true, force: true });
}
assertRecord(record, releaseSet);
await writeFile(join(env.RUNNER_TEMP, "brightweb-publication/publication.json"), JSON.stringify(record), { flag: "wx" });
console.log("Publication SHA-256", publicationDigest(record));
