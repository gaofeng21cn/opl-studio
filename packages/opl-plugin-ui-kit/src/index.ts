export {
  Button,
  Checkbox,
  DisclosureRow,
  Input,
  Menu,
  Modal,
  Pill,
  RiskConfirmation,
  SegmentedControl,
  SegmentedTabs,
  StateDot,
  Switch,
  Tag,
  Tooltip,
  type ButtonVariant,
  type MenuEntry,
  type SegmentedControlOption,
  type SegmentedTab,
  type StateDotState,
  type TagTone
} from "@deepseek-ai/dsh-client-ui-primitives/client";
export {
  PluginErrorBoundary,
  type PluginErrorBoundaryProps
} from "./PluginErrorBoundary";
export {
  SettingRow,
  SettingsGroup,
  StatusPill,
  EmptyState
} from "./SettingsPrimitives";
export {
  OPL_SETTINGS_GROUP_DESTINATIONS,
  OPL_SETTINGS_GROUP_META,
  oplSettingsGroupSlotName,
  registerOplSettingsGroup,
  readOplSettingsGroupMeta,
  type OplSettingsGroupDestination,
  type OplSettingsGroupSlotName,
  type OplSettingsGroupMeta,
  type OplBillionContextPreferenceSnapshot,
  type OplComputerUseConsentMode,
  type OplComputerUsePermissionSnapshot,
  type OplComputerUseAppGrantSnapshot,
  type OplComputerUseStateSnapshot,
  type OplComputerUseActionRequestSnapshot,
  type OplSettingsGroupOwner,
  type OplSettingsGroupSlotRegistry
} from "./settingsSlots";
export {
  OPL_STUDIO_SHELL_SERVICE,
  useOplLocale,
  useOplStudioShellSnapshot,
  OplSettingsNavigationContext,
  useOplSettingsNavigation,
  type OplPluginShellSnapshot,
  type OplPluginShellService,
  type OplSettingsNavigationApi
} from "./hooks";
