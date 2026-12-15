// Production health probe. Only public https URLs from the reviewed metadata
// file are probed; redirects are not followed, so a probe cannot be bounced to
// an internal address.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isSafePublicUrl } from "./portfolio";
import type { HealthState } from "./types";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
type ResolveLike = (host: string) => Promise<string[]>;

const defaultResolve: ResolveLike = async (host) => (await lookup(host, { all: true })).map((entry) => entry.address);

/** True for loopback, private, link-local, CGNAT, multicast and other non-public ranges. */
export function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const [a, b] = address.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  if (version === 6) {
    const lower = address.toLowerCase();
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return lower === "::" || lower === "::1" || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || lower.startsWith("ff");
  }
  return true;
}

export type HealthResult = { state: HealthState; checkedAt: string; detail: string };

export async function probeHealth(url: string | null, { fetchImpl = globalThis.fetch as FetchLike, resolve = defaultResolve, timeoutMs = 5_000, now = () => new Date() } = {}): Promise<HealthResult> {
  const checkedAt = now().toISOString();
  if (!url) return { state: "unknown", checkedAt, detail: "Sem health URL configurado." };
  if (!isSafePublicUrl(url)) return { state: "unknown", checkedAt, detail: "Health URL recusado: tem de ser https público." };
  // A public name can still point at a private address. Resolve it first and refuse.
  // (A DNS-rebinding window remains between this check and the fetch; the probe only
  // ever reports a status code and never follows redirects.)
  try {
    const addresses = await resolve(new URL(url).hostname);
    if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
      return { state: "unknown", checkedAt, detail: "Health URL recusado: resolve para um endereço privado." };
    }
  } catch {
    return { state: "unknown", checkedAt, detail: "Não foi possível resolver o endereço do health URL." };
  }
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      redirect: "manual",
      cache: "no-store",
      headers: { "User-Agent": "brightweb-operations-health" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status >= 200 && response.status < 300) return { state: "healthy", checkedAt, detail: `HTTP ${response.status}` };
    if (response.status >= 500) return { state: "down", checkedAt, detail: `HTTP ${response.status}` };
    return { state: "degraded", checkedAt, detail: `HTTP ${response.status}` };
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    // A timeout is evidence of trouble; any other client-side error is not evidence about the app.
    return timedOut
      ? { state: "down", checkedAt, detail: `Sem resposta em ${timeoutMs} ms` }
      : { state: "unknown", checkedAt, detail: "Não foi possível contactar o endpoint." };
  }
}
