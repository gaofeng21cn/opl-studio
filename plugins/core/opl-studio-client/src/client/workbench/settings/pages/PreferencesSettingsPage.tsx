import { Switch } from "@deepseek-ai/dsh-client-ui-primitives/client";
import { ShortcutSettings } from "../ShortcutSettings";
import { voiceRecognitionProvider } from "../../VoiceInput";


import { themeEn, themeZh } from "@gaofeng21cn/opl-dsh-adapters/dsh-locales";

import { StudioAppearanceRow, StudioFontSizeRow } from "../types";

import { SettingRow, SettingsGroup } from "../primitives";

import type { SettingsPageContext } from "../useSettingsPageContext";
export function PreferencesSettingsPage({ settings, renderSettingControl, onSettingChange, zh, carrierDiagnostics, setPermissionAcknowledged, setPermissionConfirmation, navigate, renderSettingsContributions, renderSettingsGroupSlot }: Pick<SettingsPageContext, "settings" | "renderSettingControl" | "onSettingChange" | "zh" | "setPermissionAcknowledged" | "setPermissionConfirmation" | "navigate" | "renderSettingsContributions" | "renderSettingsGroupSlot"> & { carrierDiagnostics?: SettingsPageContext["carrierDiagnostics"] }) {
      const themeCopy: Readonly<Record<string, string>> = settings.locale === "zh" ? themeZh : themeEn;
      const dockerWebui = carrierDiagnostics?.carrier === "docker_webui";

      return (
        <>
          <SettingsGroup title={settings.locale === "zh" ? "界面" : "Interface"}>
            <SettingRow label={settings.locale === "zh" ? "语言" : "Language"}>{renderSettingControl("locale")}</SettingRow>
            <div className="settings-appearance" data-slot="settings.general.item"><StudioAppearanceRow
              t={(key) => themeCopy[key] ?? key}
              setTheme={(theme) => onSettingChange("theme", theme)}
              useStore={(selector) => selector({ preference: settings.theme, revision: 0 })}
              actions={{ sync: () => undefined }}
            /></div>
            <div className="settings-font-size" data-slot="settings.general.item"><StudioFontSizeRow role="text" t={(key) => themeCopy[key] ?? key} setFontSize={(fontSize) => onSettingChange("fontSize", fontSize)} useStore={(selector) => selector({ fontSizes: { text: settings.fontSize, code: settings.fontSize, terminal: settings.fontSize }, fontFamilies: { text: "", code: "", terminal: "" }, revision: 0 })} actions={{ sync: () => undefined }} /></div>
          </SettingsGroup>
          <SettingsGroup title={settings.locale === "zh" ? "通知与会话" : "Notifications & sessions"}>
            <SettingRow label={settings.locale === "zh" ? "任务完成通知" : "Task completion notifications"}>{renderSettingControl("notificationEnabled")}</SettingRow>

            <SettingRow label={settings.locale === "zh" ? "新任务工作区" : "New task workspace"} detail={zh ? "跟随创建任务时选择的项目。" : "Uses the project selected when creating a task."}><button className="settings-inline-command" type="button" onClick={() => navigate("workspace")}>{zh ? "管理工作目录" : "Manage working directory"}</button></SettingRow>
          </SettingsGroup>
          <ShortcutSettings zh={zh} dockerWebui={dockerWebui} />
          <SettingsGroup title={zh ? "语音输入" : "Voice input"}><SettingRow label={zh ? "输入框听写" : "Composer dictation"} detail={voiceRecognitionProvider() ? (zh ? "启用后点击输入框麦克风。语音交由浏览器语音服务识别，识别文本只加入草稿，不自动发送。" : "Enable the composer microphone. Audio is processed by the browser speech service; text is added to the draft and never sent automatically.") : (zh ? "此运行环境未提供语音识别。可用系统听写，或在支持语音识别的浏览器中打开网页端。" : "Speech recognition is unavailable in this runtime. Use system dictation or open WebUI in a supporting browser.")}><Switch label={zh ? "输入框听写" : "Composer dictation"} disabled={!voiceRecognitionProvider()} checked={settings.voiceInput} onChange={value => onSettingChange("voiceInput", value)} /></SettingRow></SettingsGroup>
          {renderSettingsContributions?.("preferences")}
          {renderSettingsGroupSlot?.("preferences")}
        </>
      );

}
