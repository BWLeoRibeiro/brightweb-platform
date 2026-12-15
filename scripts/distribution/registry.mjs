// Client distribution registry: validation, defaults and loading.
// The registry decides which repositories receive automated upgrade dispatches,
// so every field is validated strictly and unknown keys are rejected.
import fs from "node:fs/promises";

export const CLIENT_KINDS = ["platform-app", "standalone-site"];
export const CLIENT_RINGS = ["canary", "stable"];
export const SUPPORTED_KINDS = ["platform-app"];
export const CLIENT_DEFAULTS = Object.freeze({ workflow: "bw-upgrade.yml", ref: "main", appDirectory: ".", autoMerge: false });

const TOP_KEYS = new Set(["schemaVersion", "owner", "clients"]);
const CLIENT_KEYS = new Set(["id", "repository", "kind", "ring", "batch", "enabled", "workflow", "ref", "appDirectory", "autoMerge", "notes"]);
// At most 63 characters: the id becomes part of a branch name and a run name.
const ID_RE = /^(?=.{1,63}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
const OWNER_RE = /^[A-Za-z0-9-]+$/;
export const REPOSITORY_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
export const WORKFLOW_RE = /^[A-Za-z0-9._-]+\.ya?ml$/;
const REF_RE = /^[A-Za-z0-9._/-]+$/;
const PATH_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function isValidRef(ref) {
  // Branch names only; reject traversal-like or option-like values.
  return typeof ref === "string" && REF_RE.test(ref) && !ref.includes("..") && !ref.startsWith("-") &&
    !ref.startsWith("/") && !ref.endsWith("/") && !ref.includes("//") && !ref.endsWith(".lock");
}

export function isValidAppDirectory(dir) {
  // Relative POSIX path inside the client repo: no absolute paths, no "..", no backslashes.
  if (typeof dir !== "string" || dir === "" || dir.startsWith("/")) return false;
  if (dir === ".") return true;
  return dir.split("/").every((segment) => PATH_SEGMENT_RE.test(segment) && segment !== ".." && segment !== ".");
}

export function isSupportedClient(client) {
  return SUPPORTED_KINDS.includes(client.kind);
}

function validateClient(client, index, owner, errors) {
  const at = `clients[${index}]${isPlainObject(client) && typeof client.id === "string" ? ` (${client.id})` : ""}`;
  if (!isPlainObject(client)) {
    errors.push(`${at}: must be an object`);
    return;
  }
  for (const key of Object.keys(client)) if (!CLIENT_KEYS.has(key)) errors.push(`${at}: unknown key "${key}"`);
  if (typeof client.id !== "string" || !ID_RE.test(client.id)) errors.push(`${at}: id must be kebab-case`);
  if (typeof client.repository !== "string" || !REPOSITORY_RE.test(client.repository)) {
    errors.push(`${at}: repository must be "owner/name"`);
  } else if (owner && client.repository.split("/")[0].toLowerCase() !== owner.toLowerCase()) {
    errors.push(`${at}: repository owner must equal registry owner "${owner}" (single GitHub App installation)`);
  }
  if (!CLIENT_KINDS.includes(client.kind)) errors.push(`${at}: kind must be one of ${CLIENT_KINDS.join(", ")}`);
  if (!CLIENT_RINGS.includes(client.ring)) errors.push(`${at}: ring must be one of ${CLIENT_RINGS.join(", ")}`);
  if (client.ring === "stable" && !(Number.isInteger(client.batch) && client.batch >= 1)) {
    errors.push(`${at}: stable clients need an integer batch >= 1`);
  }
  if (client.ring === "canary" && client.batch !== undefined) errors.push(`${at}: canary clients must not set batch`);
  if (typeof client.enabled !== "boolean") errors.push(`${at}: enabled must be a boolean`);
  if (client.workflow !== undefined && (typeof client.workflow !== "string" || !WORKFLOW_RE.test(client.workflow))) {
    errors.push(`${at}: workflow must be a workflow file name like "bw-upgrade.yml"`);
  }
  if (client.ref !== undefined && !isValidRef(client.ref)) errors.push(`${at}: ref must be a branch name`);
  if (client.appDirectory !== undefined && !isValidAppDirectory(client.appDirectory)) {
    errors.push(`${at}: appDirectory must be a relative POSIX path without ".."`);
  }
  if (client.autoMerge !== undefined && typeof client.autoMerge !== "boolean") errors.push(`${at}: autoMerge must be a boolean`);
  if (client.kind === "standalone-site" && client.autoMerge === true) errors.push(`${at}: autoMerge is not allowed for standalone-site`);
  if (client.notes !== undefined && typeof client.notes !== "string") errors.push(`${at}: notes must be a string`);
}

/** @returns {string[]} validation errors (empty when valid) */
export function validateRegistry(obj) {
  const errors = [];
  if (!isPlainObject(obj)) return ["registry must be a JSON object"];
  for (const key of Object.keys(obj)) if (!TOP_KEYS.has(key)) errors.push(`unknown top-level key "${key}"`);
  if (obj.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  if (typeof obj.owner !== "string") errors.push("owner must be a string");
  if (!Array.isArray(obj.clients)) {
    errors.push("clients must be an array");
    return errors;
  }
  const owner = typeof obj.owner === "string" ? obj.owner : "";
  if (obj.clients.length > 0 && !owner) errors.push("owner is required when clients are enrolled");
  if (owner && !OWNER_RE.test(owner)) errors.push("owner must be a GitHub account name");

  const ids = new Set();
  const repositories = new Set();
  obj.clients.forEach((client, index) => {
    validateClient(client, index, owner, errors);
    if (!isPlainObject(client)) return;
    if (typeof client.id === "string") {
      if (ids.has(client.id)) errors.push(`duplicate client id "${client.id}"`);
      ids.add(client.id);
    }
    if (typeof client.repository === "string") {
      const repo = client.repository.toLowerCase();
      if (repositories.has(repo)) errors.push(`duplicate repository "${client.repository}"`);
      repositories.add(repo);
    }
  });

  const active = obj.clients.filter((c) => isPlainObject(c) && c.enabled === true && isSupportedClient(c));
  if (active.some((c) => c.ring === "stable") && !active.some((c) => c.ring === "canary")) {
    errors.push("at least one enabled platform-app canary is required when enabled stable clients exist");
  }
  return errors;
}

/** Returns a copy of the registry with client defaults applied. Throws when invalid. */
export function normalizeRegistry(obj) {
  const errors = validateRegistry(obj);
  if (errors.length > 0) throw new Error(`Invalid distribution registry:\n- ${errors.join("\n- ")}`);
  return {
    schemaVersion: 1,
    owner: obj.owner,
    clients: obj.clients.map((client) => ({ ...CLIENT_DEFAULTS, ...client })),
  };
}

export async function loadRegistry(path) {
  const raw = await fs.readFile(path, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Distribution registry ${path} is not valid JSON: ${error.message}`);
  }
  return normalizeRegistry(parsed);
}
