import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import packageJson from "../package.json" with { type: "json" };

const resolve = createRequire(import.meta.url).resolve;
const next = spawn(process.execPath, [resolve("next/dist/bin/next"), ...process.argv.slice(2)], {
  env: { ...process.env, PORT: process.env.PORT || String(packageJson.config.default_port) },
  stdio: "inherit",
});

process.on("SIGINT", () => next.kill("SIGINT"));
process.on("SIGTERM", () => next.kill("SIGTERM"));
next.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
next.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
