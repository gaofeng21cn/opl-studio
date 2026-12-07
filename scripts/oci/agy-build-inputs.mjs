import { pathToFileURL } from "node:url";

const mirrorUrl = "https://dl.medopl.com/runtime-deps/manifest.json";
const caskUrl = "https://formulae.brew.sh/api/cask/antigravity-cli.json";

export function validateAgyBuildInput({ version = "", url, sha256 }, { frozen = false } = {}) {
  if ((!frozen || url) && !/^https:\/\/\S+$/.test(url ?? "") || !/^[a-f0-9]{64}$/i.test(sha256 ?? "")
    || (version && !/^\d+\.\d+\.\d+$/.test(version))) {
    throw new Error("AGY requires an HTTPS archive URL, a platform SHA-256, and an optional numeric version.");
  }
  return { version, url, sha256: sha256.toLowerCase() };
}

export async function resolveAgyBuildInput(architecture, fetchImpl = fetch) {
  const caskPlatform = { x64: "x86_64_linux", arm64: "arm64_linux" }[architecture];
  if (!caskPlatform) throw new Error(`Unsupported AGY architecture: ${architecture}`);
  const fetchJson = async (url) => {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) throw new Error(`AGY metadata request returned HTTP ${response.status}`);
    return response.json();
  };

  try {
    const { agy_cli: release } = await fetchJson(mirrorUrl);
    const artifact = release?.platforms?.[`linux-${architecture}`];
    return validateAgyBuildInput({
      version: release?.version,
      url: artifact?.url && new URL(artifact.url, mirrorUrl).href,
      sha256: artifact?.sha256
    });
  } catch (mirrorError) {
    try {
      const cask = await fetchJson(caskUrl);
      return validateAgyBuildInput({ ...cask.variations?.[caskPlatform], version: cask.version?.split(",")[0] });
    } catch (caskError) {
      throw new Error(`Cannot resolve a verified AGY archive for linux-${architecture}: ${mirrorError.message}; ${caskError.message}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = await resolveAgyBuildInput(process.argv[2]);
  console.log(process.argv[3] === "--shell" ? [input.url, input.sha256, input.version].join(" ") : JSON.stringify(input));
}
