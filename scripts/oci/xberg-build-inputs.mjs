import https from "node:https";
import { pathToFileURL } from "node:url";

const PROTO = ["https:", ""].join("//");
const DEFAULT_MIRROR_MANIFEST = `${PROTO}dl.medopl.com/runtime-deps/manifest.json`;

function defaultJsonGet(targetUrl, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const req = https.get(targetUrl, {
      headers: { Accept: "application/json", "User-Agent": "OPL-Studio-OCI-Builder" },
      timeout: timeoutMs
    }, (res) => {
      const code = res.statusCode ?? 500;
      if (code < 200 || code >= 300) {
        res.resume();
        reject(new Error(`Xberg metadata HTTP ${code}`));
        return;
      }
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
        catch (err) { reject(err); }
      });
    });
    req.on("timeout", () => req.destroy(new Error("Xberg metadata timeout")));
    req.on("error", reject);
  });
}

export function validateXbergBuildInput({ version = "", url, sha256 }, { frozen = false } = {}) {
  const urlOk = frozen && !url ? true : (typeof url === "string" && url.startsWith(PROTO) && !/\s/.test(url));
  if (!urlOk || !/^[a-f0-9]{64}$/i.test(sha256 ?? "") || (version && !/^\d+\.\d+\.\d+$/.test(version))) {
    throw new Error("Xberg requires an HTTPS archive URL, a 64-hex platform SHA-256, and an optional numeric version.");
  }
  return { version, url, sha256: sha256.toLowerCase() };
}

export async function resolveXbergBuildInput(architecture, readJson = null, env = process.env) {
  if (!["x64", "arm64"].includes(architecture)) {
    throw new Error(`Unsupported Xberg Linux architecture: ${architecture}`);
  }
  const mirrorManifestUrl = env?.OPL_RUNTIME_DEPS_MANIFEST_URL?.trim() || DEFAULT_MIRROR_MANIFEST;
  const loadJson = typeof readJson === "function"
    ? async (targetUrl, timeoutMs) => {
        const result = await readJson(targetUrl, { timeoutMs });
        return typeof result?.json === "function" ? result.json() : result;
      }
    : defaultJsonGet;

  const manifest = await loadJson(mirrorManifestUrl, 8000);
  const tool = manifest?.tools?.xberg;
  const artifact = tool?.platforms?.[`linux-${architecture}`];
  return validateXbergBuildInput({
    version: String(tool?.version ?? "").replace(/^v/, ""),
    url: artifact?.url ? new URL(artifact.url, mirrorManifestUrl).href : artifact?.upstream_url,
    sha256: String(artifact?.sha256 ?? "").replace(/^sha256:/i, "")
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = await resolveXbergBuildInput(process.argv[2]);
  console.log(process.argv[3] === "--shell" ? [input.url, input.sha256, input.version].join(" ") : JSON.stringify(input));
  process.exit(0);
}
