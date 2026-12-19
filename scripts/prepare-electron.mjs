import { cp, mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const standaloneDirectory = path.join(projectRoot, ".next", "standalone");
const standaloneServer = path.join(standaloneDirectory, "server.js");
const staticDirectory = path.join(projectRoot, ".next", "static");
const publicDirectory = path.join(projectRoot, "public");
const migrationsDirectory = path.join(projectRoot, "db", "migrations");

try {
  await stat(standaloneServer);
  await stat(staticDirectory);
  await stat(publicDirectory);
  await stat(migrationsDirectory);
} catch {
  throw new Error("Run npm.cmd run build and verify db/migrations before preparing the Electron app.");
}

const standaloneStaticDirectory = path.join(standaloneDirectory, ".next", "static");
await mkdir(path.dirname(standaloneStaticDirectory), { recursive: true });
await rm(standaloneStaticDirectory, { recursive: true, force: true });
await cp(staticDirectory, standaloneStaticDirectory, { recursive: true });

const standalonePublicDirectory = path.join(standaloneDirectory, "public");
await rm(standalonePublicDirectory, { recursive: true, force: true });
await cp(publicDirectory, standalonePublicDirectory, { recursive: true });

const standaloneMigrationsDirectory = path.join(standaloneDirectory, "db", "migrations");
await rm(standaloneMigrationsDirectory, { recursive: true, force: true });
await mkdir(path.dirname(standaloneMigrationsDirectory), { recursive: true });
await cp(migrationsDirectory, standaloneMigrationsDirectory, { recursive: true });

for (const fileName of [".env", ".env.production"]) {
  await rm(path.join(standaloneDirectory, fileName), { force: true });
}

console.log("Prepared the standalone Next.js app for Electron without copying local secrets.");
