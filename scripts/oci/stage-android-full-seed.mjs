import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_ROOT_PACKAGES,
  readDesiredPackagesFromAppRepo,
  stageCatalogSeed,
} from "./stage-catalog-seed.mjs";

export { DEFAULT_ROOT_PACKAGES, readDesiredPackagesFromAppRepo, stageCatalogSeed };
export const stageAndroidFullSeed = stageCatalogSeed;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const destIndex = process.argv.indexOf("--dest");
  const destinationDir = path.resolve(destIndex >= 0 && process.argv[destIndex + 1]
    ? process.argv[destIndex + 1]
    : path.join(os.tmpdir(), "opl-android-full-seed"));
  const result = await stageCatalogSeed({ destinationDir });
  console.log(JSON.stringify(result, null, 2));
}
