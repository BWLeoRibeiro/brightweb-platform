#!/usr/bin/env node
// Validates the client distribution registry (default: distribution/clients.json).
import fs from "node:fs/promises";
import path from "node:path";
import { validateRegistry } from "./registry.mjs";

const file = path.resolve(process.argv[2] ?? "distribution/clients.json");
let errors;
try {
  errors = validateRegistry(JSON.parse(await fs.readFile(file, "utf8")));
} catch (error) {
  errors = [`cannot read ${file}: ${error.message}`];
}

if (errors.length > 0) {
  console.error(`Distribution registry is invalid (${path.relative(process.cwd(), file)}):`);
  for (const error of errors) console.error(`- ${error}`);
  process.exitCode = 1;
} else {
  console.log(`Distribution registry is valid (${path.relative(process.cwd(), file)}).`);
}
