import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

export const PUBLIC_PACKAGE_NAMES = [
  "@brightweblabs/app-shell",
  "@brightweblabs/core-auth",
  "@brightweblabs/infra",
  "@brightweblabs/module-admin",
  "@brightweblabs/module-crm",
  "@brightweblabs/module-marketing",
  "@brightweblabs/module-orgs",
  "@brightweblabs/module-projects",
  "@brightweblabs/theme",
  "@brightweblabs/ui",
  "create-bw-app",
];

export const ALLOWED_SHARDS = [
  "platform",
  "core-site",
  "historical-automated",
  "historical-local",
  "historical-parent",
];

const SHA256_RE = /^[0-9a-f]{64}$/;
const EXPECTED_CANDIDATE_ROOT_ENTRIES = [
  "brightweb-release.json",
  "candidate-manifest.json",
  "tarballs",
];

const FRESH_FIXTURES = {
  platform: [
    { name: "packed-candidate", template: "platform", modules: "admin,crm,marketing,projects" },
  ],
  "core-site": [
    { name: "packed-core", template: "platform", modules: "" },
    { name: "packed-site", template: "site", modules: "" },
  ],
};

function packageDirectory(root, packageName) {
  return path.join(root, "packages", packageName.replace("@brightweblabs/", ""));
}

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function sortObjectKeys(obj) {
  return Object.fromEntries(
    Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isSafeTarballFilename(filename) {
  return (
    typeof filename === "string"
    && filename.length > 0
    && filename.endsWith(".tgz")
    && !filename.includes("/")
    && !filename.includes("\\")
    && !filename.includes("..")
    && !filename.includes("\0")
    && path.basename(filename) === filename
  );
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? repoRoot,
      env: { ...process.env, ...options.env },
      stdio: options.quiet ? [options.input ? "pipe" : "ignore", "pipe", "pipe"] : "inherit",
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => { stdout += chunk; });
    child.stderr?.on("data", (chunk) => { stderr += chunk; });
    if (options.input) child.stdin?.end(options.input);
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${command} ${args.join(" ")} failed (${code}).\n${stdout}${stderr}`));
    });
  });
}

async function gitHeadCommit(cwd = repoRoot) {
  const { stdout } = await run("git", ["rev-parse", "HEAD"], { cwd, quiet: true });
  return stdout.trim();
}

export function parseCliArgs(argv) {
  const usage = "Usage: check-packed-release.mjs [--historical-only | --external-only --consumer-driver /abs/driver.mjs | --produce-candidate <dir> [--manifest-sha-file <file>] | --consume-candidate <dir> --manifest-sha256 <64-hex> --shard <shard>]";
  const seen = new Set();
  const options = {
    historicalOnly: false,
    externalOnly: false,
    consumerDriver: null,
    produceCandidateDir: null,
    manifestShaFile: null,
    consumeCandidateDir: null,
    manifestSha256: null,
    shard: null,
  };

  const readValue = (flag, index) => {
    const value = argv[index + 1];
    if (value === undefined || value === "" || value.startsWith("--")) {
      throw new Error(`Missing value for ${flag}.\n${usage}`);
    }
    return value;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (seen.has(arg)) {
      throw new Error(`Duplicate flag: ${arg}.\n${usage}`);
    }
    switch (arg) {
      case "--historical-only":
        seen.add(arg);
        options.historicalOnly = true;
        break;
      case "--external-only":
        seen.add(arg);
        options.externalOnly = true;
        break;
      case "--consumer-driver":
        seen.add(arg);
        options.consumerDriver = readValue(arg, i);
        i += 1;
        break;
      case "--produce-candidate":
        seen.add(arg);
        options.produceCandidateDir = readValue(arg, i);
        i += 1;
        break;
      case "--manifest-sha-file":
        seen.add(arg);
        options.manifestShaFile = readValue(arg, i);
        i += 1;
        break;
      case "--consume-candidate":
        seen.add(arg);
        options.consumeCandidateDir = readValue(arg, i);
        i += 1;
        break;
      case "--manifest-sha256":
        seen.add(arg);
        options.manifestSha256 = readValue(arg, i);
        i += 1;
        break;
      case "--shard":
        seen.add(arg);
        options.shard = readValue(arg, i);
        i += 1;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}.\n${usage}`);
    }
  }

  const isProduce = options.produceCandidateDir !== null;
  const isConsume = options.consumeCandidateDir !== null;
  const hasLegacyFlags = options.historicalOnly || options.externalOnly || options.consumerDriver !== null;

  if (isProduce && isConsume) {
    throw new Error(`--produce-candidate and --consume-candidate are mutually exclusive.\n${usage}`);
  }
  if ((isProduce || isConsume) && hasLegacyFlags) {
    throw new Error(`Candidate artifact flags cannot be combined with legacy flags.\n${usage}`);
  }
  if (options.manifestShaFile !== null && !isProduce) {
    throw new Error(`--manifest-sha-file is only valid with --produce-candidate.\n${usage}`);
  }
  if ((options.manifestSha256 !== null || options.shard !== null) && !isConsume) {
    throw new Error(`--manifest-sha256 and --shard are only valid with --consume-candidate.\n${usage}`);
  }

  if (isProduce) {
    return {
      mode: "produce",
      outputDir: path.resolve(options.produceCandidateDir),
      manifestShaFile: options.manifestShaFile ? path.resolve(options.manifestShaFile) : null,
    };
  }

  if (isConsume) {
    if (!options.manifestSha256 || !SHA256_RE.test(options.manifestSha256)) {
      throw new Error(`--consume-candidate requires --manifest-sha256 with a 64-character lowercase hex digest.\n${usage}`);
    }
    if (!options.shard || !ALLOWED_SHARDS.includes(options.shard)) {
      throw new Error(`--consume-candidate requires --shard to be one of: ${ALLOWED_SHARDS.join(", ")}.\n${usage}`);
    }
    return {
      mode: "consume",
      candidateDir: path.resolve(options.consumeCandidateDir),
      manifestSha256: options.manifestSha256,
      shard: options.shard,
    };
  }

  if (options.historicalOnly && options.externalOnly) {
    throw new Error(`--historical-only and --external-only are mutually exclusive.\n${usage}`);
  }
  if (options.consumerDriver !== null && !path.isAbsolute(options.consumerDriver)) {
    throw new Error(`--consumer-driver requires an absolute path.\n${usage}`);
  }
  if (options.externalOnly && !options.consumerDriver) {
    throw new Error(`--external-only requires --consumer-driver /absolute/driver.mjs.\n${usage}`);
  }

  return {
    mode: "local",
    historicalOnly: options.historicalOnly,
    externalOnly: options.externalOnly,
    consumerDriver: options.consumerDriver,
  };
}

async function availablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : null;
      server.close(() => port ? resolve(port) : reject(new Error("Could not allocate registry port.")));
    });
  });
}

async function waitForRegistry(registryUrl) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`${registryUrl}/-/ping`);
      if (response.ok) return;
    } catch {
      // Registry is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Local package registry did not become ready.");
}

async function registerRegistryUser(registryUrl, npmUserConfig) {
  const username = "brightweb-ci";
  const response = await fetch(`${registryUrl}/-/user/org.couchdb.user:${username}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      _id: `org.couchdb.user:${username}`,
      name: username,
      password: "brightweb-ci-password",
      email: "ci@brightweb.local",
      type: "user",
      roles: [],
    }),
  });
  const body = await response.json();
  if (!response.ok || !body.token) {
    throw new Error(`Could not create local registry user (${response.status}): ${JSON.stringify(body)}`);
  }
  const registryHost = registryUrl.replace(/^https?:/, "");
  await fs.writeFile(
    npmUserConfig,
    `registry=${registryUrl}\n${registryHost}/:_authToken=${body.token}\n`,
  );
}

async function copyCandidate(source, target) {
  const ignored = new Set([".git", ".next", "node_modules"]);
  await fs.cp(source, target, {
    recursive: true,
    filter: (candidate) => candidate === source || !ignored.has(path.basename(candidate)),
  });
}

async function assertCandidateEdges(candidateRoot, versions) {
  for (const packageName of PUBLIC_PACKAGE_NAMES) {
    const manifest = JSON.parse(await fs.readFile(
      path.join(packageDirectory(candidateRoot, packageName), "package.json"),
      "utf8",
    ));
    if (manifest.version !== versions[packageName]) {
      throw new Error(`${packageName} version ${manifest.version} does not match the candidate release ${versions[packageName]}.`);
    }
  }
}

export async function assertPackedEdges(tarballs, versions) {
  const rootLicense = await fs.readFile(path.join(repoRoot, "LICENSE"), "utf8");
  const projectLicense = rootLicense.match(/^MIT License\n[\s\S]+/m)?.[0];
  if (!projectLicense) throw new Error("Missing MIT terms in the repository license.");
  const seenPackages = new Set();
  for (const tarball of tarballs) {
    const result = await run("tar", ["-xOf", tarball, "package/package.json"], { quiet: true });
    const manifest = JSON.parse(result.stdout);
    if (!(manifest.name in versions)) {
      throw new Error(`Unexpected packed package ${manifest.name} in ${path.basename(tarball)}.`);
    }
    if (manifest.version !== versions[manifest.name]) {
      throw new Error(`Packed ${manifest.name} version ${manifest.version} does not match expected ${versions[manifest.name]}.`);
    }
    const license = await run("tar", ["-xOf", tarball, "package/LICENSE"], { quiet: true });
    const expected = await fs.readFile(path.join(packageDirectory(repoRoot, manifest.name), "LICENSE"), "utf8");
    if (manifest.license !== "MIT" || !expected.startsWith(projectLicense) || license.stdout !== expected) {
      throw new Error(`${manifest.name} must ship the project MIT license and its package notices.`);
    }
    seenPackages.add(manifest.name);
    for (const dependencyGroup of [manifest.dependencies, manifest.optionalDependencies, manifest.peerDependencies]) {
      for (const [dependencyName, requested] of Object.entries(dependencyGroup ?? {})) {
        if (!(dependencyName in versions)) continue;
        if (String(requested).startsWith("workspace:")) {
          throw new Error(`${manifest.name} packs an unresolved workspace edge to ${dependencyName}: ${requested}`);
        }
        if (!String(requested).includes(versions[dependencyName])) {
          throw new Error(`${manifest.name} requests ${dependencyName}@${requested}, outside candidate ${versions[dependencyName]}.`);
        }
      }
    }
  }
  if (seenPackages.size !== Object.keys(versions).length) {
    throw new Error(`Packed tarball set covers ${seenPackages.size} packages, expected ${Object.keys(versions).length}.`);
  }
}

async function assertComponentNotices(appRoot) {
  const name = "BRIGHTWEB-NOTICES.md";
  const expected = await fs.readFile(path.join(repoRoot, "packages/create-bw-app/template", name), "utf8");
  if (await fs.readFile(path.join(appRoot, name), "utf8") !== expected) {
    throw new Error("Generated application has incomplete BrightWeb notices.");
  }
}

async function assertInstalledVersions(appRoot, versions) {
  const manifest = JSON.parse(await fs.readFile(path.join(appRoot, "package.json"), "utf8"));
  for (const name of Object.keys(manifest.dependencies ?? {}).filter((name) => name.startsWith("@brightweblabs/"))) {
    const installed = JSON.parse(await fs.readFile(path.join(appRoot, "node_modules", name, "package.json"), "utf8"));
    if (installed.version !== versions[name]) {
      throw new Error(`${name}: installed ${installed.version}, expected ${versions[name]}`);
    }
  }
  if (manifest.devDependencies?.["create-bw-app"] && "create-bw-app" in versions) {
    const installedCli = JSON.parse(await fs.readFile(path.join(appRoot, "node_modules", "create-bw-app", "package.json"), "utf8"));
    if (installedCli.version !== versions["create-bw-app"]) {
      throw new Error(`create-bw-app: installed ${installedCli.version}, expected ${versions["create-bw-app"]}`);
    }
  }
}

async function migrationSnapshot(directory) {
  return Object.fromEntries(await Promise.all((await fs.readdir(directory)).sort().map(async (name) => [name, await fs.readFile(path.join(directory, name), "utf8")])));
}

function createIsolatedStoreEnv(tempRoot, label) {
  return {
    pnpm_config_store_dir: path.join(tempRoot, `pnpm-store-${label}`),
    pnpm_config_cache_dir: path.join(tempRoot, `pnpm-cache-${label}`),
    npm_config_cache: path.join(tempRoot, `npm-cache-${label}`),
    XDG_CACHE_HOME: path.join(tempRoot, `xdg-cache-${label}`),
  };
}

async function packCandidateInto({ tempRoot, tarballRoot, releaseDestination }) {
  const candidateRoot = path.join(tempRoot, "candidate");
  await copyCandidate(repoRoot, candidateRoot);
  await fs.mkdir(tarballRoot, { recursive: true });
  await run(path.join(repoRoot, "node_modules", ".bin", "changeset"), ["version"], { cwd: candidateRoot });
  await run(process.execPath, ["scripts/sync-compatibility-set.mjs"], { cwd: candidateRoot });
  await run("pnpm", ["install", "--no-frozen-lockfile", "--ignore-scripts"], { cwd: candidateRoot });

  const candidateReleasePath = path.join(candidateRoot, "brightweb-release.json");
  const releaseRaw = await fs.readFile(candidateReleasePath);
  const release = JSON.parse(releaseRaw.toString("utf8"));
  const versions = sortObjectKeys({
    ...release.packages,
    "create-bw-app": JSON.parse(await fs.readFile(
      path.join(candidateRoot, "packages", "create-bw-app", "package.json"),
      "utf8",
    )).version,
  });
  await assertCandidateEdges(candidateRoot, versions);

  const tarballEntries = [];
  for (const packageName of [...PUBLIC_PACKAGE_NAMES].sort()) {
    const result = await run("pnpm", ["pack", "--pack-destination", tarballRoot], {
      cwd: packageDirectory(candidateRoot, packageName),
      quiet: true,
    });
    const tarballName = result.stdout.trim().split("\n").at(-1);
    if (!tarballName) throw new Error(`pnpm pack did not report a tarball for ${packageName}.`);
    const resolvedTarball = path.isAbsolute(tarballName) ? tarballName : path.join(tarballRoot, path.basename(tarballName));
    const filename = path.basename(resolvedTarball);
    if (!isSafeTarballFilename(filename)) {
      throw new Error(`Unsafe tarball filename produced for ${packageName}: ${filename}`);
    }
    const bytes = await fs.readFile(resolvedTarball);
    tarballEntries.push({
      packageName,
      version: versions[packageName],
      filename,
      path: resolvedTarball,
      size: bytes.length,
      sha256: sha256Hex(bytes),
    });
  }

  await assertPackedEdges(tarballEntries.map((entry) => entry.path), versions);

  if (releaseDestination) {
    await fs.writeFile(releaseDestination, releaseRaw);
  }

  return {
    versions,
    releaseSetSha256: sha256Hex(releaseRaw),
    tarballs: tarballEntries,
  };
}

/**
 * @param {{ outputDir: string; manifestShaFile?: string | null }} options
 */
export async function produceCandidateArtifact({ outputDir, manifestShaFile = null }) {
  const resolvedOutput = path.resolve(outputDir);
  if (resolvedOutput === path.parse(resolvedOutput).root || resolvedOutput === repoRoot) {
    throw new Error(`Refusing to overwrite protected directory: ${resolvedOutput}`);
  }
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "bw-packed-produce-"));
  try {
    await fs.rm(resolvedOutput, { recursive: true, force: true });
    const tarballRoot = path.join(resolvedOutput, "tarballs");
    const releasePath = path.join(resolvedOutput, "brightweb-release.json");
    const commit = await gitHeadCommit(repoRoot);
    const packed = await packCandidateInto({
      tempRoot,
      tarballRoot,
      releaseDestination: releasePath,
    });

    const manifest = {
      schemaVersion: 1,
      commit,
      versions: packed.versions,
      releaseSetSha256: packed.releaseSetSha256,
      tarballs: packed.tarballs.map(({ packageName, version, filename, size, sha256 }) => ({
        packageName,
        version,
        filename,
        size,
        sha256,
      })),
    };
    const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
    const manifestPath = path.join(resolvedOutput, "candidate-manifest.json");
    await fs.writeFile(manifestPath, manifestJson);
    const manifestSha256 = sha256Hex(Buffer.from(manifestJson, "utf8"));

    if (manifestShaFile) {
      await fs.mkdir(path.dirname(manifestShaFile), { recursive: true });
      await fs.writeFile(manifestShaFile, `${manifestSha256}\n`);
    }

    console.log(`Produced packed candidate artifact for ${packed.versions["create-bw-app"]} (${packed.tarballs.length} tarballs, manifest sha256 ${manifestSha256}).`);
    return { manifest, manifestSha256, outputDir: resolvedOutput };
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

async function assertRegularFile(filePath, label) {
  let stat;
  try {
    stat = await fs.lstat(filePath);
  } catch (error) {
    throw new Error(`${label} is missing or unreadable: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${label} must be a regular file (symlinks and directories are forbidden).`);
  }
  return stat;
}

/**
 * @param {{ candidateDir: string; expectedManifestSha256: string; expectedCommit?: string | null }} options
 */
export async function verifyCandidateArtifact({
  candidateDir,
  expectedManifestSha256,
  expectedCommit = null,
}) {
  if (typeof expectedManifestSha256 !== "string" || !SHA256_RE.test(expectedManifestSha256)) {
    throw new Error("Expected manifest SHA-256 must be a 64-character lowercase hex string.");
  }

  const resolvedDir = path.resolve(candidateDir);
  let rootStat;
  try {
    rootStat = await fs.lstat(resolvedDir);
  } catch (error) {
    throw new Error(`Candidate directory is missing: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error("Candidate directory must be a real directory (not a symlink).");
  }

  const rootEntries = (await fs.readdir(resolvedDir)).sort();
  if (
    rootEntries.length !== EXPECTED_CANDIDATE_ROOT_ENTRIES.length
    || rootEntries.some((entry, idx) => entry !== EXPECTED_CANDIDATE_ROOT_ENTRIES[idx])
  ) {
    throw new Error(`Candidate directory must contain only ${EXPECTED_CANDIDATE_ROOT_ENTRIES.join(", ")}; found ${rootEntries.join(", ") || "(empty)"}.`);
  }

  const manifestPath = path.join(resolvedDir, "candidate-manifest.json");
  await assertRegularFile(manifestPath, "candidate-manifest.json");
  const manifestBytes = await fs.readFile(manifestPath);
  const actualManifestSha256 = sha256Hex(manifestBytes);
  if (actualManifestSha256 !== expectedManifestSha256) {
    throw new Error(`candidate-manifest.json SHA-256 mismatch: expected ${expectedManifestSha256}, got ${actualManifestSha256}.`);
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8"));
  } catch (error) {
    throw new Error(`candidate-manifest.json is invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isPlainObject(manifest) || manifest.schemaVersion !== 1) {
    throw new Error("candidate-manifest.json must have schemaVersion: 1.");
  }

  const headCommit = expectedCommit ?? await gitHeadCommit(repoRoot);
  if (typeof manifest.commit !== "string" || manifest.commit !== headCommit) {
    throw new Error(`candidate-manifest.json commit mismatch: expected ${headCommit}, got ${String(manifest.commit)}.`);
  }

  if (typeof manifest.releaseSetSha256 !== "string" || !SHA256_RE.test(manifest.releaseSetSha256)) {
    throw new Error("candidate-manifest.json releaseSetSha256 must be a 64-character lowercase hex digest.");
  }

  if (!isPlainObject(manifest.versions)) {
    throw new Error("candidate-manifest.json versions must be an object.");
  }
  const expectedNames = [...PUBLIC_PACKAGE_NAMES].sort();
  const versionKeys = Object.keys(manifest.versions).sort();
  if (
    versionKeys.length !== expectedNames.length
    || versionKeys.some((name, idx) => name !== expectedNames[idx])
  ) {
    throw new Error("candidate-manifest.json versions must contain the exact 11 public BrightWeb packages.");
  }
  for (const name of expectedNames) {
    if (typeof manifest.versions[name] !== "string" || manifest.versions[name].length === 0) {
      throw new Error(`candidate-manifest.json version for ${name} must be a non-empty string.`);
    }
  }

  const releasePath = path.join(resolvedDir, "brightweb-release.json");
  await assertRegularFile(releasePath, "brightweb-release.json");
  const releaseBytes = await fs.readFile(releasePath);
  const actualReleaseSha256 = sha256Hex(releaseBytes);
  if (actualReleaseSha256 !== manifest.releaseSetSha256) {
    throw new Error(`brightweb-release.json SHA-256 mismatch: expected ${manifest.releaseSetSha256}, got ${actualReleaseSha256}.`);
  }
  let release;
  try {
    release = JSON.parse(releaseBytes.toString("utf8"));
  } catch (error) {
    throw new Error(`brightweb-release.json is invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isPlainObject(release) || !isPlainObject(release.packages)) {
    throw new Error("brightweb-release.json must contain a packages object.");
  }
  const releaseKeys = Object.keys(release.packages).sort();
  if (
    releaseKeys.length !== expectedNames.length
    || releaseKeys.some((name, idx) => name !== expectedNames[idx])
  ) {
    throw new Error("brightweb-release.json packages must match the exact 11 public BrightWeb packages.");
  }
  for (const name of expectedNames) {
    if (release.packages[name] !== manifest.versions[name]) {
      throw new Error(`brightweb-release.json version mismatch for ${name}: ${release.packages[name]} !== ${manifest.versions[name]}.`);
    }
  }

  const tarballsDir = path.join(resolvedDir, "tarballs");
  const tarballsDirStat = await fs.lstat(tarballsDir);
  if (tarballsDirStat.isSymbolicLink() || !tarballsDirStat.isDirectory()) {
    throw new Error("tarballs directory must be a real directory (not a symlink).");
  }

  if (!Array.isArray(manifest.tarballs) || manifest.tarballs.length !== PUBLIC_PACKAGE_NAMES.length) {
    throw new Error(`candidate-manifest.json tarballs must list exactly ${PUBLIC_PACKAGE_NAMES.length} entries.`);
  }

  const seenPackages = new Set();
  const seenFilenames = new Set();
  const tarballPaths = [];

  for (const entry of manifest.tarballs) {
    if (!isPlainObject(entry)) {
      throw new Error("Each tarball entry in candidate-manifest.json must be an object.");
    }
    const { packageName, version, filename, size, sha256 } = entry;
    if (typeof packageName !== "string" || !PUBLIC_PACKAGE_NAMES.includes(packageName)) {
      throw new Error(`Unexpected packageName in manifest tarballs: ${String(packageName)}.`);
    }
    if (seenPackages.has(packageName)) {
      throw new Error(`Duplicate packageName in manifest tarballs: ${packageName}.`);
    }
    seenPackages.add(packageName);

    if (version !== manifest.versions[packageName]) {
      throw new Error(`Tarball entry version mismatch for ${packageName}: ${String(version)} !== ${manifest.versions[packageName]}.`);
    }
    if (!isSafeTarballFilename(filename)) {
      throw new Error(`Unsafe tarball filename in manifest: ${String(filename)}.`);
    }
    if (seenFilenames.has(filename)) {
      throw new Error(`Duplicate tarball filename in manifest: ${filename}.`);
    }
    seenFilenames.add(filename);

    if (!Number.isInteger(size) || size <= 0) {
      throw new Error(`Invalid tarball size for ${packageName}: ${String(size)}.`);
    }
    if (typeof sha256 !== "string" || !SHA256_RE.test(sha256)) {
      throw new Error(`Invalid tarball sha256 for ${packageName}.`);
    }

    const tarballPath = path.join(tarballsDir, filename);
    const resolvedTarball = path.resolve(tarballPath);
    if (path.dirname(resolvedTarball) !== tarballsDir) {
      throw new Error(`Tarball path escapes tarballs directory: ${filename}.`);
    }
    const stat = await assertRegularFile(resolvedTarball, `tarballs/${filename}`);
    if (stat.size !== size) {
      throw new Error(`Tarball size mismatch for ${filename}: expected ${size}, got ${stat.size}.`);
    }
    const bytes = await fs.readFile(resolvedTarball);
    const actualSha = sha256Hex(bytes);
    if (actualSha !== sha256) {
      throw new Error(`Tarball SHA-256 mismatch for ${filename}: expected ${sha256}, got ${actualSha}.`);
    }
    const packedPkgResult = await run("tar", ["-xOf", resolvedTarball, "package/package.json"], { quiet: true });
    const packedPkg = JSON.parse(packedPkgResult.stdout);
    if (packedPkg.name !== packageName || packedPkg.version !== version) {
      throw new Error(`Tarball ${filename} declares ${packedPkg.name}@${packedPkg.version}, expected ${packageName}@${version}.`);
    }
    tarballPaths.push(resolvedTarball);
  }

  const actualTarballFiles = (await fs.readdir(tarballsDir)).sort();
  const expectedTarballFiles = [...seenFilenames].sort();
  if (
    actualTarballFiles.length !== expectedTarballFiles.length
    || actualTarballFiles.some((name, idx) => name !== expectedTarballFiles[idx])
  ) {
    throw new Error(`tarballs directory entries do not match manifest: expected ${expectedTarballFiles.join(", ")}, found ${actualTarballFiles.join(", ")}.`);
  }

  await assertPackedEdges(tarballPaths, manifest.versions);

  return {
    manifest,
    versions: manifest.versions,
    tarballPaths,
  };
}

async function verifyFreshFixture({ fixture, tempRoot, registryUrl, registryEnv, candidateStoreEnv, versions, pnpm11Bin }) {
  const outputRoot = path.join(tempRoot, "consumer");
  await fs.mkdir(outputRoot, { recursive: true });
  await run("npm", [
    "exec",
    "--yes",
    `--registry=${registryUrl}`,
    `--package=create-bw-app@${versions["create-bw-app"]}`,
    "--",
    "create-bw-app",
    "--name", fixture.name,
    "--template", fixture.template,
    "--modules", fixture.modules,
    "--package-manager", "pnpm",
    "--output-dir", outputRoot,
    "--no-install",
    "--yes",
  ], { env: registryEnv });

  const appRoot = path.join(outputRoot, fixture.name);
  await assertComponentNotices(appRoot);
  const generatedManifest = JSON.parse(await fs.readFile(path.join(appRoot, "package.json"), "utf8"));
  const expectedBuild = fixture.template === "site" ? "next build" : "next build --webpack";
  if (generatedManifest.scripts?.build !== expectedBuild) {
    throw new Error(`Packed create-bw-app generated an unexpected build script: ${generatedManifest.scripts?.build}`);
  }
  await fs.writeFile(path.join(appRoot, ".npmrc"), `registry=${registryUrl}\n`);
  const pnpmCandidateEnv = {
    ...candidateStoreEnv,
    npm_config_registry: registryUrl,
    pnpm_config_registry: registryUrl,
  };
  await run(pnpm11Bin, ["install"], { cwd: appRoot, env: pnpmCandidateEnv });
  await assertInstalledVersions(appRoot, versions);
  await run(pnpm11Bin, ["lint"], { cwd: appRoot, env: pnpmCandidateEnv });
  const buildResult = await run(pnpm11Bin, ["build"], {
    cwd: appRoot,
    env: pnpmCandidateEnv,
    quiet: true,
  });
  const buildOutput = `${buildResult.stdout}\n${buildResult.stderr}`;
  if (buildOutput.includes("Unsupported metadata")) {
    throw new Error(`Packed scaffold build emitted an unsupported metadata warning.\n${buildOutput}`);
  }

  console.log(`${fixture.name}: independently installed, version-verified, typechecked, and built.`);
}

async function verifyHistoricalUpgrade({
  tempRoot,
  registryUrl,
  registryEnv,
  historicalPublicStoreEnv,
  candidateStoreEnv,
  versions,
  layout,
  cliRoot,
  pnpm11Bin,
}) {
  const root = path.join(tempRoot, `historical-${layout}`);
  await fs.mkdir(root);
  const fixtureRoot = path.join(repoRoot, "tests/fixtures/published-upgrade");
  const archive = path.join(fixtureRoot, "create-bw-app-0.27.1.tgz");
  const provenance = JSON.parse(await fs.readFile(path.join(fixtureRoot, "provenance.json"), "utf8"));
  if (sha256Hex(await fs.readFile(archive)) !== provenance.fixtureSha256) {
    throw new Error("Historical consumer archive differs from recorded provenance");
  }
  await run("tar", ["-xzf", archive, "-C", root], { quiet: true });
  const appRoot = path.join(root, "historical-client");
  const manifestPath = path.join(appRoot, "package.json");
  const historical = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  await run(pnpm11Bin, ["install", "--frozen-lockfile", "--ignore-scripts"], {
    cwd: appRoot,
    quiet: true,
    env: {
      ...historicalPublicStoreEnv,
      npm_config_registry: "https://registry.npmjs.org/",
      pnpm_config_registry: "https://registry.npmjs.org/",
    },
  });
  await assertInstalledVersions(appRoot, historical.dependencies);
  let migrationsDir = path.join(appRoot, "supabase/migrations");
  if (layout === "parent") {
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ private: true }));
    await fs.writeFile(path.join(root, "pnpm-workspace.yaml"), "packages:\n  - historical-client\n");
    await fs.rename(path.join(appRoot, "supabase"), path.join(root, "supabase"));
    migrationsDir = path.join(root, "supabase/migrations");
  }
  const before = await migrationSnapshot(migrationsDir);
  const ownedPath = "app/(shell)/account/perfil/page.tsx";
  const skippedPath = "app/(shell)/account/projetos/loading.tsx";
  const customization = await fs.readFile(path.join(appRoot, ownedPath), "utf8");
  // Release-pinned overrides establish the old installed baseline; remove that
  // pin before exercising the real updater's candidate dependency resolution.
  delete historical.pnpm;
  const knownReleasePackages = [
    ...Object.entries(historical.dependencies).filter(([name]) => name.startsWith("@brightweblabs/")),
    ["create-bw-app", historical.devDependencies["create-bw-app"]],
    ...Object.entries(versions),
  ].map(([name, version]) => `${name}@${version}`);
  // The isolated registry has only candidate versions and publishes them now.
  // Exempt these exact previously verified/candidate packages from pnpm's age
  // recheck; keep age policy active for all other third-party dependencies.
  await fs.writeFile(path.join(appRoot, "pnpm-workspace.yaml"), JSON.stringify({
    allowBuilds: { sharp: false },
    minimumReleaseAgeExclude: [...new Set(knownReleasePackages)],
  }));
  historical.devDependencies["create-bw-app"] = versions["create-bw-app"];
  await fs.writeFile(manifestPath, `${JSON.stringify(historical, null, 2)}\n`);
  await fs.writeFile(path.join(appRoot, ".npmrc"), `registry=${registryUrl}\n`);
  const candidateUpgradeEnv = {
    ...registryEnv,
    ...candidateStoreEnv,
    // Switching stores rebuilds this disposable fixture's node_modules.
    // The upgrade has no terminal, even when verification runs locally.
    CI: "true",
    pnpm_config_registry: registryUrl,
  };
  const invoke = (args) => run(path.join(cliRoot, "node_modules/.bin/bw"), args, {
    cwd: appRoot,
    env: {
      ...candidateUpgradeEnv,
      PATH: `${path.join(cliRoot, "node_modules/.bin")}${path.delimiter}${process.env.PATH}`,
    },
    quiet: true,
  });
  const automated = layout === "automated";
  const resultPath = path.join(root, "upgrade-result.json");
  const releasePath = path.join(root, "release-set.json");
  const args = ["upgrade", "--install", "--package-manager", "pnpm"];
  if (automated) {
    await fs.writeFile(releasePath, JSON.stringify({ contractVersion: 1, packages: versions }));
    args.push("--release-set", releasePath, "--result-file", resultPath);
  } else {
    args.push("--refresh-starters");
  }
  await invoke(args);
  await assertComponentNotices(appRoot);
  if (automated) {
    const result = JSON.parse(await fs.readFile(resultPath, "utf8"));
    if (result.status !== "upgraded" || !result.review.required || !result.migrations.appended.length) {
      throw new Error("Historical release-set upgrade must append migrations and require review");
    }
    console.log(`Automated ${result.releaseId}: ${result.migrations.appended.length} migrations appended, ${result.migrations.deferred.length} deferred, human review required.`);
  }
  await assertInstalledVersions(appRoot, versions);
  const after = await migrationSnapshot(migrationsDir);
  for (const [name, content] of Object.entries(before)) {
    if (after[name] !== content) throw new Error(`${layout}: historical migration changed: ${name}`);
  }
  if (Object.keys(after).length <= Object.keys(before).length) throw new Error(`${layout}: prior release upgrade did not exercise a migration append`);
  if (await fs.readFile(path.join(appRoot, ownedPath), "utf8") !== customization) throw new Error(`${layout}: owned customization changed`);
  if (await fs.stat(path.join(appRoot, skippedPath)).catch(() => null)) throw new Error(`${layout}: skipped scaffold was recreated`);
  const upgradedManifest = JSON.parse(await fs.readFile(path.join(appRoot, ".brightweb/app-manifest.json"), "utf8"));
  if (upgradedManifest.scaffoldFiles[ownedPath]?.intent !== "owned" || upgradedManifest.scaffoldFiles[skippedPath]?.intent !== "skipped") {
    throw new Error(`${layout}: upgrade discarded customization ownership intent`);
  }
  await invoke(["doctor"]);
  const lockPath = path.join(appRoot, "pnpm-lock.yaml");
  const lock = await fs.readFile(lockPath, "utf8");
  const second = await invoke(args);
  await assertComponentNotices(appRoot);
  if (automated) {
    if (JSON.parse(await fs.readFile(resultPath, "utf8")).status !== "no-op") throw new Error("Release-set retry was not a no-op");
    if (await fs.readFile(lockPath, "utf8") !== lock) throw new Error("Release-set retry changed lockfile");
  }
  if (!second.stdout.includes("Applied 0 managed changes, removed 0 obsolete managed files, and added 0 new migrations.")) {
    throw new Error(`${layout}: second upgrade was not a no-op:\n${second.stdout}`);
  }
  if (JSON.stringify(await migrationSnapshot(migrationsDir)) !== JSON.stringify(after)) {
    throw new Error(`${layout}: retry changed migration history`);
  }
  await run(pnpm11Bin, ["lint"], { cwd: appRoot, env: candidateUpgradeEnv, quiet: true });
  await run(pnpm11Bin, ["build"], { cwd: appRoot, env: candidateUpgradeEnv, quiet: true });
  console.log(`Historical published 0.27.1 ${layout} migration layout: old install, candidate upgrade, customization preservation, doctor, second no-op, lint and build passed (${Object.keys(after).length - Object.keys(before).length} new migrations).`);
}

async function withPublishedLoopbackRegistry({ tempRoot, tarballs, versions }, callback) {
  const registryStorage = path.join(tempRoot, "registry-storage");
  const registryConfig = path.join(tempRoot, "verdaccio.yaml");
  const npmUserConfig = path.join(tempRoot, "npmrc");
  let registryProcess;

  try {
    const port = await availablePort();
    const registryUrl = `http://127.0.0.1:${port}`;
    await fs.writeFile(registryConfig, [
      `storage: ${registryStorage}`,
      "auth:",
      "  htpasswd:",
      `    file: ${path.join(tempRoot, "htpasswd")}`,
      "    max_users: 1000",
      "uplinks:",
      "  npmjs:",
      "    url: https://registry.npmjs.org/",
      "packages:",
      "  '@brightweblabs/*':",
      "    access: $all",
      "    publish: $authenticated",
      "  'create-bw-app':",
      "    access: $all",
      "    publish: $authenticated",
      "  '**':",
      "    access: $all",
      "    proxy: npmjs",
      "log: { type: stdout, format: pretty, level: warn }",
      "",
    ].join("\n"));
    registryProcess = spawn(
      path.join(repoRoot, "node_modules", ".bin", "verdaccio"),
      ["--config", registryConfig, "--listen", `127.0.0.1:${port}`],
      { stdio: "ignore" },
    );
    await waitForRegistry(registryUrl);

    const candidateStoreEnv = createIsolatedStoreEnv(tempRoot, "candidate");
    const historicalPublicStoreEnv = createIsolatedStoreEnv(tempRoot, "historical-public");
    const registryEnv = {
      ...candidateStoreEnv,
      npm_config_registry: registryUrl,
      npm_config_userconfig: npmUserConfig,
    };
    await registerRegistryUser(registryUrl, npmUserConfig);

    for (const tarball of tarballs) {
      await run("npm", ["publish", tarball, "--registry", registryUrl, "--ignore-scripts"], {
        quiet: true,
        env: registryEnv,
      });
    }

    // Install the candidate CLI and pinned pnpm 11 once so fresh consumers,
    // historical upgrades, and external drivers reuse the same binaries and
    // bw upgrade does not pick up an older consumer's local bw executable.
    const cliRoot = path.join(tempRoot, "candidate-cli");
    await run(
      "npm",
      ["install", "--prefix", cliRoot, "--ignore-scripts", "--no-audit", "--no-fund", `create-bw-app@${versions["create-bw-app"]}`, "pnpm@11.25.0"],
      { env: registryEnv, quiet: true },
    );
    const pnpm11Bin = path.join(cliRoot, "node_modules", ".bin", process.platform === "win32" ? "pnpm.cmd" : "pnpm");

    await callback({
      registryUrl,
      registryEnv,
      candidateStoreEnv,
      historicalPublicStoreEnv,
      cliRoot,
      pnpm11Bin,
    });
  } finally {
    registryProcess?.kill("SIGTERM");
  }
}

async function runShard({ shard, tempRoot, registryUrl, registryEnv, candidateStoreEnv, historicalPublicStoreEnv, versions, cliRoot, pnpm11Bin }) {
  if (shard === "platform" || shard === "core-site") {
    for (const fixture of FRESH_FIXTURES[shard]) {
      await verifyFreshFixture({
        fixture,
        tempRoot,
        registryUrl,
        registryEnv,
        candidateStoreEnv,
        versions,
        pnpm11Bin,
      });
    }
    return;
  }
  const layout = shard.replace(/^historical-/, "");
  await verifyHistoricalUpgrade({
    tempRoot,
    registryUrl,
    registryEnv,
    historicalPublicStoreEnv,
    candidateStoreEnv,
    versions,
    layout,
    cliRoot,
    pnpm11Bin,
  });
}

async function main() {
  const parsed = parseCliArgs(process.argv.slice(2));

  if (parsed.mode === "produce") {
    await produceCandidateArtifact({
      outputDir: parsed.outputDir,
      manifestShaFile: parsed.manifestShaFile,
    });
    return;
  }

  if (parsed.mode === "consume") {
    console.log(`Packed verification shard '${parsed.shard}': verifying candidate artifact before starting loopback registry.`);
    const verified = await verifyCandidateArtifact({
      candidateDir: parsed.candidateDir,
      expectedManifestSha256: parsed.manifestSha256,
    });
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), `bw-packed-shard-${parsed.shard}-`));
    try {
      await withPublishedLoopbackRegistry(
        { tempRoot, tarballs: verified.tarballPaths, versions: verified.versions },
        async (ctx) => {
          await runShard({ shard: parsed.shard, tempRoot, versions: verified.versions, ...ctx });
        },
      );
      console.log(`Packed shard '${parsed.shard}' for ${verified.versions["create-bw-app"]} passed from an isolated local registry with pnpm 11.`);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
    return;
  }

  const { externalOnly, historicalOnly, consumerDriver: driver } = parsed;
  console.log(`Packed verification scope: ${externalOnly ? "external consumer driver only; built-in checks omitted" : historicalOnly ? "historical upgrades only; fresh consumer checks omitted" : "fresh consumers and historical upgrades"}.`);
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "bw-packed-release-"));
  const tarballRoot = path.join(tempRoot, "tarballs");
  try {
    const packed = await packCandidateInto({ tempRoot, tarballRoot });
    const tarballs = packed.tarballs.map((entry) => entry.path);
    const { versions } = packed;

    await withPublishedLoopbackRegistry({ tempRoot, tarballs, versions }, async (ctx) => {
      const { registryUrl, registryEnv, candidateStoreEnv, historicalPublicStoreEnv, cliRoot, pnpm11Bin } = ctx;
      const freshFixtures = historicalOnly || externalOnly
        ? []
        : [...FRESH_FIXTURES.platform, ...FRESH_FIXTURES["core-site"]];
      for (const fixture of freshFixtures) {
        await verifyFreshFixture({
          fixture,
          tempRoot,
          registryUrl,
          registryEnv,
          candidateStoreEnv,
          versions,
          pnpm11Bin,
        });
      }

      for (const layout of (externalOnly ? [] : ["automated", "local", "parent"])) {
        await verifyHistoricalUpgrade({
          tempRoot,
          registryUrl,
          registryEnv,
          historicalPublicStoreEnv,
          candidateStoreEnv,
          versions,
          layout,
          cliRoot,
          pnpm11Bin,
        });
      }

      if (driver) {
        // The driver owns disposable consumer scenarios. It receives the same
        // packed bytes and live loopback registry as the canonical checks.
        const sessionPath = path.join(tempRoot, "consumer-session.json");
        const packedArtifacts = await Promise.all(
          tarballs.map(async (file) => ({ path: file, sha256: sha256Hex(await fs.readFile(file)) })),
        );
        await fs.writeFile(
          sessionPath,
          JSON.stringify({ contractVersion: 1, registryUrl, versions, cliRoot, packedArtifacts, installEnv: registryEnv }, null, 2),
        );
        await run(process.execPath, [driver, "--session", sessionPath], { env: registryEnv });
      }
      console.log(`${externalOnly ? "External consumer driver" : historicalOnly ? "Historical upgrade cohorts" : "Full packed release matrix"} for ${versions["create-bw-app"]} passed from an isolated local registry with pnpm 11.`);
    });
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
