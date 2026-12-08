import type { SoftwareProductType } from "@gaofeng21cn/opl-host-contracts";

export type PackageLifecycleActionKind =
  | "install"
  | "update"
  | "repair"
  | "uninstall"
  | "install_supplemental"
  | "uninstall_supplemental"
  | "preferences"
  | "other";

export type PackageLifecycleActionRef = {
  kind: PackageLifecycleActionKind;
  semantic: string;
  surface?: string;
  label: string;
  status: "available" | "unavailable";
  actionId: string;
  actionRef: string;
  route?: string;
  payload: Record<string, unknown>;
  requiredPayloadFields: string[];
  confirmationRequired: boolean;
  dryRunSupported: boolean;
  owner?: string;
  delegatedSurface?: string;
  sourceRef: string;
  reason: string;
};

export type PackageLifecycleDisplayRef = {
  label: string;
  ref: string;
  summary: string;
};

export type PackageLifecycleStatusAxis = {
  label: string;
  value: string;
  source: "canonical_agent_packages" | "legacy_modules_fallback" | "missing_bridge";
};

export type PackageLifecycleSearchMetadata = {
  query: string;
  tags: string[];
  filters: PackageLifecycleDisplayRef[];
};

export type PackageLifecycleDetailRef = {
  label: string;
  value: string;
  source: PackageLifecycleStatusAxis["source"];
  ref?: string;
  summary: string;
};

export type AgentPackageLocalizedText = {
  zh?: string;
  en?: string;
};

export type AgentPackageRouteRef = {
  routeKind: string;
  executor: string;
  codexVisibleEntry: string;
};

export type AgentPackageShortcutRef = {
  shortcutId: string;
  labelI18n: AgentPackageLocalizedText;
  defaultVisible: boolean | null;
  userConfigurable: boolean | null;
  visible: boolean;
  sortOrder: number;
  route?: AgentPackageRouteRef;
};

export type AgentPackageReadinessRef = {
  status: string;
  operationalReady: boolean | null;
  launchAllowed: boolean | null;
  verificationDeferred: boolean | null;
  reason?: string;
  detailSurface?: string;
  statusReadError?: string;
  present: boolean | null;
  callable: boolean | null;
  selectionStatus: "available" | "unavailable" | "checking";
  selectable: boolean;
};

export type AgentPackageDependencyRef = {
  packageId: string;
  required: boolean | null;
  present: boolean | null;
  callable: boolean | null;
  status: string;
  reasons: string[];
};

export type AgentPackageAccessRef = {
  visibility: "public" | "authorized_only" | "unknown";
  status: "public" | "authorized" | "signed_out" | "forbidden" | "expired" | "revoked" | "unknown";
  providerId?: string;
  sourceRef?: string;
  accessPolicyRef?: string;
  verifiedAt?: string;
  securityRevision?: string;
  reason?: string;
  discoverAllowed: boolean | null;
  downloadAllowed: boolean | null;
};

/** Framework-owned software source refs. Values are display metadata only; credential values never cross this boundary. */
export type SoftwareSourceActionRef = {
  actionId: string;
  label: string;
  labelI18n?: AgentPackageLocalizedText;
  delegatedSurface?: string;
  payload: Record<string, unknown>;
  payloadFields: string[];
  status: "available" | "unavailable";
  mutates?: string;
  dryRunSupported: boolean;
  confirmationRequired: boolean;
  dangerLevel?: string;
  impact?: string;
  followUpActionIds: string[];
  verifyActionId?: string;
  reason?: string;
};

export type CatalogOrigin = "opl" | "external" | "unknown";

export type CatalogOriginBasis = "owner_projection" | "owner_manifest" | "native_carrier" | "unknown";

export type CatalogSourceRef = {
  manager: string;
  marketplaceId?: string;
  delivery: "host_bundled" | "marketplace" | "local" | "unknown";
};

/** Maintenance provenance is display metadata, independent of trust and action authorization. */
export type CatalogProvenanceRef = {
  catalogOrigin?: CatalogOrigin;
  originBasis?: CatalogOriginBasis;
  catalogSource?: CatalogSourceRef;
};

export type SoftwareSourceRef = CatalogProvenanceRef & {
  sourceId: string;
  displayName: string;
  sourceKind: string;
  sourceRef: string;
  visibility: "public" | "authorized_only" | "unknown";
  providerId?: string;
  accountLogin?: string;
  verificationReason?: string;
  status: "public" | "authorized" | "signed_out" | "forbidden" | "expired" | "revoked" | "loading" | "ready" | "stale" | "unavailable" | "unknown";
  enabled: boolean | null;
  credentialHandlePresent: boolean;
  accessRefreshRequired?: boolean;
  catalogCache?: { cached: boolean; stale: boolean; fetchedAt?: string };
  verifiedAt?: string;
  entryCount?: number;
  availableActions: SoftwareSourceActionRef[];
};

export type SoftwareSourcesProjection = {
  status: "available" | "attention_required" | "unknown";
  entries: SoftwareSourceRef[];
  authorityBoundary?: {
    owner?: string;
    credentialValuesExposed?: boolean;
  };
};

export type PackageLocalInstallation = {
  installationId: string;
  kind: "owner_managed" | "uv_tool";
  version: string;
  mode: "installed" | "development";
  manager: "package_owner" | "uv";
  managementScope: "owner_only";
  locationRef: string;
  evidenceRef: string;
  sourceRevision?: string;
};

export type PackageSupplementalProfileRef = {
  profileId: string;
  labelI18n: AgentPackageLocalizedText;
  summaryI18n: AgentPackageLocalizedText;
  oci?: string;
  approximateDownloadBytes?: number;
  approximateUnpackedBytes?: number;
  handlerAvailable: boolean;
  installed: boolean;
  status: "installed" | "not_installed";
  installedBytes?: number;
  fileCount?: number;
  updatedAt?: string;
  canInstall: boolean;
  canUninstall: boolean;
};

export type AgentPackageLifecycleRef = CatalogProvenanceRef & {
  id: string;
  packageId: string;
  label: string;
  description: string;
  publisher: string;
  packageRole: string;
  /** Catalog admission and distribution are independent of product maturity. */
  softwareType?: SoftwareProductType | "unknown";
  catalogScope?: "software" | "dependency" | "unknown";
  localInstallations?: PackageLocalInstallation[];
  distributionChannel?: "release" | "development" | "unknown";
  managementScope?: "local_product" | "local_component" | "deployment_target" | "external_carrier" | "opl_packages" | "codex_plugin_manager";
  deploymentTarget?: "cloud" | "mobile" | "device" | "remote_service" | "local" | "unknown";
  iconRef?: string;
  iconUrl?: string;
  miniAppEntry?: { resourceUri: string; arguments: Record<string, string> };
  iconSourceCommit?: string;
  releaseChannel?: "preview" | "stable" | "unknown";
  roleGroup: "agent" | "workflow" | "supporting" | "other";
  official: boolean;
  displayNameI18n: AgentPackageLocalizedText;
  descriptionI18n: AgentPackageLocalizedText;
  sessionRoutingSummaryI18n: AgentPackageLocalizedText;
  defaultPrompts?: string[];
  requiredSkillIds: string[];
  optionalSkillRefs: string[];
  dependencies: AgentPackageDependencyRef[];
  /** Owner-projected reverse dependency refs used before disabling or removing a package. */
  requiredByPackageIds?: string[];
  installed: boolean | null;
  activated: boolean | null;
  appEnabled: boolean;
  readiness: AgentPackageReadinessRef;
  /** The version currently materialized on this carrier, when known. */
  installedVersion?: string;
  /** The version selected by the owner catalog for installation/update, when known. */
  availableVersion?: string;
  /** Release publication timestamp (UTC ISO-8601) from official catalog. */
  publishedAt?: string;
  /** Local installation timestamp (UTC ISO-8601) when installed. */
  installedAt?: string;
  /** Local last-update timestamp (UTC ISO-8601) when installed. */
  updatedAt?: string;
  /** Compressed archive download size in bytes when projected by catalog. */
  downloadBytes?: number;
  /** Unpacked directory size in bytes when installed or projected by catalog. */
  unpackedBytes?: number;
  /** Optional incremental/offline accelerator packs declared by the package manifest. */
  supplementalProfiles?: PackageSupplementalProfileRef[];
  /** Total installed bytes across active supplemental profiles when materialized locally. */
  supplementalInstalledBytes?: number;
  /**
   * Legacy display field retained for consumers that only need one version.
   * New UI should prefer installedVersion and availableVersion.
   */
  version?: string;
  versionKind?: "installed" | "available";
  currentness: string;
  sourceMode: string;
  /** Registry access is independent of local install and business runtime grants. */
  access?: AgentPackageAccessRef;
  installable?: boolean | null;
  installabilityReason?: string;
  automaticUpdate: boolean | null;
  homeShortcuts: AgentPackageShortcutRef[];
  recommendedActionId?: string;
  status: string;
  summary: string;
  sourceRef: string;
  sourceExplanation: string;
  searchMetadata: PackageLifecycleSearchMetadata;
  refs: PackageLifecycleDisplayRef[];
  details: PackageLifecycleDetailRef[];
  statusAxes: PackageLifecycleStatusAxis[];
  actions: PackageLifecycleActionRef[];
  authorityBoundary: string;
};

export type AgentPackageSelectionIntent = {
  kind: "agent_package_selection";
  selectionId: string;
  packageId: string;
  label: string;
  description: string;
  publisher: string;
  displayNameI18n: AgentPackageLocalizedText;
  descriptionI18n: AgentPackageLocalizedText;
  sessionRoutingSummaryI18n: AgentPackageLocalizedText;
  requiredSkillIds: string[];
  optionalSkillRefs: string[];
  readiness: AgentPackageReadinessRef;
  route?: AgentPackageRouteRef & { shortcutId: string };
  actions: PackageLifecycleActionRef[];
  recommendedActionId?: string;
  sourceRef: string;
};
