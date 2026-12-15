// Resolves TypeScript sources copied out of the repo (baseline git ref and the
// frozen worktree candidate) as if they still lived at their repo paths, so
// bare workspace imports such as @brightweblabs/module-orgs keep resolving.
const SUFFIXES = [".ts", ".tsx", "/index.ts", "/index.tsx", ".js"];
let mappings = []; // [[snapshotUrl, repoUrl]]

export function initialize(data) {
  mappings = data ?? [];
}

export async function resolve(specifier, context, nextResolve) {
  let parentURL = context.parentURL;
  const isBare = !specifier.startsWith(".") && !specifier.startsWith("/") && !specifier.includes(":");
  if (isBare && parentURL) {
    for (const [snapshot, repo] of mappings) {
      if (parentURL.startsWith(snapshot)) parentURL = repo + parentURL.slice(snapshot.length);
    }
  }
  try {
    return await nextResolve(specifier, { ...context, parentURL });
  } catch (error) {
    // Extensionless relative imports and CJS package subpaths such as next/navigation.
    if (error?.code !== "ERR_MODULE_NOT_FOUND" || (isBare && !specifier.includes("/"))) throw error;
    for (const suffix of SUFFIXES) {
      try { return await nextResolve(specifier + suffix, { ...context, parentURL }); } catch {}
    }
    throw error;
  }
}
