"use client";

import { useMemo, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  AppHeader,
  AppShellFrame,
  DesktopSidebar,
  MobileNav,
  ShellActionsProvider,
  computeInitials,
  isShellNavItemActive,
  useShellNavState,
} from "@brightweblabs/app-shell";
import { createAuthUiClient } from "@brightweblabs/core-auth/ui";
import "@brightweblabs/app-shell/dashboard.css";
import { getOperationsShellConfig } from "../../config/shell";

const authClient = createAuthUiClient();

export function OperationsShell({ children, viewer }: { children: ReactNode; viewer: { email: string | null } }) {
  return (
    <ShellActionsProvider>
      <OperationsShellInner viewer={viewer}>{children}</OperationsShellInner>
    </ShellActionsProvider>
  );
}

function OperationsShellInner({ children, viewer }: { children: ReactNode; viewer: { email: string | null } }) {
  const pathname = usePathname();
  const router = useRouter();
  const { shell: config, toolbarRoutes, toolbarActions } = useMemo(() => getOperationsShellConfig(), []);
  const { isSidebarCollapsed, isGroupOpen, toggleGroup, toggleSidebar } = useShellNavState({
    pathname,
    groups: [{ key: config.toolsSection.key, items: config.toolsSection.items }],
  });
  const activeNavItem = config.primaryNav.reduce<(typeof config.primaryNav)[number] | undefined>(
    (active, item) => (isShellNavItemActive(pathname, item) && (!active || item.href.length > active.href.length) ? item : active),
    undefined,
  );
  const isActive = (href: string) => activeNavItem?.href === href;
  const displayName = viewer.email ?? "Administrador";
  const initials = computeInitials(viewer.email);

  const handleSignOut = async () => {
    await authClient.signOutLocal();
    router.replace("/login");
    router.refresh();
  };

  return (
    <AppShellFrame
      collapsed={isSidebarCollapsed}
      sidebar={
        <DesktopSidebar
          brand={config.brand}
          isSidebarCollapsed={isSidebarCollapsed}
          isToolActive={false}
          toolsExpanded={isGroupOpen(config.toolsSection.key)}
          visiblePrimaryNav={config.primaryNav}
          adminNavItem={null}
          visibleToolNav={[]}
          navGroups={[]}
          isNavGroupExpanded={isGroupOpen}
          isNavGroupActive={() => false}
          isNavItemActive={isActive}
          isToolLinkActive={isActive}
          onToggleSidebar={toggleSidebar}
          onToggleTools={() => toggleGroup(config.toolsSection.key)}
          onToggleNavGroup={toggleGroup}
          account={{
            displayName,
            isStaff: true,
            onSignOut: handleSignOut,
            user: { email: viewer.email, user_metadata: {} },
            userInitials: initials,
          }}
        />
      }
      header={
        <AppHeader
          kicker="Operações"
          pathname={pathname}
          toolbarRoutes={toolbarRoutes}
          toolbarActions={toolbarActions}
        />
      }
      mobileNav={
        <MobileNav
          toolsExpanded={isGroupOpen(config.toolsSection.key)}
          visiblePrimaryNav={config.primaryNav}
          adminNavItem={null}
          visibleToolNav={[]}
          navGroups={[]}
          isNavItemActive={isActive}
          isToolLinkActive={isActive}
          onToggleTools={() => toggleGroup(config.toolsSection.key)}
        />
      }
    >
      {children}
    </AppShellFrame>
  );
}
