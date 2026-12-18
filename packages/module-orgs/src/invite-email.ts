import "server-only";

import {
  getTransactionalSender,
  resendApiRequest,
  ResendConfigError,
} from "@brightweblabs/infra/server";
import { getAuthBaseUrl } from "@brightweblabs/core-auth/shared";
import {
  buildInvitationEmail,
  emailBrandNameFromSender,
  transactionalEmailPaletteFromEnv,
} from "@brightweblabs/ui/email/invitation";
import type { OrganizationMemberRole } from "./data";

type SendOrganizationInviteEmailParams = {
  invitationId: string;
  organizationName: string;
  invitedEmail: string;
  role: OrganizationMemberRole;
  expiresAt?: string;
};

/** Everything an organization invitation email needs, worked out by the module. */
export type OrganizationInviteEmailContext = SendOrganizationInviteEmailParams & {
  /** The link that accepts the invitation. */
  acceptUrl: string;
  /** "Administrador" or "Membro". */
  roleLabel: string;
  brandName: string;
  logoUrl: string | null;
  /** The expiry date written out in pt-PT, or null when there is none. */
  expiresLabel: string | null;
};

export type OrganizationInviteEmailMessage = {
  subject: string;
  html: string;
  text: string;
};

export type OrganizationInviteEmailRenderer = (
  context: OrganizationInviteEmailContext,
) => OrganizationInviteEmailMessage | Promise<OrganizationInviteEmailMessage>;

const RENDERER_KEY = Symbol.for("@brightweblabs/module-orgs/invite-email-renderer");
type RendererStore = { [RENDERER_KEY]?: OrganizationInviteEmailRenderer };

/**
 * Lets an app send its own organization invitation email. Pass null to go back to the default.
 * Kept on globalThis so every bundled copy of this module sees the same choice.
 */
export function configureOrganizationInviteEmail(renderer: OrganizationInviteEmailRenderer | null): void {
  const store = globalThis as RendererStore;
  if (renderer) store[RENDERER_KEY] = renderer;
  else delete store[RENDERER_KEY];
}

function buildSignupUrl(invitationId: string): string {
  return new URL(`invite/${invitationId}`, `${getAuthBaseUrl()}/`).toString();
}

/** The default BrightWeb organization invitation email. */
export function buildDefaultOrganizationInviteEmail(
  context: OrganizationInviteEmailContext,
): OrganizationInviteEmailMessage {
  const { brandName } = context;
  const email = buildInvitationEmail({
    brandName,
    logoUrl: context.logoUrl,
    logoAlt: brandName,
    preheader: `Foi convidado para ser membro de ${context.organizationName}.`,
    eyebrow: "Convite para uma organização",
    title: `Convite para ${context.organizationName}`,
    introduction: `Aceite o convite para se tornar membro de ${context.organizationName} no ${brandName}. Terá acesso aos projetos partilhados com todos os membros da organização; nos restantes projetos, o acesso é definido individualmente.`,
    details: [
      { label: "Organização", value: context.organizationName },
      { label: "Função na organização", value: context.roleLabel },
    ],
    actionLabel: "Aceitar convite",
    actionUrl: context.acceptUrl,
    expiresLabel: context.expiresLabel,
    recipientEmail: context.invitedEmail,
    palette: transactionalEmailPaletteFromEnv(process.env),
  });
  return { subject: `${brandName}: convite para ${context.organizationName}`, html: email.html, text: email.text };
}

export async function sendOrganizationInviteEmail(
  params: SendOrganizationInviteEmailParams,
): Promise<boolean> {
  try {
    const sender = getTransactionalSender();
    const brandName = process.env.EMAIL_BRAND_NAME?.trim() || emailBrandNameFromSender(sender);
    const logoPath = process.env.EMAIL_BRAND_LOGO_URL?.trim();
    const expiryDate = params.expiresAt ? new Date(params.expiresAt) : null;
    const context: OrganizationInviteEmailContext = {
      ...params,
      acceptUrl: buildSignupUrl(params.invitationId),
      roleLabel: params.role === "admin" ? "Administrador" : "Membro",
      brandName,
      logoUrl: logoPath ? new URL(logoPath, `${getAuthBaseUrl()}/`).toString() : null,
      expiresLabel: expiryDate && !Number.isNaN(expiryDate.getTime())
        ? new Intl.DateTimeFormat("pt-PT", { dateStyle: "long" }).format(expiryDate)
        : null,
    };
    const render = (globalThis as RendererStore)[RENDERER_KEY] ?? buildDefaultOrganizationInviteEmail;
    const email = await render(context);

    await resendApiRequest<{ id?: string }>("/emails", {
      method: "POST",
      body: JSON.stringify({
        from: sender,
        to: [params.invitedEmail],
        subject: email.subject,
        html: email.html,
        text: email.text,
        tags: [
          { name: "flow", value: "organization_invite" },
          { name: "org_role", value: params.role },
        ],
      }),
    });

    return true;
  } catch (error) {
    if (!(error instanceof ResendConfigError)) {
      console.error("Organization invite email failed", {
        invitationId: params.invitationId,
        invitedEmail: params.invitedEmail,
        error,
      });
    }
    return false;
  }
}
