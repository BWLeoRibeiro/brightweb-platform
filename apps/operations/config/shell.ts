import { Activity, Building2, History, Inbox, LayoutDashboard, PackageCheck, Settings, Wrench } from "lucide-react";
import {
  buildClientAppShellRegistration,
  resolveClientAppShellConfig,
  type ClientAppShellRegistration,
  type ShellContextualAction,
  type ShellModuleRegistration,
} from "@brightweblabs/app-shell";
import { operationsShellBrand } from "./brand";

const operationsModule: ShellModuleRegistration<ShellContextualAction> = {
  key: "operations",
  placement: "primary",
  navItems: [
    { href: "/overview", label: "Visão geral", icon: LayoutDashboard, visibility: "admin" },
    { href: "/clients", label: "Clientes", icon: Building2, visibility: "admin" },
    { href: "/releases", label: "Releases", icon: PackageCheck, visibility: "admin" },
    { href: "/updates", label: "Atualizações", icon: Inbox, visibility: "admin" },
    { href: "/deployments", label: "Deploy e saúde", icon: Activity, visibility: "admin" },
    { href: "/activity", label: "Atividade", icon: History, visibility: "admin" },
    { href: "/settings", label: "Definições", icon: Settings, visibility: "admin" },
  ],
};

export function getOperationsShellConfig() {
  const registration: ClientAppShellRegistration<ShellContextualAction> = {
    brand: operationsShellBrand,
    toolsSection: { key: "tools", label: "Ferramentas", icon: Wrench, collapsedHref: "/overview" },
    modules: [operationsModule],
  };
  const built = buildClientAppShellRegistration(registration);
  return {
    shell: resolveClientAppShellConfig(built.shellConfig, { isAdmin: true, isStaff: true }),
    toolbarRoutes: built.toolbarRoutes,
    toolbarActions: built.toolbarActions,
  };
}
