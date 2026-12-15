import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  ALLOWED_SHARDS,
  PUBLIC_PACKAGE_NAMES,
  assertPackedEdges,
  parseCliArgs,
  verifyCandidateArtifact,
} from "../scripts/check-packed-release.mjs";

const VALID_SHA = "a".repeat(64);
const VALID_COMMIT = "b".repeat(40);

function sha256(bytes: Buffer | string) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function createTarball(destPath: string, pkgJson: { name: string; version: string; dependencies?: Record<string, string> }, license?: string) {
  const staging = await fs.mkdtemp(path.join(os.tmpdir(), "bw-tgz-stage-"));
  try {
    const pkgDir = path.join(staging, "package");
    await fs.mkdir(pkgDir, { recursive: true });
    const packageLicense = path.resolve(import.meta.dirname, "../packages", pkgJson.name.replace("@brightweblabs/", ""), "LICENSE");
    await fs.writeFile(path.join(pkgDir, "LICENSE"), license ?? await fs.readFile(packageLicense, "utf8"));
    await fs.writeFile(path.join(pkgDir, "package.json"), `${JSON.stringify({ ...pkgJson, license: "MIT" }, null, 2)}\n`);
    execFileSync("tar", ["-czf", destPath, "-C", staging, "package"]);
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}

test("packed packages must carry the complete license and upstream notices", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bw-notice-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "ui.tgz");
  const pkg = { name: "@brightweblabs/ui", version: "1.0.0" };
  await createTarball(file, pkg, "MIT License\n");
  await assert.rejects(assertPackedEdges([file], { [pkg.name]: pkg.version }), /must ship the project MIT license/);
});

async function createValidCandidateDir(
  t: test.TestContext,
  options: {
    commit?: string;
    extraDeps?: Record<string, Record<string, string>>;
  } = {},
) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bw-candidate-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const candidateDir = path.join(root, "candidate");
  const tarballsDir = path.join(candidateDir, "tarballs");
  await fs.mkdir(tarballsDir, { recursive: true });

  const versions: Record<string, string> = {};
  for (const name of [...PUBLIC_PACKAGE_NAMES].sort()) {
    versions[name] = name === "create-bw-app" ? "0.28.0" : "1.0.0";
  }

  const releaseBytes = Buffer.from(`${JSON.stringify({ contractVersion: 1, packages: versions }, null, 2)}\n`, "utf8");
  await fs.writeFile(path.join(candidateDir, "brightweb-release.json"), releaseBytes);

  const tarballs = [];
  for (const packageName of [...PUBLIC_PACKAGE_NAMES].sort()) {
    const version = versions[packageName];
    const filename = `${packageName.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;
    const destPath = path.join(tarballsDir, filename);
    const deps = options.extraDeps?.[packageName] ?? (
      packageName === "@brightweblabs/app-shell"
        ? { "@brightweblabs/ui": `^${versions["@brightweblabs/ui"]}` }
        : {}
    );
    await createTarball(destPath, {
      name: packageName,
      version,
      dependencies: deps,
    });
    const bytes = await fs.readFile(destPath);
    tarballs.push({
      packageName,
      version,
      filename,
      size: bytes.length,
      sha256: sha256(bytes),
    });
  }

  const manifest = {
    schemaVersion: 1,
    commit: options.commit ?? VALID_COMMIT,
    versions,
    releaseSetSha256: sha256(releaseBytes),
    tarballs,
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  await fs.writeFile(path.join(candidateDir, "candidate-manifest.json"), manifestBytes);
  const manifestSha256 = sha256(manifestBytes);

  return { root, candidateDir, tarballsDir, manifest, manifestSha256 };
}

test("parseCliArgs accepts valid local, produce, and shard consume invocations", () => {
  assert.deepEqual(parseCliArgs([]), {
    mode: "local",
    historicalOnly: false,
    externalOnly: false,
    consumerDriver: null,
  });
  assert.deepEqual(parseCliArgs(["--historical-only"]), {
    mode: "local",
    historicalOnly: true,
    externalOnly: false,
    consumerDriver: null,
  });
  assert.deepEqual(parseCliArgs(["--external-only", "--consumer-driver", "/tmp/driver.mjs"]), {
    mode: "local",
    historicalOnly: false,
    externalOnly: true,
    consumerDriver: "/tmp/driver.mjs",
  });
  const produced = parseCliArgs(["--produce-candidate", "/tmp/out", "--manifest-sha-file", "/tmp/out.sha"]);
  assert.equal(produced.mode, "produce");
  assert.equal(produced.outputDir, path.resolve("/tmp/out"));
  assert.equal(produced.manifestShaFile, path.resolve("/tmp/out.sha"));

  for (const shard of ALLOWED_SHARDS) {
    const consumed = parseCliArgs([
      "--consume-candidate", "/tmp/cand",
      "--manifest-sha256", VALID_SHA,
      "--shard", shard,
    ]);
    assert.deepEqual(consumed, {
      mode: "consume",
      candidateDir: path.resolve("/tmp/cand"),
      manifestSha256: VALID_SHA,
      shard,
    });
  }
});

test("parseCliArgs strictly rejects unknown, missing, duplicate, conflicting, and invalid flags", () => {
  const invalidCases: Array<[string, string[]]> = [
    ["unknown flag", ["--unknown"]],
    ["positional arg", ["platform"]],
    ["missing produce value", ["--produce-candidate"]],
    ["flag as value", ["--produce-candidate", "--manifest-sha-file", "/tmp/sha"]],
    ["missing consume value", ["--consume-candidate"]],
    ["missing sha value", ["--consume-candidate", "/tmp/c", "--manifest-sha256", "--shard", "platform"]],
    ["duplicate flag", ["--historical-only", "--historical-only"]],
    ["produce + consume", ["--produce-candidate", "/tmp/a", "--consume-candidate", "/tmp/b", "--manifest-sha256", VALID_SHA, "--shard", "platform"]],
    ["produce + legacy", ["--produce-candidate", "/tmp/a", "--historical-only"]],
    ["consume + legacy", ["--consume-candidate", "/tmp/a", "--manifest-sha256", VALID_SHA, "--shard", "platform", "--historical-only"]],
    ["manifest-sha-file without produce", ["--manifest-sha-file", "/tmp/sha"]],
    ["manifest-sha256 without consume", ["--manifest-sha256", VALID_SHA]],
    ["shard without consume", ["--shard", "platform"]],
    ["consume missing sha", ["--consume-candidate", "/tmp/a", "--shard", "platform"]],
    ["consume missing shard", ["--consume-candidate", "/tmp/a", "--manifest-sha256", VALID_SHA]],
    ["invalid sha uppercase", ["--consume-candidate", "/tmp/a", "--manifest-sha256", "A".repeat(64), "--shard", "platform"]],
    ["invalid sha short", ["--consume-candidate", "/tmp/a", "--manifest-sha256", "a".repeat(63), "--shard", "platform"]],
    ["invalid sha non-hex", ["--consume-candidate", "/tmp/a", "--manifest-sha256", "g".repeat(64), "--shard", "platform"]],
    ["invalid shard", ["--consume-candidate", "/tmp/a", "--manifest-sha256", VALID_SHA, "--shard", "unknown"]],
    ["empty shard", ["--consume-candidate", "/tmp/a", "--manifest-sha256", VALID_SHA, "--shard", ""]],
    ["historical + external", ["--historical-only", "--external-only", "--consumer-driver", "/tmp/d.mjs"]],
    ["external without driver", ["--external-only"]],
    ["relative consumer driver", ["--external-only", "--consumer-driver", "relative/driver.mjs"]],
  ];
  for (const [label, argv] of invalidCases) {
    assert.throws(() => parseCliArgs(argv), Error, `Expected rejection for ${label}`);
  }
});

test("verifyCandidateArtifact accepts an untampered 11-package candidate artifact", async (t) => {
  const fixture = await createValidCandidateDir(t);
  const result = await verifyCandidateArtifact({
    candidateDir: fixture.candidateDir,
    expectedManifestSha256: fixture.manifestSha256,
    expectedCommit: VALID_COMMIT,
  });
  assert.equal(result.tarballPaths.length, PUBLIC_PACKAGE_NAMES.length);
  assert.equal(result.manifest.commit, VALID_COMMIT);
});

test("verifyCandidateArtifact rejects bad manifest SHA-256 and commit mismatch", async (t) => {
  const fixture = await createValidCandidateDir(t);
  await assert.rejects(
    verifyCandidateArtifact({
      candidateDir: fixture.candidateDir,
      expectedManifestSha256: "f".repeat(64),
      expectedCommit: VALID_COMMIT,
    }),
    /candidate-manifest\.json SHA-256 mismatch/,
  );
  await assert.rejects(
    verifyCandidateArtifact({
      candidateDir: fixture.candidateDir,
      expectedManifestSha256: fixture.manifestSha256,
      expectedCommit: "c".repeat(40),
    }),
    /commit mismatch/,
  );
});

test("verifyCandidateArtifact rejects extra files in candidate root or tarballs directory", async (t) => {
  const rootExtra = await createValidCandidateDir(t);
  await fs.writeFile(path.join(rootExtra.candidateDir, "extra.txt"), "unexpected");
  await assert.rejects(
    verifyCandidateArtifact({
      candidateDir: rootExtra.candidateDir,
      expectedManifestSha256: rootExtra.manifestSha256,
      expectedCommit: VALID_COMMIT,
    }),
    /must contain only/,
  );

  const tarballExtra = await createValidCandidateDir(t);
  await fs.writeFile(path.join(tarballExtra.tarballsDir, "extra.tgz"), "unexpected");
  await assert.rejects(
    verifyCandidateArtifact({
      candidateDir: tarballExtra.candidateDir,
      expectedManifestSha256: tarballExtra.manifestSha256,
      expectedCommit: VALID_COMMIT,
    }),
    /tarballs directory entries do not match manifest/,
  );
});

test("verifyCandidateArtifact rejects symlinks anywhere in the candidate artifact", async (t) => {
  const symlinkManifest = await createValidCandidateDir(t);
  const externalManifest = path.join(symlinkManifest.root, "external-manifest.json");
  await fs.rename(path.join(symlinkManifest.candidateDir, "candidate-manifest.json"), externalManifest);
  await fs.symlink(externalManifest, path.join(symlinkManifest.candidateDir, "candidate-manifest.json"));
  await assert.rejects(
    verifyCandidateArtifact({
      candidateDir: symlinkManifest.candidateDir,
      expectedManifestSha256: symlinkManifest.manifestSha256,
      expectedCommit: VALID_COMMIT,
    }),
    /regular file/,
  );

  const symlinkTarball = await createValidCandidateDir(t);
  const targetName = symlinkTarball.manifest.tarballs[0].filename;
  const externalTgz = path.join(symlinkTarball.root, "external.tgz");
  await fs.rename(path.join(symlinkTarball.tarballsDir, targetName), externalTgz);
  await fs.symlink(externalTgz, path.join(symlinkTarball.tarballsDir, targetName));
  await assert.rejects(
    verifyCandidateArtifact({
      candidateDir: symlinkTarball.candidateDir,
      expectedManifestSha256: symlinkTarball.manifestSha256,
      expectedCommit: VALID_COMMIT,
    }),
    /regular file/,
  );
});

test("verifyCandidateArtifact rejects path-escaping filenames, duplicates, missing tarballs, tampered bytes, bad releaseSetSha256, and workspace edges", async (t) => {
  // 1. Path escape
  const escapeFixture = await createValidCandidateDir(t);
  escapeFixture.manifest.tarballs[0].filename = "../escape.tgz";
  const escapeBytes = Buffer.from(`${JSON.stringify(escapeFixture.manifest, null, 2)}\n`);
  await fs.writeFile(path.join(escapeFixture.candidateDir, "candidate-manifest.json"), escapeBytes);
  await assert.rejects(
    verifyCandidateArtifact({
      candidateDir: escapeFixture.candidateDir,
      expectedManifestSha256: sha256(escapeBytes),
      expectedCommit: VALID_COMMIT,
    }),
    /Unsafe tarball filename/,
  );

  // 2. Duplicate packageName
  const dupFixture = await createValidCandidateDir(t);
  dupFixture.manifest.tarballs[1] = { ...dupFixture.manifest.tarballs[0] };
  const dupBytes = Buffer.from(`${JSON.stringify(dupFixture.manifest, null, 2)}\n`);
  await fs.writeFile(path.join(dupFixture.candidateDir, "candidate-manifest.json"), dupBytes);
  await assert.rejects(
    verifyCandidateArtifact({
      candidateDir: dupFixture.candidateDir,
      expectedManifestSha256: sha256(dupBytes),
      expectedCommit: VALID_COMMIT,
    }),
    /Duplicate packageName/,
  );

  // 3. Missing tarball count
  const missingEntry = await createValidCandidateDir(t);
  missingEntry.manifest.tarballs.pop();
  const missingEntryBytes = Buffer.from(`${JSON.stringify(missingEntry.manifest, null, 2)}\n`);
  await fs.writeFile(path.join(missingEntry.candidateDir, "candidate-manifest.json"), missingEntryBytes);
  await assert.rejects(
    verifyCandidateArtifact({
      candidateDir: missingEntry.candidateDir,
      expectedManifestSha256: sha256(missingEntryBytes),
      expectedCommit: VALID_COMMIT,
    }),
    /must list exactly 11 entries/,
  );

  // 4. Missing tarball file on disk
  const missingFile = await createValidCandidateDir(t);
  await fs.unlink(path.join(missingFile.tarballsDir, missingFile.manifest.tarballs[0].filename));
  await assert.rejects(
    verifyCandidateArtifact({
      candidateDir: missingFile.candidateDir,
      expectedManifestSha256: missingFile.manifestSha256,
      expectedCommit: VALID_COMMIT,
    }),
    /missing or unreadable/,
  );

  // 5. Tampered tarball bytes (same size -> triggers SHA-256 mismatch)
  const tamperedTgz = await createValidCandidateDir(t);
  const tgzPath = path.join(tamperedTgz.tarballsDir, tamperedTgz.manifest.tarballs[0].filename);
  const originalBytes = await fs.readFile(tgzPath);
  const flipped = Buffer.from(originalBytes);
  flipped[flipped.length - 1] ^= 0xff;
  await fs.writeFile(tgzPath, flipped);
  await assert.rejects(
    verifyCandidateArtifact({
      candidateDir: tamperedTgz.candidateDir,
      expectedManifestSha256: tamperedTgz.manifestSha256,
      expectedCommit: VALID_COMMIT,
    }),
    /Tarball SHA-256 mismatch/,
  );

  // 6. Tampered brightweb-release.json (triggers releaseSetSha256 mismatch)
  const badRelease = await createValidCandidateDir(t);
  await fs.appendFile(path.join(badRelease.candidateDir, "brightweb-release.json"), "\n");
  await assert.rejects(
    verifyCandidateArtifact({
      candidateDir: badRelease.candidateDir,
      expectedManifestSha256: badRelease.manifestSha256,
      expectedCommit: VALID_COMMIT,
    }),
    /brightweb-release\.json SHA-256 mismatch/,
  );

  // 7. Unresolved workspace: dependency edge inside packed tarball
  const workspaceEdge = await createValidCandidateDir(t, {
    extraDeps: { "@brightweblabs/app-shell": { "@brightweblabs/ui": "workspace:*" } },
  });
  await assert.rejects(
    verifyCandidateArtifact({
      candidateDir: workspaceEdge.candidateDir,
      expectedManifestSha256: workspaceEdge.manifestSha256,
      expectedCommit: VALID_COMMIT,
    }),
    /unresolved workspace edge/,
  );
});
