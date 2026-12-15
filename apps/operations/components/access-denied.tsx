"use client";

import { useRouter } from "next/navigation";
import { ShieldAlert } from "lucide-react";
import { Button } from "@brightweblabs/ui";
import { createAuthUiClient } from "@brightweblabs/core-auth/ui";

const authClient = createAuthUiClient();

export function AccessDenied({ title, message, email }: { title: string; message: string; email: string | null }) {
  const router = useRouter();
  const signOut = async () => {
    await authClient.signOutLocal();
    router.replace("/login");
    router.refresh();
  };
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-6">
      <section aria-labelledby="denied-title" className="w-full max-w-md rounded-2xl border border-border bg-card p-8 text-center shadow-sm">
        <ShieldAlert aria-hidden className="mx-auto size-10 text-muted-foreground" />
        <h1 id="denied-title" className="mt-4 text-xl font-semibold text-foreground">{title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{message}</p>
        {email ? <p className="mt-4 text-xs text-muted-foreground">Sessão: {email}</p> : null}
        <Button className="mt-6" variant="outline" onClick={signOut}>Terminar sessão</Button>
      </section>
    </main>
  );
}
