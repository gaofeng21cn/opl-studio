import type { AgentPackageLocalizedText } from "./workbenchModel-package-contracts";

export function catalogDisplayName(name: string, localized: AgentPackageLocalizedText | undefined, locale: "zh" | "en") {
  return localized?.[locale]?.trim() || name;
}

export function SoftwareCatalogVersions({ installed, installedVersion, availableVersion, locale, installedLabel, missingLabel }: {
  installed: boolean | null; installedVersion?: string; availableVersion?: string; locale: "zh" | "en"; installedLabel?: string; missingLabel?: string;
}) {
  const zh = locale === "zh";
  return <span className="software-catalog-versions" data-testid="opl-package-version-summary">
    <span><span>{installedLabel ?? (zh ? "本机版本" : "Local version")}</span>{" "}<strong data-unknown={!installedVersion || undefined}>{installedVersion || (installed === false ? (missingLabel ?? (zh ? "未安装" : "Not installed")) : (zh ? "待确认" : "Not confirmed"))}</strong></span>
    <span><span>{zh ? "来源版本" : "Source version"}</span>{" "}<strong data-unknown={!availableVersion || undefined}>{availableVersion || "—"}</strong></span>
  </span>;
}
