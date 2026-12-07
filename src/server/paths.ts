/** Location of the public folder relative to dist/server (dist/server -> ../../public). */
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export const PUBLIC_DIR = path.resolve(here, "..", "..", "public");
