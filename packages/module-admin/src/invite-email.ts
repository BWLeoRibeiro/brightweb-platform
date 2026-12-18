import "server-only";

import { getAuthBaseUrl } from "@brightweblabs/core-auth/shared";
import {
  getTransactionalSender,
  resendApiRequest,
  ResendConfigError,
} from "@brightweblabs/infra/server";
import {
  buildInvitationEmail,
  emailBrandNameFromSender,
  transactionalEmailPaletteFromEnv,
} from "@brightweblabs/ui/email/invitation";
import type { AdminInviteRole } from "./invitations";

type SendAdminUserInviteEmailParams = {
  invitationId: string;
  invitedEmail: string;
  role: AdminInviteRole;
  expiresAt?: string;
};

/** Everything a portal invitation email needs, worked out by the module. */
export type AdminUserInviteEmailContext = SendAdminUserInviteEmailParams & {
  /** The link that accepts the invitation. */
  acceptUrl: string;
  /** "Administrador", "Membro" or "Colaborador". */
  roleLabel: string;
  brandName: string;
  logoUrl: string | null;
  /** The expiry date written out in pt-PT, or null when there is none. */
  expiresLabel: string | null;
};

export type AdminUserInviteEmailMessage = {
  subject: string;
  html: string;
  text: string;
};

export type AdminUserInviteEmailRenderer = (
  context: AdminUserInviteEmailContext,
) => AdminUserInviteEmailMessage | Promise<AdminUserInviteEmailMessage>;

const RENDERER_KEY = Symbol.for("@brightweblabs/module-admin/invite-email-renderer");
type RendererStore = { [RENDERER_KEY]?: AdminUserInviteEmailRenderer };

/**
 * Lets an app send its own portal invitation email. Pass null to go back to the default.
 * Kept on globalThis so every bundled copy of this module sees the same choice.
 */
export function configureAdminUserInviteEmail(renderer: AdminUserInviteEmailRenderer | null): void {
  const store = globalThis as RendererStore;
  if (renderer) store[RENDERER_KEY] = renderer;
  else delete store[RENDERER_KEY];
}

/** The default BrightWeb portal invitation email. */
export function buildDefaultAdminUserInviteEmail(
  context: AdminUserInviteEmailContext,
): AdminUserInviteEmailMessage {
  const { brandName } = context;
  const email = buildInvitationEmail({
    brandName,
    logoUrl: context.logoUrl,
    logoAlt: brandName,
    preheader: `Foi convidado para aceder ao ${brandName}.`,
    eyebrow: "Convite para o portal",
    title: "O seu acesso começa aqui",
    introduction: `Foi convidado para aceder ao ${brandName}. Aceite o convite para criar a sua conta e entrar no portal com o perfil atribuído.`,
    details: [
      { label: "Perfil no portal", value: context.roleLabel },
      { label: "Acesso", value: "De acordo com o perfil e as associações da conta" },
    ],
    actionLabel: "Aceitar convite",
    actionUrl: context.acceptUrl,
    expiresLabel: context.expiresLabel,
    recipientEmail: context.invitedEmail,
    palette: transactionalEmailPaletteFromEnv(process.env),
  });
  return { subject: `${brandName}: convite para aceder ao portal`, html: email.html, text: email.text };
}

export async function sendAdminUserInviteEmail(params: SendAdminUserInviteEmailParams): Promise<boolean> {
  try {
    const acceptUrl = new URL(`admin-invite/${params.invitationId}`, `${getAuthBaseUrl()}/`).toString();
    const sender = getTransactionalSender();
    const brandName = process.env.EMAIL_BRAND_NAME?.trim() || emailBrandNameFromSender(sender);
    const logoPath = process.env.EMAIL_BRAND_LOGO_URL?.trim();
    const expiryDate = params.expiresAt ? new Date(params.expiresAt) : null;
    const context: AdminUserInviteEmailContext = {
      ...params,
      acceptUrl,
      roleLabel: params.role === "admin"
        ? "Administrador"
        : params.role === "client"
          ? "Membro"
          : "Colaborador",
      brandName,
      logoUrl: logoPath ? new URL(logoPath, `${getAuthBaseUrl()}/`).toString() : null,
      expiresLabel: expiryDate && !Number.isNaN(expiryDate.getTime())
        ? new Intl.DateTimeFormat("pt-PT", { dateStyle: "long" }).format(expiryDate)
        : null,
    };
    const render = (globalThis as RendererStore)[RENDERER_KEY] ?? buildDefaultAdminUserInviteEmail;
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
          { name: "flow", value: "admin_user_invite" },
          { name: "role", value: params.role },
        ],
      }),
    });
    return true;
  } catch (error) {
    if (!(error instanceof ResendConfigError)) {
      console.error("Admin user invite email failed", {
        invitationId: params.invitationId,
        invitedEmail: params.invitedEmail,
        error,
      });
    }
    return false;
  }
}
