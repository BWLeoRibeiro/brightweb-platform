import assert from "node:assert/strict";
import test from "node:test";

import {
  buildFailureDiagnostic,
  redactSensitiveText,
} from "./e2e/diagnostics.mjs";

test("redactSensitiveText scrubs JWTs, cookies, auth headers, magic links, postgres URLs, multiline secrets, and encoded query params", () => {
  // Construct synthetic test tokens at runtime so secret scanners never flag literal test fixtures.
  const b64url = (value: string) => Buffer.from(value, "utf8").toString("base64url");
  const jwt = [
    b64url(JSON.stringify({ alg: "HS256", typ: "JWT" })),
    b64url(JSON.stringify({ sub: "1234567890", role: "admin" })),
    b64url("synthetic-signature-bytes-for-redaction-test"),
  ].join(".");
  const secretKey = ["sb", "secret", "super_private_value_12345"].join("_");
  const publishableKey = ["sb", "publishable", "local_value_67890"].join("_");
  const githubPat = ["github", "pat", "11ABCDEF1234567890", "secretvalue"].join("_");
  const cookieValue = "sb-localhost-auth-token=base64-secret-session-cookie; Path=/; HttpOnly";
  const pgPassword = "pg_super_secret_pw_999";
  const magicHash = "magic_hash_secret_987654";
  const oauthCode = "oauth_code_secret_654321";
  const refreshTok = "refresh_secret_112233";
  const encodedTok = "encoded_secret_445566";
  const multilineSecret = "LINE_ONE_SECRET\nLINE_TWO_SECRET";

  const raw = [
    `Authorization: Bearer ${jwt}`,
    `Cookie: ${cookieValue}`,
    `Set-Cookie: ${cookieValue}`,
    `  continued-cookie-segment=very_secret_folded`,
    `Database: postgresql://postgres:${pgPassword}@db.internal.example:5432/postgres?sslmode=require`,
    `Link: https://app.example.test/auth/callback?token_hash=${magicHash}&type=magiclink&code=${oauthCode}#access_token=${jwt}&refresh_token=${refreshTok}`,
    `Encoded: %3Ftoken_hash%3D${encodedTok}%26code%3D${oauthCode}`,
    `Env: SUPABASE_SECRET_DEFAULT_KEY=${secretKey} NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY=${publishableKey}`,
    `PrivateKey: secret="${multilineSecret}"`,
    `Token: ${githubPat}`,
  ].join("\n");

  const scrubbed = redactSensitiveText(raw);

  for (const forbidden of [
    jwt,
    secretKey,
    publishableKey,
    "base64-secret-session-cookie",
    "very_secret_folded",
    pgPassword,
    "db.internal.example",
    magicHash,
    oauthCode,
    refreshTok,
    encodedTok,
    "LINE_ONE_SECRET",
    "LINE_TWO_SECRET",
    githubPat,
  ]) {
    assert.equal(scrubbed.includes(forbidden), false, `Expected redacted output to omit ${forbidden}\nOutput:\n${scrubbed}`);
  }

  assert.match(scrubbed, /https:\/\/app\.example\.test\/auth\/callback\?\[redacted\]/);
  assert.match(scrubbed, /\[redacted-postgres-url\]/);
});

test("buildFailureDiagnostic accepts allowlisted structured fields and normalizes defaults", () => {
  const diagnostic = buildFailureDiagnostic({
    mode: "consumer",
    failedStage: "client tasks browser workflow",
    failureCategory: "browser",
    assertionId: "client-task-publish",
    httpStatus: 500,
    httpMethod: "POST",
    routePattern: "/api/projects/client-tasks",
    errorCounts: { consoleErrors: 1, failedRequests: 2 },
    timings: [{ label: "next build", seconds: 12.3456 }],
  });

  assert.deepEqual(diagnostic, {
    schemaVersion: 1,
    mode: "consumer",
    failedStage: "client tasks browser workflow",
    failureCategory: "browser",
    assertionId: "client-task-publish",
    httpStatus: 500,
    httpMethod: "POST",
    routePattern: "/api/projects/client-tasks",
    errorCounts: {
      consoleErrors: 1,
      pageErrors: 0,
      failedRequests: 2,
      unhandledStubRoutes: 0,
    },
    timings: [{ label: "next build", seconds: 12.346 }],
  });
});

test("buildFailureDiagnostic strictly rejects disallowed fields, raw URLs, HTML, and malformed values", () => {
  const validBase = {
    mode: "runtime-smoke",
    failedStage: "authenticated page renders",
    failureCategory: "assertion",
  };

  for (const disallowedField of [
    { rawConsole: "error text" },
    { html: "<html>secret</html>" },
    { dom: "<div>secret</div>" },
    { screenshot: "base64..." },
    { responseBody: "{\"token\":\"abc\"}" },
    { headers: { cookie: "a=b" } },
    { env: { SECRET: "1" } },
    { url: "https://example.test/login?token=1" },
  ]) {
    assert.throws(
      () => buildFailureDiagnostic({ ...validBase, ...disallowedField } as any),
      /disallowed field/,
    );
  }

  for (const badRoute of [
    "https://localhost:3000/login",
    "/auth/callback?token_hash=secret",
    "/dashboard#access_token=abc",
    "/api/../secrets",
    "relative/path",
  ]) {
    assert.throws(
      () => buildFailureDiagnostic({ ...validBase, routePattern: badRoute }),
      /routePattern/,
      `Expected routePattern rejection for ${badRoute}`,
    );
  }

  assert.throws(() => buildFailureDiagnostic({ ...validBase, mode: "other" }), /Invalid diagnostic mode/);
  assert.throws(() => buildFailureDiagnostic({ ...validBase, failureCategory: "raw" }), /Invalid diagnostic failureCategory/);
  assert.throws(() => buildFailureDiagnostic({ ...validBase, httpStatus: 999 }), /httpStatus/);
  assert.throws(() => buildFailureDiagnostic({ ...validBase, httpMethod: "TRACE" }), /httpMethod/);
  assert.throws(() => buildFailureDiagnostic({ ...validBase, errorCounts: { rawLog: 1 } as any }), /disallowed field/);
  assert.throws(() => buildFailureDiagnostic({ ...validBase, errorCounts: { consoleErrors: -1 } }), /non-negative integer/);
  assert.throws(() => buildFailureDiagnostic({ ...validBase, timings: [{ label: "ok", seconds: -1 }] }), /non-negative number/);
  assert.throws(() => buildFailureDiagnostic({ ...validBase, timings: [{ label: "ok", seconds: 1, extra: "nope" } as any] }), /disallowed keys/);
});
