export const codexWorkbenchStyleSettingsIntegration = `  /* OPL navigation content inside the unchanged DSH settings shell. */
  [data-shortcut-modal="settings"][role="dialog"] > nav { padding-bottom: 12px; border-inline-end: 0.5px solid var(--dsw-alias-border-l2); box-sizing: border-box; }
  [data-shortcut-modal="settings"] .settings-detail { height: auto; overflow: visible; }
  [data-shortcut-modal="settings"][role="dialog"] > nav button { min-height: 40px; height: auto; }
  [data-shortcut-modal="settings"][role="dialog"] > nav > .nav-list,
  [data-shortcut-modal="settings"][role="dialog"] > nav > div:last-child { flex: 1 1 auto; min-height: 0; }
  [data-shortcut-modal="settings"][role="dialog"] nav [class*="navList"] { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
  [data-shortcut-modal="settings"][role="dialog"] nav [class*="navList"] > button:has(.opl-settings-nav-label[data-opl-settings-auxiliary="about"]) { margin-top: auto; flex-shrink: 0; position: relative; }
  [data-shortcut-modal="settings"][role="dialog"] nav [class*="navList"] > button:has(.opl-settings-nav-label[data-opl-settings-auxiliary="about"])::before { content: ""; position: absolute; inset-inline: 10px; top: -5px; border-top: 0.5px solid var(--dsw-alias-border-l2); }
  .settings-state-notice { display: flex; align-items: center; gap: 10px; margin-bottom: 0; padding: 14px 16px; background: var(--dsw-alias-settings-card-fill); border: 0.5px solid var(--dsw-alias-settings-card-stroke); border-radius: var(--dsw-radius-xl); color: var(--opl-muted); }
  .settings-state-notice > svg { flex: none; }
  .settings-state-notice > span { flex: 1; }
  .settings-state-notice > button { flex: none; height: var(--opl-control-sm); min-height: var(--opl-control-sm); border: 0.5px solid transparent; box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-sm); padding: 0 12px; color: var(--dsw-alias-label-primary); background: transparent; font-size: var(--dsw-font-xxs-12-font-size); line-height: var(--dsw-font-xxs-12-line-height); font-weight: 500; }
  .settings-state-notice > button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
  .opl-settings-nav-label { display: flex; align-items: center; gap: 8px; min-width: 0; white-space: normal; line-height: var(--dsw-font-s-14-line-height); }
  .opl-settings-nav-label > svg { flex: none; }
  .opl-settings-trigger-cue { flex: none; margin-inline-start: auto; color: var(--dsw-alias-label-secondary); }
  .settings-font-size input[type="number"]::-webkit-inner-spin-button,
  .settings-font-size input[type="number"]::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
  .settings-detail-header, .settings-content { padding-left: 24px; padding-right: 24px; }
  .settings-mobile-nav { display: none; }
  .settings-detail-title-row { flex-wrap: nowrap; align-items: center; }
  .settings-subnav { max-width: 100%; overflow-x: auto; }
  .settings-subnav button { white-space: nowrap; }
  .agent-catalog-toolbar { flex-wrap: wrap; }
  .agent-catalog-toolbar .settings-search-field { flex: 1 1 190px; width: auto; }
  .workspace-file-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-block: 10px; }
  .workspace-file-selection { display: flex; flex-wrap: wrap; gap: 8px; overflow-wrap: anywhere; }
  .workspace-file-status { color: var(--opl-muted); overflow-wrap: anywhere; }
  .workspace-file-row.is-selected { background: var(--opl-hover); outline: 0.5px solid var(--opl-border); }
  .workspace-file-actions button { height: var(--opl-control-sm); min-height: var(--opl-control-sm); border: 0.5px solid transparent; box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3); background: transparent; color: var(--dsw-alias-label-primary); border-radius: var(--dsw-radius-sm); padding: 0 12px; font-size: var(--dsw-font-xxs-12-font-size); line-height: var(--dsw-font-xxs-12-line-height); font-weight: 500; }
  .workspace-file-actions button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
  @media (max-width: 640px) {
    [data-shortcut-modal="settings"][role="dialog"] { width: 100vw; max-width: 100vw; height: 100dvh; border-radius: 0; flex-direction: column; }
    [data-shortcut-modal="settings"][role="dialog"] > nav { width: 100%; padding: 12px 44px 8px 12px; gap: 0; }
    [data-shortcut-modal="settings"][role="dialog"] > nav > div:first-child { position: relative; width: auto; height: auto; overflow: visible; padding: 0 0 8px; }
    [data-shortcut-modal="settings"] .sss-wrap { margin-right: 34px; }
    [data-shortcut-modal="settings"] .sss-title { display: none; }
    [data-shortcut-modal="settings"][role="dialog"] > nav > div:last-child { display: none; }
    [data-shortcut-modal="settings"][role="dialog"] nav [class*="navList"] { flex-direction: row; }
    [data-shortcut-modal="settings"][role="dialog"] > nav button { flex: none; padding: 8px 10px; height: 38px; }
    .opl-settings-nav-label > svg { display: none; }
    .opl-settings-nav-label { white-space: nowrap; }
    [data-shortcut-modal="settings"][role="dialog"] > nav + div { min-height: 0; width: 100%; }
    [data-shortcut-modal="settings"][role="dialog"] > nav + div > div:first-child { position: absolute; right: 8px; top: 14px; height: auto; padding: 0; }
    .settings-detail-header { padding-top: 12px; padding-bottom: 16px; }
    .settings-detail-header, .settings-content { padding-left: 16px; padding-right: 16px; }
    .settings-detail-title-row { gap: 12px; }
    .settings-mobile-nav { display: block; padding: 12px 16px 0; }
    .settings-page[data-mobile-nav="categories"] .settings-detail-header,
    .settings-page[data-mobile-nav="categories"] .settings-content { display: none; }
    .settings-mobile-categories, .settings-mobile-destinations { display: grid; gap: 4px; }
    .settings-mobile-nav button { width: 100%; min-height: 40px; padding: 8px 12px; border: 0; border-radius: var(--dsw-radius-md, 12px); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; text-align: left; }
    .settings-mobile-nav button:hover, .settings-mobile-nav button[aria-current="true"], .settings-mobile-nav button[aria-current="page"], .settings-mobile-nav button[aria-selected="true"] { background: var(--dsw-alias-interactive-bg-active); }
    .settings-mobile-back { color: var(--dsw-alias-label-secondary) !important; }
    .settings-mobile-about { margin-top: 8px; border-top: 0.5px solid var(--dsw-alias-border-l2) !important; border-radius: 0 !important; }
    .settings-mobile-nav > strong { display: block; padding: 8px 12px; font-size: var(--dsw-font-s-14-font-size); font-weight: 500; }
    .settings-page .settings-subnav { display: none; }

    /* DSH mounts its settings dialog through a portal, outside the local
       settings slot root. Keep the same mobile layout for that shell. */
    /* DSH renders this panel in a body portal. Its accessible name is supplied
       by aria-labelledby, so data-shortcut-modal is the stable hook. */
    [data-shortcut-modal="settings"][role="dialog"] {
      width: 100vw !important;
      max-width: none !important;
      height: 100dvh !important;
      max-height: none !important;
      margin: 0 !important;
      border-radius: 0 !important;
      flex-direction: column !important;
    }
    [data-shortcut-modal="settings"][role="dialog"] > nav {
      width: 100%;
      height: auto;
      flex: none;
      padding: 12px 44px 8px 12px;
      gap: 0;
      overflow: visible;
    }
    [data-shortcut-modal="settings"][role="dialog"] > nav > div:last-child {
      display: none;
    }
    [data-shortcut-modal="settings"][role="dialog"] > nav button {
      width: auto;
      min-width: 0;
      flex: none;
      padding: 8px 10px;
      height: 38px;
    }
    [data-shortcut-modal="settings"][role="dialog"] > div:last-child {
      width: 100%;
      min-width: 0;
      min-height: 0;
      flex: 1 1 auto;
      overflow: hidden;
    }
    [data-shortcut-modal="settings"][role="dialog"] > div:last-child > * {
      min-width: 0;
    }
  }

  .feature-status-panel { margin-top: 24px; border-top: 0.5px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-primary); font-size: var(--dsw-font-s-14-font-size); line-height: var(--dsw-font-s-14-line-height); }
  .feature-status-panel header, .workspace-git-panel header { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
  .feature-status-panel summary { cursor: pointer; padding: 12px 0; }
  .feature-status-heading { font-weight: 400; }
  .feature-status-heading small { margin-left: 12px; }
  .feature-status-content { padding-bottom: 12px; }
  .feature-status-content > header { align-items: flex-start; margin-bottom: 12px; }
  .feature-status-content > header > p { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: var(--dsw-font-xxs-12-font-size); line-height: var(--dsw-font-xxs-12-line-height); }
  .feature-status-content > header > button { flex: none; margin: 0; }
  .feature-status-row { border-bottom: 0.5px solid var(--dsw-alias-border-l2); }
  .feature-status-row:last-child { border-bottom: 0; }
  .feature-status-row > summary strong { font-weight: 400; }
  .feature-status-row > summary span { margin-left: 12px; color: var(--dsw-alias-label-tertiary); font-size: var(--dsw-font-xxs-12-font-size); }
  .feature-status-source { color: var(--dsw-alias-label-secondary); font-size: var(--dsw-font-xxs-12-font-size); line-height: var(--dsw-font-xxs-12-line-height); }
  .feature-status-source dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 12px; }
  .feature-status-source dd { margin: 0; }
  .feature-status-panel p, .feature-status-panel dd { overflow-wrap: anywhere; }
  .feature-action { margin: 12px 0; }
  .feature-action label { display: block; margin: 6px 0; }
  .feature-action input { max-width: 100%; border: 0.5px solid var(--dsw-alias-border-l4); padding: 6px; }
  .feature-status-panel button, .workspace-git-panel button, .runtime-thread-links button { height: var(--opl-control-sm); min-height: var(--opl-control-sm); padding: 0 12px; border: 0.5px solid transparent; box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-sm); margin: 0; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: var(--dsw-font-xxs-12-font-size); line-height: var(--dsw-font-xxs-12-line-height); font-weight: 500; }
  .feature-status-panel button:hover:not(:disabled), .workspace-git-panel button:hover:not(:disabled), .runtime-thread-links button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
  .workspace-git-panel { min-width: 0; padding: 8px; }
  .workspace-git-panel pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 240px; overflow: auto; }
  .workspace-git-panel li { overflow-wrap: anywhere; }
  .feature-status-panel input { max-width: 100%; }
  .feature-status-content > input { width: 100%; padding: 8px 12px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; }

  /* Keep host-owned settings on the same DSH card and segmented control rhythm.
     Inside SettingsRoot (.options already supplies 24px horizontal padding), avoid
     doubling outer insets while retaining padding for standalone fixtures. */
  .settings-page .settings-detail-header { display: grid; gap: 8px; padding: 12px 24px 16px; width: 100%; max-width: none; }
  .settings-page .settings-detail-title-row { flex-direction: row; align-items: center; gap: 12px; }
  .settings-page .settings-detail-header h1 { color: var(--dsw-alias-label-primary); font-size: 18px; line-height: 28px; font-weight: 500; }
  .settings-page .settings-detail-description { color: var(--dsw-alias-label-secondary); font-size: var(--dsw-font-xs-13-font-size); line-height: var(--dsw-font-xs-13-line-height); text-wrap: pretty; }
  .settings-page .settings-capability-filters { display: flex; flex-wrap: wrap; gap: 4px; margin: 12px 0; }
  .settings-page .settings-capability-filters button { display: inline-flex; align-items: center; gap: 6px; padding: 0 10px; height: var(--opl-control-sm); min-height: var(--opl-control-sm); border: 0.5px solid transparent; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: var(--dsw-font-xs-13-font-size); }
  .settings-page .settings-capability-filters button:hover { background: var(--dsw-alias-interactive-bg-hover); }
  .settings-page .settings-capability-filters button[aria-pressed="true"] { background: var(--dsw-alias-interactive-bg-active); color: var(--dsw-alias-label-primary); }
  .settings-page .settings-capability-filters button > span { color: var(--dsw-alias-label-tertiary); font-size: var(--dsw-font-xxs-12-font-size); }
  .settings-page .settings-upstream-details { margin-top: 24px; border-top: 0.5px solid var(--dsw-alias-border-l2); padding-top: 12px; color: var(--dsw-alias-label-secondary); font-size: var(--dsw-font-xxs-12-font-size); line-height: var(--dsw-font-xxs-12-line-height); }
  .settings-page .settings-upstream-details > summary,
  .settings-page .settings-secondary-details > summary,
  .opl-plugin-updates-list > summary,
  .opl-software-attention > summary {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    list-style: none;
    cursor: pointer;
    color: var(--dsw-alias-label-secondary);
    font-size: var(--dsw-font-xxs-12-font-size);
    line-height: var(--dsw-font-xxs-12-line-height);
    padding: 8px 0;
  }
  .settings-page .settings-upstream-details > summary::-webkit-details-marker,
  .settings-page .settings-secondary-details > summary::-webkit-details-marker,
  .opl-plugin-updates-list > summary::-webkit-details-marker,
  .opl-software-attention > summary::-webkit-details-marker { display: none; }
  .settings-page .settings-upstream-details > summary::before,
  .settings-page .settings-secondary-details > summary::before,
  .opl-plugin-updates-list > summary::before,
  .opl-software-attention > summary::before {
    content: "";
    width: 6px;
    height: 6px;
    flex: none;
    border-right: 1.5px solid currentColor;
    border-bottom: 1.5px solid currentColor;
    transform: rotate(-45deg);
    transition: transform 140ms ease;
    margin-inline-start: 2px;
  }
  .settings-page .settings-upstream-details[open] > summary::before,
  .settings-page .settings-secondary-details[open] > summary::before,
  .opl-plugin-updates-list[open] > summary::before,
  .opl-software-attention[open] > summary::before { transform: rotate(45deg); }
  .settings-page .settings-upstream-details .settings-capability-row > summary { display: flex; justify-content: space-between; gap: 12px; }

  .settings-page .settings-content { display: flex; flex-direction: column; gap: 20px; padding: 0 24px 32px; width: 100%; max-width: none; }
  [data-shortcut-modal="settings"] .settings-page :is(.settings-detail-header, .settings-content) { padding-left: 0; padding-right: 0; }
  .settings-page .settings-group + .settings-group,
  .settings-page .gateway-identity + .settings-group,
  .settings-page .about-mark + .settings-group { margin-top: 0; }
  .settings-page .settings-group h2 { margin: 0; font-size: var(--dsw-font-xs-13-font-size); line-height: 22px; font-weight: 500; }
  .settings-page .settings-row { min-height: 48px; padding: 12px 0; gap: 16px; }
  .settings-page .settings-page-summary { min-height: 32px; margin-bottom: 0; padding-bottom: 8px; }
  .settings-page .feature-status-panel { margin-top: 16px; }
  .settings-page .workbench-services { margin-top: 0; }
  .settings-page .workbench-services > p { margin: 0 0 8px; color: var(--opl-muted); font-size: var(--opl-text-sm); }
  @media (max-width: 640px) {
    .settings-page .settings-detail-header,
    .settings-page .settings-content { padding-left: 16px; padding-right: 16px; }
    [data-shortcut-modal="settings"] .settings-page :is(.settings-detail-header, .settings-content) { padding-left: 0; padding-right: 0; }
  }

  /* DSH settings primitives apply inside the Portal and plugin contributions. */
  .settings-page .settings-issue { display: flex; align-items: flex-start; gap: 12px; padding: 12px 0; border-bottom: .5px solid var(--dsw-alias-border-l2); }
  .settings-page .settings-issue > svg { flex-shrink: 0; margin-top: 3px; color: var(--opl-warning); }
  .settings-page .settings-issue > div { flex: 1; min-width: 0; }
  .settings-page .settings-issue strong { font-size: var(--dsw-font-s-14-font-size); font-weight: 500; }
  .settings-page .settings-issue p, .settings-page .settings-inline-note { color: var(--dsw-alias-label-secondary); font-size: var(--dsw-font-xs-13-font-size); line-height: var(--dsw-font-xs-13-line-height); margin: 0; text-wrap: pretty; }
  .settings-page .settings-row-label small { text-wrap: pretty; }
  .settings-page .settings-quick-links { display: flex; gap: 8px; flex-wrap: wrap; padding-block: 10px; }
  .settings-page .settings-path { overflow-wrap: anywhere; }
  .settings-page button.settings-path { text-align: right; }
  .settings-page code.settings-path { display: inline-block; max-width: min(100%, 420px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; font-family: var(--ds-font-family-code); font-size: var(--dsw-font-xxs-12-font-size); color: var(--dsw-alias-label-secondary); vertical-align: bottom; }
  .settings-page .settings-support-link { display: flex; align-items: center; min-height: 44px; padding: 10px 0; color: var(--dsw-alias-label-primary); text-decoration: none; border-bottom: .5px solid var(--dsw-alias-border-l2); }
  .settings-page .settings-support-link:hover { text-decoration: underline; }
  .settings-page .settings-contribution-section { margin-top: 0; display: flex; flex-direction: column; gap: 10px; }
  .settings-page .settings-contribution-section > h2 { margin: 0; font-size: var(--dsw-font-xs-13-font-size); line-height: 22px; font-weight: 500; color: var(--dsw-alias-label-primary); }
  .settings-page .settings-contribution-package { border: 0.5px solid var(--dsw-alias-settings-card-stroke); border-radius: var(--dsw-radius-xl); padding: 14px 16px; box-shadow: none; background: var(--dsw-alias-settings-card-fill); }
  .settings-page .opl-contribution { background: transparent; border: 0; border-radius: 0; padding: 0; box-shadow: none; }
  .settings-page .settings-rows .opl-contribution { padding: 12px 0; }
  .settings-page .opl-contribution-header { margin-bottom: 10px; }
  .settings-page .opl-contribution-title { font-size: var(--dsw-font-s-14-font-size); font-weight: 500; }
  .settings-page .opl-contribution-title > svg { display: none; }
  .settings-page .opl-contribution-actions { display: flex; gap: 8px; flex-wrap: wrap; }
  .settings-page .opl-contribution-result h3 { display: flex; align-items: center; gap: 6px; font-size: var(--dsw-font-xs-13-font-size); line-height: 20px; font-weight: 500; margin: 14px 0 8px; color: var(--dsw-alias-label-primary); }
  .settings-page .opl-contribution-result h3 > svg { flex: none; color: var(--dsw-alias-label-secondary); }
  .settings-page .opl-contribution-result p { font-size: var(--dsw-font-xs-13-font-size); line-height: var(--dsw-font-xs-13-line-height); color: var(--dsw-alias-label-secondary); }
  .settings-page :is(button, input, select, textarea, summary, a):focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 3px; }
  .settings-page .settings-secondary-details { margin-block: 12px; }
  .settings-page .settings-action-receipt { padding-bottom: 12px; border-bottom: .5px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); font-size: var(--dsw-font-xs-13-font-size); line-height: var(--dsw-font-xs-13-line-height); }
  .settings-page .settings-action-receipt p { margin: 4px 0; overflow-wrap: anywhere; }
  .settings-page .settings-action-button, .settings-page .settings-inline-command { white-space: nowrap; }
  @media (max-width: 640px) {
    .settings-page .settings-issue { flex-wrap: wrap; }
    .settings-page .settings-issue > div { flex-basis: calc(100% - 40px); }
    .settings-page .settings-issue > button { margin-left: 28px; }
    .settings-page .settings-path { text-align: left; }
  }

  .settings-page .settings-inline-note { border: 0; border-radius: 0; padding: 0; background: transparent; }
  [data-shortcut-modal="settings"] .sss-item { gap: 10px; }
  [data-shortcut-modal="settings"] .sss-item-kind { font-size: var(--dsw-font-xxs-12-font-size); color: var(--dsw-alias-label-secondary); white-space: normal; text-align: right; }
  .settings-page .settings-row .settings-inline-command { background: transparent; border: 0; padding: 4px 8px; margin-inline-end: -8px; border-radius: var(--dsw-radius-sm); color: var(--dsw-alias-label-primary); text-decoration: underline; text-decoration-color: var(--dsw-alias-border-l4); text-underline-offset: 4px; cursor: pointer; }
  .settings-page .settings-row .settings-inline-command:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); text-decoration-color: currentColor; }
`;
