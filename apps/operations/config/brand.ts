import type { ShellBrand } from "@brightweblabs/app-shell";

export const operationsBrand = {
  companyName: "BrightWeb",
  productName: "Operações",
  // No help link until BrightWeb decides on an internal support address.
  supportEmail: null as string | null,
};

export const operationsShellBrand = {
  href: "/overview",
  ariaLabel: "BrightWeb Operações: visão geral",
  alt: "BrightWeb",
  collapsedLogo: { src: "/brand/logo-mark.svg", width: 48, height: 48 },
  lightLogo: { src: "/brand/logo-light.svg", width: 176, height: 44 },
  darkLogo: { src: "/brand/logo-dark.svg", width: 176, height: 44 },
  statusPageLogo: {
    light: { src: "/brand/mark.svg", width: 326, height: 267 },
    dark: { src: "/brand/mark-dark.svg", width: 326, height: 267 },
  },
} satisfies ShellBrand;
