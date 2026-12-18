import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

process.env.NEXT_PUBLIC_APP_URL = "https://portal.example.com";
process.env.RESEND_API_KEY = "test-key";
process.env.RESEND_FROM_TRANSACTIONAL = '"Example Portal" <no-reply@example.com>';
process.env.EMAIL_BRAND_LOGO_URL = "/brand/logo.png";
delete process.env.EMAIL_BRAND_NAME;

const sent: Array<Record<string, unknown>> = [];
globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
  sent.push(JSON.parse(String(init?.body)));
  return new Response(JSON.stringify({ id: "test" }), { status: 200 });
}) as typeof fetch;

const orgs = await import("../packages/module-orgs/src/invite-email.ts");
const admin = await import("../packages/module-admin/src/invite-email.ts");

async function sendAll() {
  sent.length = 0;
  await orgs.sendOrganizationInviteEmail({ invitationId: "inv-org-1", organizationName: "Acme & Filhos", invitedEmail: "ana@example.com", role: "admin", expiresAt: "2027-01-15T12:00:00.000Z" });
  await orgs.sendOrganizationInviteEmail({ invitationId: "inv-org-2", organizationName: "Beta", invitedEmail: "rui@example.com", role: "member" });
  await admin.sendAdminUserInviteEmail({ invitationId: "inv-adm-1", invitedEmail: "eva@example.com", role: "client", expiresAt: "2027-01-15T12:00:00.000Z" });
  await admin.sendAdminUserInviteEmail({ invitationId: "inv-adm-2", invitedEmail: "joao@example.com", role: "staff" });
  return structuredClone(sent);
}

test("default invitation emails are byte-identical to the release before the renderer hook", async () => {
  orgs.configureOrganizationInviteEmail(null);
  admin.configureAdminUserInviteEmail(null);
  // Captured from module-orgs 0.7.7 and module-admin 0.9.11, before the hook existed.
  const golden = JSON.parse(await readFile(new URL("./fixtures/invite-email/default-sends.json", import.meta.url), "utf8"));
  assert.deepEqual(await sendAll(), golden);
});

test("an app renderer replaces subject, html and text and gets the worked-out context", async () => {
  const seen: unknown[] = [];
  orgs.configureOrganizationInviteEmail((context) => {
    seen.push(context);
    return { subject: `Org ${context.organizationName}`, html: `<p>${context.acceptUrl}</p>`, text: context.roleLabel };
  });
  admin.configureAdminUserInviteEmail(async (context) => {
    seen.push(context);
    return { subject: "Portal", html: `<p>${context.acceptUrl}</p>`, text: context.expiresLabel ?? "none" };
  });
  try {
    const [org, , adm, staff] = await sendAll();
    assert.equal(org.subject, "Org Acme & Filhos");
    assert.equal(org.html, "<p>https://portal.example.com/invite/inv-org-1</p>");
    assert.equal(org.text, "Administrador");
    assert.deepEqual(org.to, ["ana@example.com"]);
    assert.equal(org.from, '"Example Portal" <no-reply@example.com>');
    assert.deepEqual(org.tags, [{ name: "flow", value: "organization_invite" }, { name: "org_role", value: "admin" }]);
    assert.equal(adm.html, "<p>https://portal.example.com/admin-invite/inv-adm-1</p>");
    assert.equal(adm.text, "15 de janeiro de 2027");
    assert.equal(staff.text, "none");
    assert.deepEqual(seen[0], {
      invitationId: "inv-org-1",
      organizationName: "Acme & Filhos",
      invitedEmail: "ana@example.com",
      role: "admin",
      expiresAt: "2027-01-15T12:00:00.000Z",
      acceptUrl: "https://portal.example.com/invite/inv-org-1",
      roleLabel: "Administrador",
      brandName: "Example Portal",
      logoUrl: "https://portal.example.com/brand/logo.png",
      expiresLabel: "15 de janeiro de 2027",
    });
  } finally {
    orgs.configureOrganizationInviteEmail(null);
    admin.configureAdminUserInviteEmail(null);
  }
});

test("a renderer that throws reports a failed delivery instead of sending", async () => {
  orgs.configureOrganizationInviteEmail(() => {
    throw new Error("template broke");
  });
  const originalError = console.error;
  console.error = () => {};
  try {
    sent.length = 0;
    const delivered = await orgs.sendOrganizationInviteEmail({ invitationId: "x", organizationName: "X", invitedEmail: "x@example.com", role: "member" });
    assert.equal(delivered, false);
    assert.equal(sent.length, 0);
  } finally {
    console.error = originalError;
    orgs.configureOrganizationInviteEmail(null);
  }
});

test("clearing the renderer goes back to the default", async () => {
  orgs.configureOrganizationInviteEmail(() => ({ subject: "custom", html: "", text: "" }));
  orgs.configureOrganizationInviteEmail(null);
  const [org] = await sendAll();
  assert.equal(org.subject, "Example Portal: convite para Acme & Filhos");
});
