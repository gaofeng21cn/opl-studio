export const codexWorkbenchStyleApplicationManagement = `  .opl-app-management {
    min-width: 0;
    min-height: 100%;
    padding: 0;
  }

  .opl-app-management-header,
  .opl-app-management-title,
  .opl-app-management-environment,
  .opl-app-management-summary,
  .opl-app-management-resources .runtime-setting-control {
    display: flex;
    align-items: center;
  }

  .opl-app-management-status {
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }

  /* Widen Software Center container to 1120px for airy 2-column Liquid Glass Bento Grid */
  .opl-dsh-plugin-manager.opl-software-center [data-plugin-owner-panel] > *,
  .opl-dsh-plugin-manager.opl-software-center [data-plugin-body] > :not([data-plugin-bar]),
  .opl-dsh-plugin-manager.opl-software-center [data-plugin-bar] > header {
    max-width: 1120px;
  }

  .opl-dsh-plugin-manager.opl-software-center [data-plugin-bar] > header {
    gap: 12px 16px;
    align-items: center;
  }

  .opl-software-center [data-plugin-toolbar] {
    flex: 0 1 auto;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px 10px;
    max-width: 100%;
    box-sizing: border-box;
  }

  .opl-software-center [data-plugin-toolbar] > button,
  .opl-software-center [data-plugin-toolbar] > a {
    flex: 0 0 auto;
    white-space: nowrap;
  }

  .opl-dsh-plugin-manager.opl-software-center [data-plugin-bar][data-natural] [data-plugin-header-part="toolbar"] {
    min-width: max-content;
    max-width: 100%;
    overflow: visible;
  }

  /* Frosted Liquid Glass Overview Bar */
  .opl-app-management-summary,
  .opl-app-management-content,
  .opl-app-management-header,
  .opl-app-management-feedback,
  .opl-app-management-receipt {
    width: min(100%, 1120px);
    margin-right: auto;
    margin-left: auto;
  }

  .opl-app-management-summary {
    flex-wrap: wrap;
    gap: 8px 10px;
    margin-top: 12px;
    padding: 10px 14px;
    border-radius: 14px;
    border: 0.5px solid color-mix(in srgb, var(--dsw-alias-border-l2, var(--opl-border)) 80%, rgba(255, 255, 255, 0.28));
    background: linear-gradient(
      145deg,
      color-mix(in srgb, var(--dsw-alias-bg-layer-1) 86%, rgba(255, 255, 255, 0.34)),
      color-mix(in srgb, var(--dsw-alias-bg-layer-1) 94%, transparent)
    );
    backdrop-filter: blur(18px) saturate(140%);
    -webkit-backdrop-filter: blur(18px) saturate(140%);
    box-shadow:
      0 1px 0 0 rgba(255, 255, 255, 0.08) inset,
      0 6px 18px -10px rgba(15, 23, 42, 0.12);
    color: var(--opl-muted);
    font-size: var(--opl-text-xs);
    box-sizing: border-box;
  }

  .opl-app-management-status .opl-app-management-summary {
    margin: 4px 0 2px;
  }

  .opl-summary-env-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: 999px;
    corner-shape: round;
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--dsw-alias-label-primary);
    background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 11%, transparent);
    border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 24%, transparent);
  }

  .opl-summary-env-pill::before {
    content: "";
    width: 6px;
    height: 6px;
    border-radius: 50%;
    corner-shape: round;
    background: var(--dsw-alias-state-success-primary, #10b981);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-success-primary, #10b981) 20%, transparent);
  }

  .opl-summary-pills {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
  }

  .opl-app-management-summary button.opl-summary-filter {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 10px;
    border: 0.5px solid transparent;
    border-radius: 999px;
    corner-shape: round;
    background: transparent;
    text-decoration: none;
    font: inherit;
    color: var(--dsw-alias-label-secondary, var(--opl-muted));
    cursor: pointer;
    transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
  }

  .opl-app-management-summary button.opl-summary-filter strong {
    font-variant-numeric: tabular-nums;
    color: var(--dsw-alias-label-primary);
    font-weight: 600;
  }

  .opl-app-management-summary button.opl-summary-filter[data-tone="update"] {
    color: var(--dsw-alias-state-warn-label, #d97706);
    background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 10%, transparent);
  }

  .opl-app-management-summary button.opl-summary-filter[data-tone="update"] strong {
    color: inherit;
  }

  .opl-app-management-summary button.opl-summary-filter:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }

  .opl-app-management-summary button.opl-summary-filter[aria-pressed="true"] {
    color: var(--dsw-alias-label-primary);
    background: var(--dsw-alias-bg-base);
    border-color: var(--dsw-alias-border-l2, var(--opl-border));
    box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
    font-weight: 500;
  }

  .opl-app-management-summary button.opl-summary-link {
    padding: 4px 10px;
    border: 0.5px solid color-mix(in srgb, var(--dsw-alias-border-l2, var(--opl-border)) 90%, transparent);
    border-radius: 999px;
    corner-shape: round;
    background: color-mix(in srgb, var(--dsw-alias-bg-base) 72%, transparent);
    color: var(--dsw-alias-label-primary);
    font: inherit;
    font-weight: 500;
    text-decoration: none;
    cursor: pointer;
  }

  .opl-app-management-summary button.opl-summary-link[data-tone="update"] {
    border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 34%, transparent);
    background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 10%, transparent);
    color: var(--dsw-alias-state-business-primary, #2563eb);
  }

  .opl-app-management-summary button:focus-visible {
    outline: 2px solid var(--dsw-alias-label-primary);
    outline-offset: 2px;
  }

  .opl-app-management-summary .opl-software-observed {
    margin-inline-start: auto;
    display: inline-flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    color: var(--dsw-alias-label-tertiary, var(--opl-faint));
    font-variant-numeric: tabular-nums;
  }

  .opl-software-observed > [role="status"]:empty {
    position: absolute;
  }

  .opl-app-management-summary > span {
    min-width: 0;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .opl-dsh-plugin-manager {
    min-width: 0;
    height: 100%;
  }

  /* Category Groups & 2-Column Bento Liquid Glass Card Grid */
  .opl-software-center [data-plugin-owner-group] {
    gap: 12px;
  }

  .opl-software-center [data-plugin-owner-group] h3 {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 14px;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--dsw-alias-label-primary);
  }

  .opl-software-center [data-plugin-owner-group] > ul {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }

  @media (min-width: 900px) {
    .opl-software-center [data-plugin-owner-group] > ul {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 14px;
    }
  }

  /* Individual Bento Liquid Glass Software Card */
  .opl-software-center [data-plugin-owner-package] {
    margin: 0 !important;
    display: flex;
    flex-direction: column;
    justify-content: center;
    border-radius: 16px;
    border: 0.5px solid color-mix(in srgb, var(--dsw-alias-border-l2, var(--opl-border)) 82%, rgba(255, 255, 255, 0.22));
    background: linear-gradient(
      155deg,
      color-mix(in srgb, var(--dsw-alias-bg-layer-1) 88%, rgba(255, 255, 255, 0.36)),
      color-mix(in srgb, var(--dsw-alias-bg-layer-1) 95%, transparent)
    );
    backdrop-filter: blur(16px) saturate(135%);
    -webkit-backdrop-filter: blur(16px) saturate(135%);
    box-shadow:
      0 1px 0 0 rgba(255, 255, 255, 0.08) inset,
      0 6px 20px -12px rgba(15, 23, 42, 0.14);
    transition: transform 160ms cubic-bezier(0.22, 1, 0.36, 1), border-color 160ms ease, box-shadow 160ms ease, background-color 160ms ease;
  }

  @media (hover: hover) and (prefers-reduced-motion: no-preference) {
    .opl-software-center [data-plugin-owner-package]:hover {
      transform: translateY(-1.5px);
      border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3b82f6) 36%, var(--dsw-alias-border-l2));
      box-shadow:
        0 1px 0 0 rgba(255, 255, 255, 0.14) inset,
        0 12px 28px -14px rgba(15, 23, 42, 0.22);
    }
  }

  /* Card internal geometry: floating Liquid Glass squircle icon, readable 2-line body, stacked end controls */
  .opl-software-center [data-plugin-owner-package] > div:first-child {
    align-items: flex-start;
    gap: 14px;
    padding: 15px 16px;
  }

  /* Remove legacy double hairline border around Liquid Glass squircle icons */
  .opl-software-center [data-plugin-owner-package] > div:first-child > span:first-child {
    width: 46px;
    height: 46px;
    margin-top: 1px;
    border: 0 !important;
    border-radius: 12px;
    background: transparent !important;
    overflow: visible;
    filter: drop-shadow(0 4px 10px rgba(15, 23, 42, 0.12));
  }

  .opl-software-center [data-plugin-owner-package] > div:first-child > div:nth-child(2) {
    gap: 6px;
  }

  /* Allow readable 2-line descriptions on Bento cards */
  .opl-software-center [data-plugin-owner-package] span:has(> .opl-catalog-row-description) {
    -webkit-line-clamp: 2 !important;
    line-height: 1.48 !important;
    min-height: calc(13px * 1.48 * 2);
    color: var(--dsw-alias-label-secondary);
  }

  /* Stack status dot & primary action cleanly on the right edge of each Bento card */
  .opl-software-center [data-plugin-owner-package] > div:first-child > div:last-child {
    flex-direction: column;
    align-items: flex-end;
    justify-content: space-between;
    align-self: stretch;
    gap: 10px;
    margin-left: 4px;
  }

  /* Dismissible main-list error banner for DSH / npm plugin operations */
  .opl-catalog-error-banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px 16px;
    padding: 11px 14px;
    border-radius: 12px;
    border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-error-primary, #ef4444) 36%, transparent);
    background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #ef4444) 9%, var(--dsw-alias-bg-layer-1));
    color: var(--dsw-alias-label-primary);
    font-size: var(--dsw-font-xs-13-font-size);
    line-height: var(--dsw-font-xs-13-line-height);
  }

  .opl-catalog-error-banner > span {
    flex: 1 1 260px;
    min-width: 0;
  }

  .opl-dsh-plugin-manager [data-plugin-owner-package] span:has(> .opl-catalog-summary) { display: block; -webkit-line-clamp: unset; overflow: visible; }
  .opl-dsh-plugin-manager [data-plugin-owner-detail] .opl-catalog-id,
  .opl-dsh-plugin-manager [data-plugin-owner-detail] .opl-catalog-summary > .software-catalog-versions { display: none; }
  .opl-dsh-owner-section > button + h4 { margin-top: 24px; }
  .opl-dsh-owner-section .agent-package-row { background: transparent; border-radius: 0; border: 0; border-bottom: 0.5px solid var(--dsw-alias-border-l3); }
  .opl-catalog-summary { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  .opl-catalog-id { font-size: var(--dsw-font-xxs-12-font-size); line-height: var(--dsw-font-xxs-12-line-height); color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
  .opl-catalog-id > span { margin-right: 4px; }
  .opl-catalog-id code { font-size: inherit; font-variant-numeric: tabular-nums; }
  .opl-catalog-description { font-size: var(--dsw-font-xs-13-font-size); line-height: var(--dsw-font-xs-13-line-height); color: var(--dsw-alias-label-secondary); }
  .opl-catalog-summary .software-catalog-versions { display: flex; flex-wrap: wrap; gap: 6px 20px; padding: 3px 0 0; font-size: var(--dsw-font-xxs-12-font-size); line-height: var(--dsw-font-xxs-12-line-height); }
  .opl-catalog-summary .software-catalog-versions > span { display: inline-flex; gap: 7px; align-items: baseline; }
  .opl-catalog-summary .software-catalog-versions strong { font-size: var(--dsw-font-xxs-12-font-size); font-weight: 500; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-primary); }
  .opl-catalog-summary .software-catalog-versions strong[data-unknown] { font-weight: 400; color: var(--dsw-alias-label-secondary); }

  /* Sleek Filter & Sort Control Bar */
  .opl-dsh-owner-filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .opl-dsh-owner-filters > :first-child { flex: 1 1 260px; min-width: 180px; }
  .opl-dsh-owner-filters input { width: 100%; }
  .opl-dsh-owner-filters input::placeholder { color: var(--dsw-alias-label-secondary); opacity: 1; }
  .opl-dsh-owner-filters select {
    appearance: none;
    -webkit-appearance: none;
    min-height: 32px;
    border: 0.5px solid var(--dsw-alias-border-l3);
    border-radius: 10px;
    background-color: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 88%, var(--dsw-alias-bg-base));
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%238c8c8c' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 10px center;
    background-size: 12px 12px;
    color: var(--dsw-alias-label-primary);
    font-size: var(--dsw-font-xs-13-font-size);
    padding: 4px 28px 4px 11px;
    cursor: pointer;
    transition: border-color 140ms ease, background-color 140ms ease;
  }

  .opl-dsh-owner-filters select:hover {
    border-color: var(--dsw-alias-border-l2);
  }

  .opl-dsh-owner-section { min-width: 0; font-size: var(--dsw-font-xs-13-font-size); line-height: var(--dsw-font-xs-13-line-height); color: var(--dsw-alias-label-secondary); }
  .opl-dsh-plugin-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
  .opl-software-installation { padding: 14px 0; margin-top: 8px; border-top: 0.5px solid var(--dsw-alias-border-l3); }
  .opl-software-installation-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 10px; }
  .opl-software-installation-heading strong { color: var(--dsw-alias-label-primary); font-weight: 500; font-variant-numeric: tabular-nums; }
  .opl-software-installation-heading > span:last-child { margin-left: auto; font-size: var(--dsw-font-xxs-12-font-size); }
  .opl-software-installation-actions { display: flex; flex-wrap: wrap; gap: 8px; }
  .opl-software-installation code { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
  .opl-dsh-owner-section h4 { margin: 0 0 12px; font-size: var(--dsw-font-xs-13-font-size); font-weight: 600; color: var(--dsw-alias-label-primary); }
  .opl-dsh-owner-section p { margin: 0 0 12px; }
  .opl-dsh-owner-section dl { display: grid; gap: 10px; margin: 0 0 16px; }
  .opl-dsh-owner-section dl > div { display: grid; grid-template-columns: 128px minmax(0, 1fr); gap: 12px; }
  .opl-dsh-owner-section dt { color: var(--dsw-alias-label-tertiary); }
  .opl-dsh-owner-section dd { margin: 0; overflow-wrap: anywhere; color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }
  .opl-dsh-owner-shortcut { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-block: 8px; }

  @media (max-width: 680px) {
    .opl-dsh-plugin-manager .page { --plugin-page-inset: 16px; }
    .opl-dsh-plugin-manager .pageBody { width: 100%; margin-inline: 0; padding-inline: 0; }
    .opl-dsh-owner-filters { width: 100%; }
    .opl-dsh-owner-filters > :first-child { flex-basis: 100%; }
    .opl-dsh-plugin-manager [data-plugin-owner-package] > div:first-child { display: grid; grid-template-columns: 40px minmax(0, 1fr); gap: 10px 12px; align-items: start; padding: 14px; }
    .opl-dsh-plugin-manager [data-plugin-owner-package] > div:first-child > span:first-child { width: 40px; height: 40px; }
    .opl-dsh-plugin-manager [data-plugin-owner-package] > div:first-child > div:last-child { grid-column: 2; flex-direction: row; align-items: center; justify-content: flex-start; flex-wrap: wrap; margin-left: 0; }
    .opl-dsh-plugin-manager [data-plugin-owner-package] button[aria-describedby] { white-space: normal; text-overflow: clip; overflow-wrap: anywhere; }
    .opl-catalog-summary .software-catalog-versions { gap: 4px 16px; }
    .opl-dsh-owner-section dl > div { grid-template-columns: 96px minmax(0, 1fr); }
    .opl-dsh-owner-filters .segmented-control { flex: 1 1 auto; }
    .opl-dsh-owner-filters select { flex: 1 1 auto; max-width: 100%; }
  }

  .opl-app-management-header {
    justify-content: space-between;
    gap: 24px;
    margin: 0 auto;
  }

  .opl-app-management-title {
    gap: 9px;
  }

  .opl-app-management-title svg {
    color: var(--opl-muted);
  }

  .opl-app-management-title h1 {
    margin: 0;
    font-size: var(--opl-text-xl);
    font-weight: var(--opl-weight-semibold);
    line-height: var(--opl-leading-tight);
  }

  .opl-app-management-header > div:first-child > p {
    max-width: 680px;
    margin: 8px 0 0;
    color: var(--opl-muted);
    font-size: var(--opl-text-sm);
    line-height: var(--opl-leading-relaxed);
  }

  .opl-app-management-environment {
    flex: 0 0 auto;
    gap: 8px;
    color: var(--opl-muted);
    font-size: var(--opl-text-xs);
    white-space: nowrap;
  }

  .opl-app-management-environment > span {
    color: var(--opl-faint);
  }

  .opl-app-management-environment strong {
    color: var(--opl-text);
    font-weight: var(--opl-weight-medium);
  }

  .opl-app-management-environment .settings-icon-button {
    margin-left: 4px;
  }

  .opl-app-management-feedback,
  .opl-app-management-receipt {
    margin: 10px auto 0;
    color: var(--opl-muted);
    font-size: var(--opl-text-sm);
    line-height: var(--opl-leading-normal);
  }

  .opl-app-management-feedback {
    padding: 10px 14px;
    border-radius: 12px;
    border: 0.5px solid var(--opl-border);
    background: var(--dsw-alias-bg-layer-1);
    box-sizing: border-box;
  }

  .opl-app-management-feedback[data-tone="success"] {
    color: var(--opl-success);
    border-color: color-mix(in srgb, var(--opl-success) 32%, var(--opl-border));
  }

  .opl-app-management-feedback[data-tone="attention"] {
    color: var(--opl-warning);
    border-color: color-mix(in srgb, var(--opl-warning) 36%, var(--opl-border));
  }

  .opl-app-management-receipt {
    padding: 10px 14px;
    border-radius: 12px;
    border: 0.5px solid var(--opl-border);
    background: var(--dsw-alias-bg-layer-1);
    box-sizing: border-box;
  }

  .opl-app-management-receipt summary {
    cursor: pointer;
    color: var(--opl-text);
  }

  .opl-app-management-receipt p {
    margin: 6px 0 0;
  }

  .opl-app-management-receipt small {
    display: block;
    margin-top: 6px;
    color: var(--opl-faint);
  }

  .opl-app-management-tabs {
    gap: 4px;
    margin-top: 20px;
    border-bottom: 0.5px solid var(--opl-border);
  }

  .opl-app-management-tabs button {
    min-height: 36px;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 0 12px;
    border: 0;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--opl-muted);
    font-size: var(--opl-text-sm);
  }

  .opl-app-management-tabs button:hover {
    color: var(--opl-text);
    background: var(--opl-hover);
  }

  .opl-app-management-tabs button[aria-selected="true"] {
    border-bottom-color: var(--opl-text);
    color: var(--opl-text);
  }

  .opl-app-management-tabs button:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--opl-text) 38%, transparent);
    outline-offset: -2px;
  }

  .opl-app-management-content {
    padding-top: 20px;
  }

  .opl-app-management-content > section > .settings-page,
  .opl-app-management-content > section > .settings-page-summary,
  .opl-app-management-content > section > .settings-group {
    width: 100%;
  }

  .opl-app-management-content > section > .settings-page {
    padding: 0;
  }

  .opl-app-management-content > section > .settings-page .settings-page-summary {
    margin-top: 0;
  }

  .opl-app-management .agent-catalog-heading {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 20px;
    margin: 0 0 14px;
  }

  .opl-app-management .agent-catalog-heading h2 {
    margin: 0;
    color: var(--opl-text);
    font-size: var(--opl-text-lg);
    font-weight: var(--opl-weight-semibold);
    line-height: var(--opl-leading-tight);
  }

  .opl-app-management .agent-catalog-heading p {
    max-width: 680px;
    margin: 5px 0 0;
    color: var(--opl-muted);
    font-size: var(--opl-text-xs);
    line-height: var(--opl-leading-relaxed);
  }

  .opl-app-management .agent-catalog-source {
    flex: 0 0 auto;
    color: var(--opl-faint);
    font-size: var(--opl-text-xs);
    white-space: nowrap;
  }

  .opl-app-management .agent-catalog-inventory {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 18px;
    margin: 0 0 16px;
    padding: 10px 0;
    border-block: 0.5px solid var(--opl-border);
    color: var(--opl-muted);
    font-size: var(--opl-text-xs);
  }

  .opl-app-management .agent-catalog-inventory span {
    display: inline-flex;
    align-items: baseline;
    gap: 5px;
  }

  .opl-app-management .agent-catalog-inventory strong {
    color: var(--opl-text);
    font-size: var(--opl-text-sm);
    font-weight: var(--opl-weight-semibold);
    font-variant-numeric: tabular-nums;
  }

  .opl-app-management .agent-catalog-inventory .has-update {
    color: var(--opl-warning);
  }

  .opl-app-management .agent-catalog-inventory .has-update strong {
    color: var(--opl-warning);
  }

  .opl-software-sources {
    min-width: 0;
  }

  .opl-software-sources-heading {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 20px;
    margin: 0 0 16px;
  }

  .opl-software-sources-heading h2,
  .opl-software-sources-empty h3 {
    margin: 0;
    color: var(--opl-text);
    font-size: var(--opl-text-lg);
    font-weight: var(--opl-weight-semibold);
    line-height: var(--opl-leading-tight);
  }

  .opl-software-sources-heading p,
  .opl-software-sources-empty p,
  .opl-software-sources-note {
    max-width: 680px;
    margin: 6px 0 0;
    color: var(--opl-muted);
    font-size: var(--opl-text-xs);
    line-height: var(--opl-leading-relaxed);
  }

  .opl-software-source-list {
    display: grid;
    gap: 12px;
  }

  .opl-software-source {
    min-width: 0;
    padding: 16px 18px;
    border-radius: 14px;
    border: 0.5px solid color-mix(in srgb, var(--opl-border) 84%, rgba(255, 255, 255, 0.2));
    background: var(--dsw-alias-bg-layer-1);
    box-shadow: 0 4px 16px -10px rgba(15, 23, 42, 0.1);
  }

  .opl-software-source[aria-busy="true"] {
    opacity: .72;
  }

  .opl-software-source-heading,
  .opl-software-source-footer,
  .opl-software-source-actions,
  .opl-software-source-meta {
    display: flex;
    align-items: center;
  }

  .opl-software-source-heading {
    justify-content: space-between;
    gap: 16px;
  }

  .opl-software-source-heading h3 {
    margin: 0;
    color: var(--opl-text);
    font-size: var(--opl-text-sm);
    font-weight: var(--opl-weight-semibold);
  }

  .opl-software-source-meta {
    flex-wrap: wrap;
    gap: 5px 12px;
    margin-top: 4px;
    color: var(--opl-faint);
    font-size: var(--opl-text-xs);
  }

  .opl-software-source-description {
    max-width: 720px;
    margin: 10px 0 0;
    color: var(--opl-muted);
    font-size: var(--opl-text-xs);
    line-height: var(--opl-leading-relaxed);
  }

  .opl-software-source-location {
    min-width: 0;
    margin-top: 7px;
    color: var(--opl-faint);
    font-size: var(--opl-text-xs);
  }

  .opl-software-source-location a {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    max-width: 100%;
    color: var(--opl-muted);
  }

  .opl-software-source-location a span,
  .opl-software-source-location code {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .opl-software-source-footer {
    justify-content: space-between;
    gap: 16px;
    margin-top: 12px;
  }

  .opl-software-source-checked {
    color: var(--opl-faint);
    font-size: var(--opl-text-xs);
  }

  .opl-software-source-actions {
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 6px;
  }

  .opl-software-source-advanced {
    margin-top: 10px;
    padding-top: 10px;
    border-top: 0.5px solid var(--opl-border);
  }

  .opl-software-source-form {
    max-width: 620px;
    margin-top: 8px;
    color: var(--opl-muted);
    font-size: var(--opl-text-xs);
  }

  .opl-software-source-form label {
    display: block;
    color: var(--opl-text);
    font-weight: var(--opl-weight-medium);
  }

  .opl-software-source-form p {
    margin: 4px 0 8px;
    line-height: var(--opl-leading-relaxed);
  }

  .opl-software-source-form > div {
    display: flex;
    gap: 8px;
  }

  .opl-software-source-form select {
    min-width: 0;
    flex: 1;
    padding: 7px 9px;
    border: 0.5px solid var(--opl-border);
    border-radius: 8px;
    background: var(--opl-canvas);
    color: var(--opl-text);
    font: inherit;
  }

  .opl-software-source-form select:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--opl-text) 38%, transparent);
    outline-offset: 1px;
  }

  .opl-software-source-error {
    color: var(--opl-warning);
  }

  .opl-software-sources-empty {
    padding: 20px 0;
  }

  .opl-software-sources-note {
    margin-top: 14px;
  }

  .opl-app-management-resources {
    min-width: 0;
  }

  .opl-app-management-resources .settings-group + .settings-group {
    margin-top: 28px;
  }

  .opl-app-management-resources .settings-inline-note {
    margin: 0 0 8px;
  }

  .opl-app-management-resources .runtime-setting-control {
    flex-wrap: wrap;
  }

  .opl-app-management-resource-details {
    flex-basis: 100%;
    min-width: 220px;
    margin-top: 2px;
    color: var(--opl-muted);
    font-size: var(--opl-text-xs);
    text-align: left;
  }

  .opl-app-management-resource-details summary {
    width: fit-content;
    cursor: pointer;
    color: var(--opl-muted);
  }

  .opl-app-management-resource-details summary:hover {
    color: var(--opl-text);
  }

  .opl-app-management-resource-details dl {
    display: grid;
    gap: 4px;
    margin: 8px 0 0;
  }

  .opl-app-management-resource-details dl > div {
    display: grid;
    grid-template-columns: minmax(110px, 0.7fr) minmax(0, 1.3fr);
    gap: 10px;
  }

  .opl-app-management-resource-details dt {
    color: var(--opl-faint);
  }

  .opl-app-management-resource-details dd {
    margin: 0;
    overflow-wrap: anywhere;
    color: var(--opl-muted);
  }

  .opl-resource-details summary { cursor: pointer; }
  .opl-resource-intro { margin: 0 0 24px; max-width: 72ch; color: var(--opl-muted); font-size: var(--opl-text-sm); line-height: var(--opl-leading-relaxed); }
  .opl-resource-section { margin: 30px 0; }
  .opl-resource-section-heading h2 { margin: 0; font-size: var(--opl-text-lg); font-weight: var(--opl-weight-semibold); }
  .opl-resource-section-heading p, .opl-resource-group-heading p { margin: 5px 0 12px; max-width: 72ch; color: var(--opl-muted); font-size: var(--opl-text-sm); line-height: var(--opl-leading-relaxed); }
  .opl-resource-section > .settings-group { margin-top: 18px; }
  .opl-resource-group-heading { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; }
  .opl-resource-group-heading > p { flex: 1; }
  .opl-resource-group-heading > .runtime-setting-control { flex: 0 0 auto; }
  .opl-app-management-resources .opl-software-attention a { color: var(--opl-text); text-decoration: underline; text-underline-offset: 3px; }
  .opl-shared-resource-list { min-width: 0; }
  .opl-shared-resource-row { padding: 16px 0; border-top: 0.5px solid var(--opl-border); }
  .opl-shared-resource-row[data-focused] { outline: 2px solid var(--opl-accent); outline-offset: 4px; }
  .opl-shared-resource-heading, .opl-shared-resource-footer { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
  .opl-shared-resource-heading > div { min-width: 0; }
  .opl-shared-resource-heading h3 { margin: 0; font-size: var(--opl-text-sm); font-weight: var(--opl-weight-semibold); overflow-wrap: anywhere; }
  .opl-shared-resource-heading p { margin: 5px 0 0; color: var(--opl-muted); font-size: var(--opl-text-xs); line-height: var(--opl-leading-relaxed); overflow-wrap: anywhere; }
  .opl-shared-resource-footer { margin-top: 12px; align-items: center; }
  .opl-shared-resource-footer > span { color: var(--opl-muted); font-size: var(--opl-text-xs); }
  .opl-resource-details { margin-top: 12px; color: var(--opl-muted); font-size: var(--opl-text-xs); }
  .opl-resource-details summary { width: fit-content; }
  .opl-resource-details dl { display: grid; gap: 6px; margin: 10px 0; }
  .opl-resource-details dl > div { display: grid; grid-template-columns: minmax(100px, .4fr) minmax(0, 1fr); gap: 12px; }
  .opl-resource-details dd { margin: 0; overflow-wrap: anywhere; }
  .opl-resource-form { margin: 18px 0 8px; padding-top: 20px; border-top: 0.5px solid var(--opl-border); max-width: 720px; color: var(--opl-text); font-size: var(--opl-text-sm); }
  .opl-resource-form-heading { display: flex; justify-content: space-between; align-items: center; gap: 16px; margin-bottom: 18px; }
  .opl-resource-form h3 { margin: 0; font-size: var(--opl-text-sm); font-weight: var(--opl-weight-semibold); }
  .opl-resource-form > label, .opl-resource-form .opl-resource-details > label { display: grid; gap: 7px; margin: 14px 0; }
  .opl-resource-form input:not([type="checkbox"]), .opl-resource-form select { min-width: 0; width: 100%; box-sizing: border-box; padding: 9px 10px; border: 0.5px solid var(--opl-border); border-radius: var(--dsw-radius-sm); background: var(--opl-canvas); color: var(--opl-text); font: inherit; }
  .opl-resource-form input::placeholder { color: var(--opl-muted); }
  .opl-resource-form :is(input, select, button, summary):focus-visible, .opl-resource-details summary:focus-visible { outline: 2px solid color-mix(in srgb, var(--opl-text) 55%, transparent); outline-offset: 2px; }
  .opl-resource-form input[type="checkbox"] { accent-color: var(--opl-text); width: 16px; height: 16px; }
  .opl-resource-form fieldset { min-width: 0; margin: 22px 0 0; padding: 0; border: 0; }
  .opl-resource-form legend { padding: 0; font-weight: var(--opl-weight-medium); }
  .opl-resource-form fieldset > p { margin: 6px 0 12px; color: var(--opl-muted); line-height: var(--opl-leading-relaxed); }
  .opl-resource-consumers > div { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 18px; min-height: 40px; border-bottom: 0.5px solid var(--opl-border); }
  .opl-resource-consumers label { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .opl-resource-consumers label:first-child { flex: 1; }
  .opl-resource-consumers label > span { overflow-wrap: anywhere; }
  .opl-resource-consumers label:last-child { color: var(--opl-muted); font-size: var(--opl-text-xs); flex: 0 0 auto; }
  .opl-resource-form-actions { display: flex; justify-content: flex-end; margin-top: 18px; }
  .opl-resource-form-error { color: var(--opl-warning); line-height: var(--opl-leading-relaxed); }
  @media (max-width: 680px) {
    .opl-resource-group-heading, .opl-shared-resource-footer { flex-direction: column; gap: 10px; align-items: flex-start; }
    .opl-resource-group-heading > p { margin-bottom: 0; }
    .opl-resource-group-heading { margin-bottom: 16px; }
    .opl-resource-form-actions { justify-content: flex-start; }
    .opl-app-management-resources .runtime-setting-control { justify-content: flex-start; }
  }

  @media (max-width: 680px) {
    .opl-app-management {
      padding: 0;
    }

    .opl-app-management-header {
      align-items: flex-start;
      flex-direction: column;
      gap: 12px;
    }

    .opl-app-management-environment {
      width: 100%;
      justify-content: flex-start;
    }

    .opl-app-management-status .opl-app-management-summary { gap: 6px 10px; }
    .opl-app-management-summary .opl-software-observed { margin-inline-start: 0; }
    .opl-app-management-status .opl-app-management-summary > span { min-width: 0; }
    .opl-dsh-owner-filters { align-items: stretch; }
    .opl-dsh-owner-filters > input { flex-basis: 100%; min-width: 0; }
    .opl-dsh-owner-filters select { max-width: 100%; }

    .opl-app-management-tabs {
      overflow-x: auto;
    }

    .opl-app-management-tabs button {
      flex: 0 0 auto;
    }

    .opl-app-management .agent-catalog-heading {
      flex-direction: column;
      gap: 5px;
    }

    .opl-app-management .agent-catalog-source {
      white-space: normal;
    }

    .opl-software-sources-heading,
    .opl-software-source-footer {
      align-items: flex-start;
      flex-direction: column;
    }

    .opl-software-source-actions {
      justify-content: flex-start;
    }
  }
  @media (max-width: 480px) {
    .opl-app-management-tabs button { flex: 1 0 auto; padding-inline: 8px; }
    .opl-app-management-tabs button svg { display: none; }
  }

  /* Pill Scope Switcher & Crisp Metadata Chips */
  .opl-catalog-controls { display: grid; gap: 12px; }
  .opl-catalog-scope { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; }
  .opl-catalog-scope-options {
    display: flex;
    flex-wrap: nowrap;
    overflow-x: auto;
    max-width: 100%;
    gap: 3px;
    padding: 4px;
    border-radius: 12px;
    border: 0.5px solid color-mix(in srgb, var(--dsw-alias-border-l3) 80%, transparent);
    background: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover) 82%, transparent);
  }
  .opl-catalog-scope-options button {
    position: relative;
    flex: none;
    border-radius: 9px;
    background: transparent;
    border-color: transparent;
    color: var(--dsw-alias-label-secondary);
  }
  .opl-catalog-scope-options button[aria-pressed="true"] {
    background: var(--dsw-alias-bg-layer-1);
    border-color: var(--dsw-alias-border-l2, var(--dsw-alias-border-l3));
    color: var(--dsw-alias-label-primary);
    box-shadow: 0 1px 4px rgba(15, 23, 42, 0.08);
    font-weight: 600;
  }
  .opl-catalog-scope p { margin: 0; color: var(--dsw-alias-label-secondary); font-size: var(--dsw-font-xs-13-font-size); line-height: var(--dsw-font-xs-13-line-height); }
  .opl-catalog-more { position: relative; }
  .opl-catalog-more > summary { list-style: none; cursor: pointer; display: inline-flex; align-items: center; min-height: 28px; padding: 0 10px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-md); font-size: var(--dsw-font-xs-13-font-size); color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); }
  .opl-catalog-more > summary::-webkit-details-marker { display: none; }
  .opl-catalog-more-menu { position: absolute; inset-inline-end: 0; top: calc(100% + 4px); z-index: 20; min-width: max-content; padding: 6px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); box-shadow: 0 8px 24px rgb(0 0 0 / 0.14); display: grid; gap: 4px; }
  .opl-catalog-external-status { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; color: var(--dsw-alias-label-secondary); font-size: var(--dsw-font-xs-13-font-size); }
  .opl-catalog-external-status > span { flex: 1; }

  /* Bento Card Metadata Pill Row */
  .opl-catalog-row-facts {
    flex-basis: 100%;
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 5px 6px;
    margin-top: 2px;
    color: var(--dsw-alias-label-secondary);
    font-size: 11.5px;
    line-height: 16px;
    font-variant-numeric: tabular-nums;
  }

  .opl-catalog-cell-type {
    display: inline-flex;
    align-items: center;
    padding: 1.5px 7px;
    border-radius: 6px;
    font-weight: 500;
    color: var(--dsw-alias-label-secondary);
    background: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover) 95%, transparent);
  }

  .opl-catalog-cell-version,
  .opl-catalog-cell-meta,
  .opl-catalog-cell-badge {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 1.5px 7px;
    border-radius: 6px;
    white-space: nowrap;
    border: 0.5px solid color-mix(in srgb, var(--dsw-alias-border-l3) 72%, transparent);
    background: color-mix(in srgb, var(--dsw-alias-bg-base) 58%, transparent);
    color: var(--dsw-alias-label-primary);
  }

  .opl-catalog-cell-version::before,
  .opl-catalog-cell-meta::before {
    content: attr(data-label);
    color: var(--dsw-alias-label-tertiary);
    font-weight: 400;
    margin-right: 2px;
  }

  .opl-catalog-cell-version[data-tone="update"] {
    border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 42%, transparent);
    background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 12%, transparent);
    color: var(--dsw-alias-state-warn-label, #d97706);
    font-weight: 600;
  }

  .opl-catalog-cell-version[data-tone="update"]::before {
    color: inherit;
    opacity: 0.85;
  }

  .opl-catalog-cell-badge {
    border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 30%, transparent);
    background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 10%, transparent);
    color: var(--dsw-alias-state-business-primary, #2563eb);
    font-weight: 500;
  }

  .opl-catalog-state {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--dsw-alias-label-secondary);
    font-size: 11.5px;
    line-height: 16px;
    white-space: nowrap;
  }

  .opl-catalog-state[data-state="update_available"] {
    color: var(--dsw-alias-state-warn-label, #d97706);
    font-weight: 500;
  }

  .opl-catalog-row-actions { display: inline-flex; align-items: center; }
  .opl-software-center:has([data-plugin-owner-detail]) .opl-catalog-controls { display: none; }
  .opl-software-source-group + .opl-software-source-group { margin-top: 32px; }
  .opl-software-source-group-heading { margin-bottom: 16px; }
  .opl-software-source-group-heading h2 { margin: 0; font-size: var(--dsw-font-s-14-font-size); font-weight: 600; color: var(--dsw-alias-label-primary); }
  .opl-software-source-group-heading p { max-width: 72ch; margin: 7px 0 0; font-size: var(--dsw-font-xs-13-font-size); line-height: var(--dsw-font-xs-13-line-height); color: var(--dsw-alias-label-secondary); }
  .opl-package-updates { margin-top: 24px; }
  .opl-package-updates h2 { margin: 0 0 8px; font-size: var(--dsw-font-s-14-font-size); font-weight: 600; }
  .opl-package-updates > p { margin: 0 0 14px; font-size: var(--dsw-font-xs-13-font-size); line-height: var(--dsw-font-xs-13-line-height); color: var(--dsw-alias-label-secondary); }
  .opl-plugin-update-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
  .opl-plugin-updates-details { margin-top: 20px; }
  .opl-plugin-updates-list { margin-top: 8px; }
  .opl-plugin-updates-list > summary { cursor: pointer; font-size: var(--dsw-font-xs-13-font-size); color: var(--dsw-alias-label-secondary); }
  .opl-package-update-row { display: flex; align-items: center; flex-wrap: wrap; gap: 12px 20px; padding: 14px 0; border-top: 0.5px solid var(--dsw-alias-border-l3); font-size: var(--dsw-font-xs-13-font-size); }
  .opl-package-update-row > div { display: grid; gap: 5px; flex: 1; min-width: 180px; }
  .opl-package-update-row > div > span { color: var(--dsw-alias-label-secondary); font-size: var(--dsw-font-xxs-12-font-size); font-variant-numeric: tabular-nums; }
  .opl-update-owner-note { max-width: 30ch; color: var(--dsw-alias-label-secondary); font-size: var(--dsw-font-xxs-12-font-size); }
  @media (max-width: 680px) {
    .opl-catalog-scope { align-items: flex-start; }
    .opl-dsh-owner-filters { gap: 8px; }
    .opl-dsh-owner-filters > select { flex: 1; min-width: 0; }
    .opl-catalog-external-status > span { flex-basis: 100%; }
  }

  .opl-software-attention {
    margin: 4px 0;
    padding: 12px 16px;
    border-radius: 14px;
    border: 0.5px solid color-mix(in srgb, var(--opl-warning) 35%, var(--opl-border));
    background: color-mix(in srgb, var(--opl-warning) 6%, var(--dsw-alias-bg-layer-1));
    font-size: var(--opl-text-sm);
    color: var(--opl-text);
  }
  .opl-software-attention > summary { cursor: pointer; width: fit-content; font-weight: var(--opl-weight-semibold); }
  .opl-software-attention-row, .opl-software-continuation { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 12px 0; border-bottom: 0.5px solid color-mix(in srgb, var(--opl-border) 75%, transparent); }
  .opl-software-attention-row:last-child { border-bottom: 0; padding-bottom: 2px; }
  .opl-software-attention-row > div:first-child, .opl-software-continuation > div:first-child { min-width: 0; }
  .opl-software-attention-row p, .opl-software-continuation p { margin: 5px 0; color: var(--opl-muted); line-height: var(--opl-leading-relaxed); max-width: 70ch; }
  .opl-software-attention-row small { color: var(--opl-muted); overflow-wrap: anywhere; }
  .opl-software-continuation {
    font-size: var(--opl-text-sm);
    margin: 6px 0;
    padding: 12px 16px;
    border-radius: 14px;
    border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 28%, var(--opl-border));
    background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 7%, var(--dsw-alias-bg-layer-1));
  }
  .opl-software-attention summary:focus-visible { outline: 2px solid var(--opl-text); outline-offset: 4px; }
  .opl-resource-form fieldset > label { display: flex; align-items: center; gap: 8px; min-height: 36px; }
  .opl-catalog-row-actions { gap: 8px; flex-wrap: wrap; }
  @media (max-width: 680px) {
    .opl-software-attention-row, .opl-software-continuation { align-items: flex-start; flex-direction: column; gap: 10px; }
  }
`;
