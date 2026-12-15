import fs from "node:fs/promises";
import path from "node:path";
import { assertMutationTargets } from "./mutation-paths.mjs";

export const noticePath = "BRIGHTWEB-NOTICES.md";

export async function planNotice(targetDir) {
  const targetPath = path.join(targetDir, noticePath);
  await assertMutationTargets(targetDir, [noticePath]);
  const content = await fs.readFile(new URL("../template/BRIGHTWEB-NOTICES.md", import.meta.url), "utf8");
  const existing = await fs.readFile(targetPath, "utf8").catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (existing === null) {
    return {
      write: { type: "notice", relativePath: noticePath, targetPath, content, flag: "wx" },
      message: `Add ${noticePath} for BrightWeb components.`,
    };
  }
  if (existing !== content) {
    return { message: `Preserving local ${noticePath}. Reconcile it with create-bw-app/template/${noticePath} before redistribution.` };
  }
  return {};
}
