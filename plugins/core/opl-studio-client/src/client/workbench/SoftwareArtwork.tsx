import { useEffect, useState } from "react";
import {
  genericSoftwareDarkIconUrl,
  genericSoftwareIconUrl,
  localSoftwareIconUrl
} from "./softwareArtworkRegistry";

const MAX_INLINE_ICON_DATA_URL_LENGTH = 360_000;

/** Safe bounded raster data URLs projected directly from an installed OPL v2 package's local icon file. */
export function inlineSoftwareIconDataUrl(value?: string): string | undefined {
  if (!value || value.length > MAX_INLINE_ICON_DATA_URL_LENGTH) return undefined;
  return /^data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
    ? value
    : undefined;
}

/** Only immutable public PNG/WebP owner assets reach the network from the renderer. */
export function publicSoftwareIconUrl(value?: string, privateAsset = false): string | undefined {
  if (!value || privateAsset) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "raw.githubusercontent.com" && !url.port
      && !url.username && !url.password && !url.search && !url.hash
      && /^\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/[a-f0-9]{40}\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.(png|webp)$/.test(url.pathname)
      ? url.href : undefined;
  } catch { return undefined; }
}

function detectDocumentDarkTheme(): boolean {
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    const explicit = root.getAttribute("data-theme") ?? root.dataset?.theme ?? document.body?.getAttribute("data-theme");
    if (explicit === "dark") return true;
    if (explicit === "light") return false;
    if (root.classList.contains("dark") || document.body?.classList.contains("dark")) return true;
    if (root.classList.contains("light") || document.body?.classList.contains("light")) return false;
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  return false;
}

function useAdaptiveDarkArtwork(): boolean {
  const [dark, setDark] = useState<boolean>(() => detectDocumentDarkTheme());
  useEffect(() => {
    if (typeof window === "undefined") return;
    const sync = () => setDark(detectDocumentDarkTheme());
    sync();
    const media = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    media?.addEventListener?.("change", sync);
    const observer = typeof MutationObserver !== "undefined" && typeof document !== "undefined"
      ? new MutationObserver(sync)
      : null;
    if (observer && document.documentElement) {
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
    }
    return () => {
      media?.removeEventListener?.("change", sync);
      observer?.disconnect();
    };
  }, []);
  return dark;
}

export function SoftwareArtwork({ identity, label, kind, iconUrl, privateAsset = false }: {
  identity: string; label: string; kind?: string; iconUrl?: string; privateAsset?: boolean;
}) {
  const isDark = useAdaptiveDarkArtwork();
  const localUrl = localSoftwareIconUrl(identity, isDark);
  const inlineUrl = localUrl ? undefined : inlineSoftwareIconDataUrl(iconUrl);
  const remoteUrl = localUrl || inlineUrl ? undefined : publicSoftwareIconUrl(iconUrl, privateAsset);
  const genericUrl = isDark ? genericSoftwareDarkIconUrl : genericSoftwareIconUrl;
  const candidates = [...new Set([localUrl, inlineUrl, remoteUrl, genericUrl].filter((value): value is string => Boolean(value)))];
  const [failedUrls, setFailedUrls] = useState<Set<string>>(() => new Set());
  useEffect(() => setFailedUrls(new Set()), [identity, iconUrl, privateAsset, isDark]);
  const url = candidates.find(candidate => !failedUrls.has(candidate));
  const source = url === localUrl
    ? "bundled"
    : url === inlineUrl
      ? "package-inline"
      : url === remoteUrl
        ? "public-remote"
        : "generic";
  const markFailed = (failed: string) => setFailedUrls(previous => {
    const next = new Set(previous);
    next.add(failed);
    return next;
  });
  return <span className="opl-package-artwork" data-artwork-source={source} data-artwork-theme={isDark ? "dark" : "light"} aria-hidden="true">
    {url ? <img src={url} alt="" width={44} height={44} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => markFailed(url)} /> : null}
  </span>;
}
