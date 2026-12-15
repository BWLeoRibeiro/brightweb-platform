// Safe, allowlisted failure diagnostics and sensitive-text redaction for E2E runs.
// Never persists raw console text, HTML, DOM snapshots, screenshots, response
// bodies, headers, env files, or raw URLs with query strings.

import fs from "node:fs/promises";
import path from "node:path";

const ALLOWED_MODES = new Set(["runtime-smoke", "consumer"]);
const ALLOWED_CATEGORIES = new Set([
  "setup",
  "build",
  "startup",
  "auth",
  "http",
  "browser",
  "assertion",
  "backend",
  "timeout",
  "unknown",
]);
const ALLOWED_HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const ALLOWED_TOP_LEVEL_KEYS = new Set([
  "mode",
  "failedStage",
  "failureCategory",
  "assertionId",
  "httpStatus",
  "httpMethod",
  "routePattern",
  "errorCounts",
  "timings",
]);
const ALLOWED_ERROR_COUNT_KEYS = new Set([
  "consoleErrors",
  "pageErrors",
  "failedRequests",
  "unhandledStubRoutes",
]);
const STAGE_LABEL_RE = /^[a-zA-Z0-9._:/ -]{1,80}$/;
const ASSERTION_ID_RE = /^[a-zA-Z0-9._:-]{1,80}$/;
const ROUTE_PATTERN_RE = /^\/[a-zA-Z0-9._/:[\]-]{0,120}$/;

export function redactSensitiveText(input) {
  let text = String(input ?? "");

  // 1. Postgres connection strings (with or without credentials/query params).
  text = text.replace(/\bpostgres(?:ql)?:\/\/[^\s"'<>]+/gi, "[redacted-postgres-url]");

  // 2. HTTP(S)/WS(S) URLs: strip query strings, fragments, and embedded userinfo FIRST
  //    so embedded tokens/JWTs inside URLs cannot split the URL match.
  text = text.replace(/\b(?:https?|wss?):\/\/[^\s"'<>)]+/gi, (rawUrl) => {
    try {
      const parsed = new URL(rawUrl);
      const hasSensitiveParts = Boolean(parsed.username || parsed.password || parsed.search || parsed.hash);
      const origin = `${parsed.protocol}//${parsed.host}`;
      return hasSensitiveParts ? `${origin}${parsed.pathname}?[redacted]` : `${origin}${parsed.pathname}`;
    } catch {
      return "[redacted-url]";
    }
  });

  // 3. Bearer / Basic auth tokens and JWTs (including URL-encoded dots).
  text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]");
  text = text.replace(/\beyJ[A-Za-z0-9_-]{4,}(?:\.|%2e)[A-Za-z0-9_-]{4,}(?:(?:\.|%2e)[A-Za-z0-9_-]*)?/gi, "[redacted-jwt]");

  // 4. Recognizable provider/platform tokens and keys.
  text = text.replace(/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]+/g, "[redacted-key]");
  text = text.replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|re_[A-Za-z0-9_]+|whsec_[A-Za-z0-9_]+)\b/g, "[redacted-token]");

  // 5. Sensitive HTTP headers (entire header line value, including folded multiline continuations).
  text = text.replace(
    /^([ \t]*(?:set-cookie|cookie|authorization|proxy-authorization|x-api-key|apikey)[ \t]*:[ \t]*)(?:[^\r\n]*(?:\r?\n[ \t]+[^\r\n]*)*)/gim,
    "$1[redacted]",
  );
  // Inline header mentions (e.g. `Cookie: a=b; c=d` or `"set-cookie": "..."`).
  text = text.replace(
    /((?:"|')?(?:set-cookie|cookie|authorization|proxy-authorization|x-api-key|apikey)(?:"|')?\s*[:=]\s*)(?:"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|[^\r\n;,}]+)/gi,
    "$1[redacted]",
  );

  // 6. URL-encoded or plain magic-link / auth query parameters (including standalone fragments).
  text = text.replace(
    /((?:[?&#]|%3f|%26)(?:token_hash|access_token|refresh_token|code|token|apikey|api_key|key|secret|password)(?:=|%3d))(?:[^&\s"'<>#]|%(?!26|23))+/gi,
    "$1[redacted]",
  );
  text = text.replace(
    /\b((?:token_hash|access_token|refresh_token|code|id_token)(?:=|%3d))(?:[^&\s"'<>#,;]|%(?!26|23))+/gi,
    "$1[redacted]",
  );

  // 7. Generic key/token/password/secret assignments:
  //    First scrub quoted (including multiline) values, then unquoted values.
  text = text.replace(
    /(\b[A-Za-z0-9_.-]*(?:key|token|password|passwd|secret|signature|credential)[A-Za-z0-9_.-]*(?:"|')?\s*(?::|=|%3d)\s*)(?:"[\s\S]*?"|'[\s\S]*?')/gi,
    "$1[redacted]",
  );
  text = text.replace(
    /(\b[A-Za-z0-9_.-]*(?:key|token|password|passwd|secret|signature|credential)[A-Za-z0-9_.-]*(?:"|')?\s*(?::|=|%3d)\s*)(?!\[redacted(?:-[a-z-]+)?\])[^\s"'<>`,;}{[\]]+/gi,
    "$1[redacted]",
  );

  return text;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertNonNegativeInt(value, field) {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Diagnostic field '${field}' must be a non-negative integer.`);
  }
  return value;
}

function assertAllowedRoutePattern(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || !ROUTE_PATTERN_RE.test(value)) {
    throw new Error("Diagnostic field 'routePattern' must be null or a safe relative path without query/origin.");
  }
  if (value.includes("..") || value.includes("://") || value.includes("?") || value.includes("#") || value.includes("=")) {
    throw new Error("Diagnostic field 'routePattern' contains forbidden URL or query tokens.");
  }
  return value;
}

export function buildFailureDiagnostic(input) {
  if (!isPlainObject(input)) {
    throw new Error("Diagnostic payload must be a plain object.");
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
      throw new Error(`Diagnostic payload contains disallowed field '${key}'.`);
    }
  }

  const {
    mode,
    failedStage,
    failureCategory,
    assertionId = null,
    httpStatus = null,
    httpMethod = null,
    routePattern = null,
    errorCounts = {},
    timings = [],
  } = input;

  if (!ALLOWED_MODES.has(mode)) {
    throw new Error(`Invalid diagnostic mode '${String(mode)}'.`);
  }
  if (typeof failedStage !== "string" || !STAGE_LABEL_RE.test(failedStage)) {
    throw new Error("Diagnostic field 'failedStage' must be a short allowlisted stage label.");
  }
  if (!ALLOWED_CATEGORIES.has(failureCategory)) {
    throw new Error(`Invalid diagnostic failureCategory '${String(failureCategory)}'.`);
  }
  if (assertionId !== null && (typeof assertionId !== "string" || !ASSERTION_ID_RE.test(assertionId))) {
    throw new Error("Diagnostic field 'assertionId' must be null or a short identifier.");
  }
  if (httpStatus !== null && (!Number.isInteger(httpStatus) || httpStatus < 100 || httpStatus > 599)) {
    throw new Error("Diagnostic field 'httpStatus' must be null or a valid HTTP status integer (100-599).");
  }
  if (httpMethod !== null && !ALLOWED_HTTP_METHODS.has(httpMethod)) {
    throw new Error(`Invalid diagnostic httpMethod '${String(httpMethod)}'.`);
  }

  const safeRoute = assertAllowedRoutePattern(routePattern);

  if (!isPlainObject(errorCounts)) {
    throw new Error("Diagnostic field 'errorCounts' must be a plain object.");
  }
  for (const key of Object.keys(errorCounts)) {
    if (!ALLOWED_ERROR_COUNT_KEYS.has(key)) {
      throw new Error(`Diagnostic errorCounts contains disallowed field '${key}'.`);
    }
  }
  const normalizedErrorCounts = {
    consoleErrors: assertNonNegativeInt(errorCounts.consoleErrors ?? 0, "errorCounts.consoleErrors"),
    pageErrors: assertNonNegativeInt(errorCounts.pageErrors ?? 0, "errorCounts.pageErrors"),
    failedRequests: assertNonNegativeInt(errorCounts.failedRequests ?? 0, "errorCounts.failedRequests"),
    unhandledStubRoutes: assertNonNegativeInt(errorCounts.unhandledStubRoutes ?? 0, "errorCounts.unhandledStubRoutes"),
  };

  if (!Array.isArray(timings)) {
    throw new Error("Diagnostic field 'timings' must be an array.");
  }
  const normalizedTimings = timings.map((entry, idx) => {
    if (!isPlainObject(entry)) {
      throw new Error(`Diagnostic timings[${idx}] must be an object.`);
    }
    const keys = Object.keys(entry);
    if (keys.some((key) => key !== "label" && key !== "seconds")) {
      throw new Error(`Diagnostic timings[${idx}] contains disallowed keys.`);
    }
    if (typeof entry.label !== "string" || !STAGE_LABEL_RE.test(entry.label)) {
      throw new Error(`Diagnostic timings[${idx}].label is invalid.`);
    }
    if (typeof entry.seconds !== "number" || !Number.isFinite(entry.seconds) || entry.seconds < 0) {
      throw new Error(`Diagnostic timings[${idx}].seconds must be a finite non-negative number.`);
    }
    return {
      label: entry.label,
      seconds: Math.round(entry.seconds * 1_000) / 1_000,
    };
  });

  return {
    schemaVersion: 1,
    mode,
    failedStage,
    failureCategory,
    assertionId,
    httpStatus,
    httpMethod,
    routePattern: safeRoute,
    errorCounts: normalizedErrorCounts,
    timings: normalizedTimings,
  };
}

export async function writeFailureDiagnostic(filePath, input) {
  const validated = buildFailureDiagnostic(input);
  const resolved = path.resolve(filePath);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  await fs.writeFile(resolved, `${JSON.stringify(validated, null, 2)}\n`, "utf8");
  return validated;
}
