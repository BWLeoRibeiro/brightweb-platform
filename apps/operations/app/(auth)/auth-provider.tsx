"use client";

import { AuthUiProvider, createAuthUiClient } from "@brightweblabs/core-auth/ui";
import { operationsBrand } from "../../config/brand";

const authClient = createAuthUiClient();

export function AuthProvider({ children }: { children: React.ReactNode }) {
  return (
    <AuthUiProvider
      client={authClient}
      signupMode="invite-only"
      layoutVariant="split"
      brand={{
        companyName: operationsBrand.companyName,
        helpHref: operationsBrand.supportEmail ? `mailto:${operationsBrand.supportEmail}` : undefined,
        splitHeadline: "Releases com evidência. Clientes sob controlo.",
        splitDescription: "Espaço interno BrightWeb para acompanhar o portefólio de clientes, upgrades e aprovações. Acesso restrito a administradores.",
        logo: <img src="/brand/logo-dark.svg" alt={operationsBrand.companyName} width={176} height={44} />,
      }}
    >
      {children}
    </AuthUiProvider>
  );
}
