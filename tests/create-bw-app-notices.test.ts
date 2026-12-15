import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createBrightwebClientApp } from "../packages/create-bw-app/src/generator.mjs";
import { updateBrightwebApp } from "../packages/create-bw-app/src/update.mjs";
import { upgradeBrightwebApp } from "../packages/create-bw-app/src/upgrade.mjs";

const workspaceRoot = path.resolve(import.meta.dirname, "..");
const runtime = {
  workspaceRoot,
  fetchImpl: async (url: string) => {
    const name = decodeURIComponent(url.split("/").at(-2)!).replace("@brightweblabs/", "");
    const { version } = JSON.parse(await fs.readFile(path.join(workspaceRoot, "packages", name, "package.json"), "utf8"));
    return { ok: true, json: async () => ({ version }) };
  },
};

for (const template of ["platform", "site"]) {
  test(`${template} carries component notices and preserves client licensing on update`, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "bw-notices-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const targetDir = path.join(root, "app");
    await createBrightwebClientApp(
      { name: "notice-test", template, modules: "", install: false, yes: true },
      { targetDir, workspaceRoot, dependencyMode: "published" },
    );
    const notice = path.join(targetDir, "BRIGHTWEB-NOTICES.md");
    const license = path.join(targetDir, "LICENSE");
    const original = await fs.readFile(notice, "utf8");
    for (const pkg of ["create-bw-app", "ui"]) {
      const terms = await fs.readFile(path.join(workspaceRoot, "packages", pkg, "LICENSE"), "utf8");
      for (const section of terms.split("\n## ")) assert.ok(original.includes(section.trim()));
    }
    await fs.writeFile(license, "Client terms", { flag: "wx" });
    await fs.unlink(notice);
    const apply = (dryRun = false) => template === "site"
      ? updateBrightwebApp({ targetDir, dryRun }, runtime)
      : upgradeBrightwebApp(undefined, { targetDir, dryRun }, runtime);
    const preview = await apply(true);
    assert.ok(preview.plan.fileWrites.some((file: { relativePath: string }) => file.relativePath === path.basename(notice)));
    await assert.rejects(fs.stat(notice), { code: "ENOENT" });
    await apply();
    assert.equal(await fs.readFile(notice, "utf8"), original);
    assert.equal((await apply()).plan.fileWrites.length, 0);
    await fs.writeFile(notice, "Additional terms");
    assert.match((await apply()).plan.noticeMessage, /Reconcile/);
    assert.equal(await fs.readFile(notice, "utf8"), "Additional terms");
    await fs.unlink(notice);
    await fs.symlink(license, notice);
    await assert.rejects(apply(), /symlink/);
    assert.equal(await fs.readFile(license, "utf8"), "Client terms");
  });
}
