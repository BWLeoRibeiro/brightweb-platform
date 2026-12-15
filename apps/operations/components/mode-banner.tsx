import { FlaskConical, PlugZap, ShieldCheck } from "lucide-react";
import type { DataMode } from "../lib/operations/types";

export function ModeBanner({ mode, generatedAt, issueCount }: { mode: DataMode; generatedAt: string; issueCount: number }) {
  if (mode === "demo") {
    return (
      <div role="status" className="mb-6 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-[color:var(--semantic-warning)] bg-[color:color-mix(in_oklab,var(--semantic-warning)_12%,transparent)] px-4 py-3 text-sm text-foreground" data-testid="mode-banner" data-mode="demo">
        <FlaskConical aria-hidden className="size-4 shrink-0" />
        <strong className="font-semibold">Modo demo: dados sintéticos.</strong>
        <span className="text-muted-foreground">Clientes, PRs e URLs são fictícios. As ações são simuladas e nada chega ao GitHub.</span>
        <a href="/settings" className="ml-auto text-sm font-medium underline underline-offset-4">Como ligar dados reais</a>
      </div>
    );
  }
  if (mode === "unconfigured") {
    return (
      <div role="status" className="mb-6 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-muted px-4 py-3 text-sm" data-testid="mode-banner" data-mode="unconfigured">
        <PlugZap aria-hidden className="size-4 shrink-0" />
        <strong className="font-semibold">Não configurado.</strong>
        <span className="text-muted-foreground">O registo de clientes está vazio ou não há credencial GitHub de leitura.</span>
        <a href="/settings" className="ml-auto font-medium underline underline-offset-4">Ver definições</a>
      </div>
    );
  }
  return (
    <div role="status" className="mb-6 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-4 py-2.5 text-sm" data-testid="mode-banner" data-mode="live">
      <ShieldCheck aria-hidden className="size-4 shrink-0 text-[color:var(--semantic-success-strong)]" />
      <span><strong className="font-semibold">Dados reais, só leitura.</strong> <span className="text-muted-foreground">O GitHub é a fonte de verdade para checks e aprovações.</span></span>
      <span className="ml-auto text-muted-foreground">Atualizado <time dateTime={generatedAt}>{new Date(generatedAt).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" })}</time>{issueCount > 0 ? ` · ${issueCount} aviso(s) de leitura` : ""}</span>
    </div>
  );
}
