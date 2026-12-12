import type { WorkbenchSettings } from "../settingsModel";

import { SettingsDestinationId } from "./types";
import { NavigationDestination, NavigationGroup } from "./presentation";

export const navigationCopy = {
  zh: {
    groups: {
      overview: "概览",
      account_models: "账户与模型",
      connections_deployment: "资料与连接",
      workspace: "工作区",
      agents_capabilities: "能力与指令",
      runtime_maintenance: "运行与维护",
      preferences: "偏好"
    },
    destinations: {
      overview: "概览",
      account: "账户与访问",
      models: "模型与执行",
      resources: "资料与连接",
      workspace: "工作目录",
      storage: "数据与存储",
      agents: "软件中心",
      capabilities: "能力配置",
      instructions: "指令",
      services: "服务状态",
      updates: "更新与修复",
      diagnostics: "日志与诊断",
      preferences: "偏好",
      about: "关于"
    }
  },
  en: {
    groups: {
      overview: "Overview",
      account_models: "Account & Models",
      connections_deployment: "Libraries & Connections",
      workspace: "Workspace",
      agents_capabilities: "Capabilities & Instructions",
      runtime_maintenance: "Runtime & Maintenance",
      preferences: "Preferences"
    },
    destinations: {
      overview: "Overview",
      account: "Account & Access",
      models: "Models & execution",
      resources: "Libraries & connections",
      workspace: "Working Directory",
      storage: "Data & Storage",
      agents: "Software Center",
      capabilities: "Capability settings",
      instructions: "Instructions",
      services: "Service Status",
      updates: "Updates & Repair",
      diagnostics: "Logs & Diagnostics",
      preferences: "Preferences",
      about: "About"
    }
  }
} as const;

export function navigationGroups(locale: WorkbenchSettings["locale"]): NavigationGroup[] {
  const copy = navigationCopy[locale];
  return [
    { id: "overview", label: copy.groups.overview, destinations: [{ id: "overview", label: copy.destinations.overview }] },
    {
      id: "account_models",
      label: copy.groups.account_models,
      destinations: [
        { id: "account", label: copy.destinations.account },
        { id: "models", label: copy.destinations.models }
      ]
    },
    {
      id: "connections_deployment",
      label: copy.groups.connections_deployment,
      destinations: [{ id: "resources", label: copy.destinations.resources }]
    },
    {
      id: "workspace",
      label: copy.groups.workspace,
      destinations: [
        { id: "workspace", label: copy.destinations.workspace },
        { id: "storage", label: copy.destinations.storage }
      ]
    },
    {
      id: "agents_capabilities",
      label: copy.groups.agents_capabilities,
      destinations: [
        { id: "capabilities", label: copy.destinations.capabilities },
        { id: "instructions", label: locale === "zh" ? "指令与上下文" : "Instructions & Context" }
      ]
    },
    {
      id: "runtime_maintenance",
      label: copy.groups.runtime_maintenance,
      destinations: [
        { id: "services", label: copy.destinations.services },
        { id: "updates", label: copy.destinations.updates },
        { id: "diagnostics", label: copy.destinations.diagnostics }
      ]
    },
    {
      id: "preferences",
      label: copy.groups.preferences,
      destinations: [{ id: "preferences", label: copy.destinations.preferences }]
    }
  ];
}

export function settingsDestinations(locale: WorkbenchSettings["locale"]): NavigationDestination[] {
  return [
    ...navigationGroups(locale).map((group) => ({
      id: group.destinations[0]!.id,
      label: group.label
    })),
    { id: "about", label: navigationCopy[locale].destinations.about }
  ];
}

export function settingsSubDestinations(
  primaryDestination: SettingsDestinationId,
  locale: WorkbenchSettings["locale"]
): NavigationDestination[] {
  return navigationGroups(locale)
    .find((group) => group.destinations[0]?.id === primaryDestination)
    ?.destinations ?? [{ id: "about", label: navigationCopy[locale].destinations.about }];
}

export const searchableSettings: Array<{ destination: SettingsDestinationId | "memory"; labels: [string, string]; keywords?: string }> = [
  { destination: "preferences", labels: ["语言", "Language"] },
  { destination: "preferences", labels: ["外观", "Appearance"], keywords: "theme dark light 主题 深色 浅色" },
  { destination: "preferences", labels: ["字号大小", "Font size"], keywords: "字体 字号" },
  { destination: "preferences", labels: ["任务完成通知", "Task completion notifications"] },
  { destination: "models", labels: ["任务权限", "Task permissions"], keywords: "执行前确认 审批 confirmation approval access" },
  { destination: "models", labels: ["自动安全审阅", "Auto Review"], keywords: "Auto Review 自动审阅 approval review 审批" },
  { destination: "models", labels: ["时间上下文", "Time context"], keywords: "时间 时区 timezone" },
  { destination: "preferences", labels: ["快捷键", "Keyboard shortcuts"], keywords: "热键 hotkey" },
  { destination: "preferences", labels: ["语音输入", "Voice input"], keywords: "听写 录音 dictation recording" },
  { destination: "resources", labels: ["资料库与账户授权", "Libraries and account access"], keywords: "Obsidian Markdown 资料 知识 邮箱 账户 授权 library account access" },
  { destination: "resources", labels: ["微信与远程连接", "Weixin & remote connections"], keywords: "wechat weixin 微信 扫码 PIN 远程 连接 配对 OPL Link companion" },
  { destination: "account", labels: ["余额", "Balance"], keywords: "账户 Gateway" },
  { destination: "account", labels: ["今日用量", "Usage today"], keywords: "令牌 tokens 费用 cost" },
  { destination: "account", labels: ["累计用量", "Total usage"] },
  { destination: "models", labels: ["模型", "Model"], keywords: "推理 reasoning 自动 auto" },
  { destination: "models", labels: ["启用自定义模型", "Enable custom models"], keywords: "自定义 第三方 高级 标准智能体 custom third-party advanced standard agents" },
  { destination: "instructions", labels: ["记忆与纠错", "Memory and corrections"], keywords: "记忆 memory context 上下文" },
  { destination: "workspace", labels: ["当前项目", "Current project"], keywords: "文件夹 folder" },
  { destination: "diagnostics", labels: ["应用日志", "Application logs"] },
  { destination: "diagnostics", labels: ["反馈摘要", "Feedback summary"], keywords: "诊断 diagnostics" },
];

export type SettingsPagePresentation = {
  eyebrow: string;
  description: string;
};

export const settingsPagePresentation: Record<SettingsDestinationId, { zh: SettingsPagePresentation; en: SettingsPagePresentation }> = {
  overview: {
    zh: { eyebrow: "设置总览", description: "查看工作环境是否就绪，处理需要注意的问题。" },
    en: { eyebrow: "Settings overview", description: "Check that your workspace is ready and resolve issues that need attention." }
  },
  account: {
    zh: { eyebrow: "账户与访问", description: "连接 OPL Gateway 或使用 API Key，查看账户与用量。" },
    en: { eyebrow: "Account & access", description: "Connect OPL Gateway or use an API key, and review your account and usage." }
  },
  models: {
    zh: { eyebrow: "账户与模型", description: "选择模型来源和推理强度。自动模式遵循 OPL 的模型策略，并显示实际生效结果。" },
    en: { eyebrow: "Account & models", description: "Choose the model source and reasoning effort. Auto follows the OPL model policy and shows the effective result." }
  },
  resources: {
    zh: { eyebrow: "资料与连接", description: "管理资料库和邮箱等外部服务连接；微信等远程接入和网页端访问切换下方分段即可。" },
    en: { eyebrow: "Libraries & connections", description: "Manage libraries and connected mailboxes or external services; switch to remote & web access below." }
  },
  workspace: {
    zh: { eyebrow: "工作区", description: "选择工作目录，确定项目文件的保存位置。" },
    en: { eyebrow: "Workspace", description: "Choose a working directory for your project files." }
  },
  storage: {
    zh: { eyebrow: "工作区 · 数据与存储", description: "查看本机数据占用，选择需要清理或保留的内容。" },
    en: { eyebrow: "Workspace · data & storage", description: "Review local storage and choose what to clean up or keep." }
  },
  agents: {
    zh: { eyebrow: "能力与指令 · 软件中心", description: "在软件中心管理智能体、版本和常用入口。" },
    en: { eyebrow: "Capabilities & instructions · Software Center", description: "Manage agents, versions and shortcuts in Software Center." }
  },
  capabilities: {
    zh: { eyebrow: "能力与指令", description: "配置内置技能、MCP 工具与桌面操控；扩展安装与版本更新请在软件中心管理。" },
    en: { eyebrow: "Capabilities & instructions", description: "Configure skills, MCP tools and Computer Use; manage extension installation and updates in Software Center." }
  },
  instructions: {
    zh: { eyebrow: "能力与指令 · 指令", description: "设置对话补充说明与工作上下文，管理新会话默认携带的背景信息。" },
    en: { eyebrow: "Capabilities & instructions · instructions", description: "Set additional conversation instructions and manage default workspace context for new chats." }
  },
  services: {
    zh: { eyebrow: "运行与维护", description: "检查本机助手、后台任务引擎和已接入运行环境的健康状态。" },
    en: { eyebrow: "Runtime & maintenance", description: "Check the health of the local assistant, background task engine, and connected runtimes." }
  },
  updates: {
    zh: { eyebrow: "运行与维护", description: "查看应用与组件当前版本状态，并前往软件中心检查更新或修复。" },
    en: { eyebrow: "Runtime & maintenance", description: "Review application and component update status, and jump to Software Center to update or repair." }
  },
  diagnostics: {
    zh: { eyebrow: "运行与维护", description: "查看日志和诊断信息，帮助定位或反馈问题。" },
    en: { eyebrow: "Runtime & maintenance", description: "Inspect logs and diagnostics to troubleshoot or report an issue." }
  },
  preferences: {
    zh: { eyebrow: "偏好", description: "调整语言、外观、字号、通知、快捷键和语音输入。" },
    en: { eyebrow: "Preferences", description: "Adjust language, appearance, font size, notifications, shortcuts, and voice input." }
  },
  about: {
    zh: { eyebrow: "关于", description: "查看版本、更新状态、安装指南和安全的反馈入口。" },
    en: { eyebrow: "About", description: "View the version, update status, installation guide, and a safe feedback entry point." }
  }
};

export function settingsPagePresentationFor(
  destination: SettingsDestinationId,
  locale: WorkbenchSettings["locale"],
  options?: { isDockerWebUi?: boolean }
): SettingsPagePresentation {
  if (destination === "capabilities" && options?.isDockerWebUi) {
    return locale === "zh"
      ? { eyebrow: "能力与指令", description: "配置内置技能与 MCP 工具；扩展安装与版本更新请在软件中心管理。" }
      : { eyebrow: "Capabilities & instructions", description: "Configure skills and MCP tools; manage extension installation and updates in Software Center." };
  }
  return settingsPagePresentation[destination][locale];
}
