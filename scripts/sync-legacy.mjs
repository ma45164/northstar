import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const publicDirectory = join(projectRoot, "public");

mkdirSync(publicDirectory, { recursive: true });
copyFileSync(
  join(projectRoot, "index.html"),
  join(publicDirectory, "legacy-pos.html"),
);
