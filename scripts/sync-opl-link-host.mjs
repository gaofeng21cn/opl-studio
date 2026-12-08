import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = path.join(root, "vendor/opl-link-host");
const embeddedFile = path.join(directory, "embedded.mjs");
const manifestFile = path.join(directory, "provenance.json");
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

const sourceFlag = process.argv.indexOf("--source");
if (sourceFlag >= 0) {
  const source = path.resolve(process.argv[sourceFlag + 1] ?? "");
  const sourcePkgFile = path.join(source, "package.json");
  const sourceEntry = path.join(source, "src/embedded.ts");
  if (!fs.existsSync(sourcePkgFile) || !fs.existsSync(sourceEntry)) {
    throw new Error(`Invalid @one-person-lab/opl-link-host source directory: ${source}`);
  }
  const sourcePkg = JSON.parse(fs.readFileSync(sourcePkgFile, "utf8"));
  await fs.promises.mkdir(directory, { recursive: true });

  const dshRemoteShimPlugin = {
    name: "dsh-remote-static-shim",
    setup(buildApi) {
      buildApi.onResolve({ filter: /(?:^|\/)vendor(?:\.js)?$/ }, (args) => {
        if (path.resolve(args.resolveDir, args.path).replace(/\.js$/, "") === path.resolve(source, "src/vendor")) {
          return { path: "opl-link-host-dsh-remote-shim", namespace: "opl-link-host-shim" };
        }
        return null;
      });
      buildApi.onLoad({ filter: /.*/, namespace: "opl-link-host-shim" }, () => ({
        loader: "js",
        resolveDir: directory,
        contents: [
          'import * as hostModule from "../dsh-remote/host.mjs";',
          'import * as loopbackModule from "../dsh-remote/loopback.mjs";',
          'import * as rtcModule from "../dsh-remote/rtc.mjs";',
          "export const remoteHost = async () => hostModule;",
          "export const remoteLoopback = async () => loopbackModule;",
          "export const remoteRtc = async () => rtcModule;",
        ].join("\n"),
      }));
    },
  };

  await build({
    absWorkingDir: source,
    entryPoints: [sourceEntry],
    outfile: embeddedFile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    minifySyntax: true,
    plugins: [dshRemoteShimPlugin],
    external: [
      "ws",
      "zod",
      "../dsh-remote/host.mjs",
      "../dsh-remote/loopback.mjs",
      "../dsh-remote/rtc.mjs",
    ],
  });

  const manifest = {
    schema: "opl_link_host_vendor_provenance.v1",
    repository: "https://github.com/gaofeng21cn/opl-fleet-bridge",
    source_subdir: "modules/fleet-link/host",
    package_name: sourcePkg.name,
    package_version: sourcePkg.version,
    files: {
      "embedded.mjs": {
        sha256: sha(await fs.promises.readFile(embeddedFile)),
      },
    },
  };
  await fs.promises.writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
}

const manifest = JSON.parse(await fs.promises.readFile(manifestFile, "utf8"));
for (const [name, entry] of Object.entries(manifest.files)) {
  const actual = sha(await fs.promises.readFile(path.join(directory, name)));
  if (actual !== entry.sha256) {
    throw new Error(`Pinned opl-link-host vendor bytes changed: ${name}`);
  }
}
console.log(JSON.stringify({
  status: "verified",
  package: manifest.package_name,
  version: manifest.package_version,
  files: Object.keys(manifest.files).length,
}));
