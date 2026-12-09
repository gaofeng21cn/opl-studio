export const codexWorkbenchStyleSettingsCore = `  .settings-detail {
    min-width: 0;
    height: 100%;
    overflow-y: auto;
  }

  .settings-detail-header,
  .settings-content {
    width: min(100%, 860px);
    margin: 0 auto;
    padding-right: 40px;
    padding-left: 40px;
  }

  .settings-detail-header {
    padding-top: 28px;
    padding-bottom: 18px;
  }

  .settings-detail-header h1 {
    margin: 0;
    color: var(--dsw-alias-label-primary);
    font-size: 18px;
    font-weight: 500;
    line-height: 28px;
  }

  .settings-detail-title-row {
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 18px;
  }

  .settings-detail-description {
    max-width: 680px;
    margin: 0;
    color: var(--opl-muted);
    font-size: var(--dsw-font-xs-13-font-size);
    line-height: var(--dsw-font-xs-13-line-height);
  }

  .settings-subnav {
    display: inline-flex;
    width: fit-content;
    max-width: 100%;
    flex: 0 0 auto;
    align-items: center;
    gap: 2px;
    margin: 0;
    padding: 4px;
    border-radius: var(--dsw-radius-md);
    background: var(--dsw-alias-interactive-bg-hover);
    scrollbar-width: none;
  }

  .settings-subnav::-webkit-scrollbar {
    display: none;
  }

  .settings-subnav button {
    flex: none;
    height: 28px;
    min-height: 28px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--dsw-radius-sm);
    background: transparent;
    color: var(--dsw-alias-label-secondary);
    font-size: var(--dsw-font-xs-13-font-size);
    line-height: var(--dsw-font-xs-13-line-height);
    font-weight: 500;
    white-space: nowrap;
    transition: color 120ms ease, background-color 120ms ease;
  }

  .settings-subnav button:hover {
    background: transparent;
    color: var(--dsw-alias-label-primary);
  }

  .settings-subnav button[aria-selected="true"],
  .settings-subnav button[aria-current="page"] {
    background: var(--dsw-alias-bg-layer-1);
    color: var(--dsw-alias-label-primary);
    box-shadow: var(--dsw-elevation-soft);
  }

  .settings-subnav button:focus-visible {
    outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-state-business-primary);
    outline-offset: -2px;
  }

  .settings-content {
    display: flex;
    flex-direction: column;
    gap: 24px;
    padding-bottom: 40px;
  }

  .settings-content > [role="radiogroup"],
  .settings-content > [role="tablist"] {
    align-self: flex-start;
  }

  .settings-group {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 0;
    border: 0;
    background: transparent;
  }

  .settings-group + .settings-group,
  .gateway-identity + .settings-group,
  .about-mark + .settings-group {
    margin-top: 0;
  }

  .settings-group h2 {
    margin: 0;
    color: var(--dsw-alias-label-primary);
    font-size: var(--dsw-font-xs-13-font-size);
    font-weight: 500;
    line-height: 22px;
  }

  .settings-rows {
    padding: 0 16px;
    border: 0.5px solid var(--dsw-alias-settings-card-stroke);
    border-radius: var(--dsw-radius-xl);
    background: var(--dsw-alias-settings-card-fill);
  }

  .settings-rows:empty {
    display: none;
  }

  .settings-row {
    min-height: 52px;
    display: grid;
    grid-template-columns: minmax(150px, 0.9fr) minmax(230px, 1.35fr);
    align-items: center;
    gap: 24px;
    padding: 12px 0;
    border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  }

  .settings-row:last-child { border-bottom: 0; }

  .settings-row-label,
  .settings-inline-identity > span:last-child,
  .gateway-identity > span:nth-child(2) {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .settings-row-label > span {
    font-size: var(--dsw-font-s-14-font-size);
    font-weight: 400;
    line-height: var(--dsw-font-s-14-line-height);
  }

  .settings-page small {
    color: var(--dsw-alias-label-tertiary);
    font-size: var(--dsw-font-xxs-12-font-size);
    font-weight: 400;
    line-height: var(--dsw-font-xxs-12-line-height);
  }

  .settings-row-value {
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    color: var(--opl-muted);
    font-size: var(--dsw-font-s-14-font-size);
    line-height: var(--dsw-font-s-14-line-height);
    text-align: right;
  }

  .settings-row-value > :where(span, strong, code) {
    max-width: 100%;
  }

  .opl-link-endpoint { width: min(100%, 28rem); min-width: 0; }

  .settings-row-actions {
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 10px;
  }

  .settings-inline-command {
    height: var(--opl-control-sm);
    min-height: var(--opl-control-sm);
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0 12px;
    border: 0.5px solid transparent;
    box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3);
    border-radius: var(--dsw-radius-sm);
    background: transparent;
    color: var(--dsw-alias-label-primary);
    font-size: var(--dsw-font-xxs-12-font-size);
    line-height: var(--dsw-font-xxs-12-line-height);
    font-weight: 500;
  }

  .settings-inline-command:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }

  .settings-inline-command:disabled {
    opacity: 0.4;
  }

  .settings-page code {
    overflow-wrap: anywhere;
    color: var(--opl-muted);
    font-family: var(--opl-font-mono);
    font-size: var(--opl-text-xs);
    white-space: normal;
  }

  .settings-inline-identity {
    min-width: 0;
    display: inline-flex;
    align-items: center;
    gap: 9px;
    text-align: left;
  }

  .settings-inline-identity strong,
  .gateway-identity strong {
    overflow: hidden;
    color: var(--opl-text);
    font-weight: var(--opl-weight-medium);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .settings-avatar {
    width: 28px;
    height: 28px;
    flex: 0 0 28px;
    display: inline-grid;
    place-items: center;
    border-radius: 50%;
    corner-shape: round;
    background: var(--opl-text);
    color: var(--opl-canvas);
    font-size: var(--opl-text-xs);
    font-weight: var(--opl-weight-semibold);
  }

  .settings-avatar.large {
    width: 42px;
    height: 42px;
    flex-basis: 42px;
    font-size: var(--opl-text-md);
  }

  .gateway-identity {
    display: grid;
    grid-template-columns: 42px minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px;
    padding: 2px 0 18px;
    border-bottom: 0.5px solid var(--opl-border);
  }

  .gateway-login-form {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr)) auto;
    gap: 12px;
    align-items: end;
    padding: 16px 24px;
    border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  }

  .gateway-login-form label {
    display: grid;
    gap: 6px;
    min-width: 0;
    color: var(--dsw-alias-label-secondary);
    font-size: var(--opl-text-sm);
    line-height: var(--opl-leading-tight);
  }

  .gateway-login-form input {
    width: 100%;
    min-width: 0;
    height: var(--opl-control-md);
    padding: 0 9px;
    border: 0.5px solid var(--dsw-alias-border-l3);
    border-radius: var(--opl-radius-control);
    background: var(--dsw-alias-bg-layer-1);
    color: inherit;
    font: inherit;
  }

  .gateway-login-form input:focus {
    outline: 0;
    border-color: color-mix(in srgb, var(--opl-text) 45%, var(--opl-border));
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--opl-text) 8%, transparent);
  }

  .gateway-login-form .settings-action-button {
    min-height: 32px;
    white-space: nowrap;
  }

  .settings-access-setup {
    min-width: 0;
    display: grid;
    gap: 14px;
    padding: 7px 0 14px;
  }

  .settings-access-setup-header {
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .settings-access-setup .gateway-login-form {
    padding: 0;
    border-bottom: 0;
  }

  .settings-api-key-form {
    min-width: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: end;
    gap: 8px 10px;
  }

  .settings-api-key-form label {
    min-width: 0;
    display: grid;
    gap: 6px;
    color: var(--opl-muted);
    font-size: var(--opl-text-sm);
    line-height: var(--opl-leading-tight);
  }

  .settings-api-key-form input {
    width: 100%;
    min-width: 0;
    height: var(--opl-control-md);
    padding: 0 9px;
    border: 0.5px solid var(--opl-border);
    border-radius: var(--opl-radius-control);
    outline: 0;
    background: var(--opl-canvas);
    color: var(--opl-text);
    font: inherit;
  }

  .settings-api-key-form input:focus {
    border-color: color-mix(in srgb, var(--opl-text) 45%, var(--opl-border));
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--opl-text) 8%, transparent);
  }

  .settings-api-key-form > small,
  .settings-access-note {
    grid-column: 1 / -1;
    margin: 0;
    color: var(--opl-faint);
    font-size: var(--opl-text-xs);
    line-height: var(--opl-leading-normal);
  }

  .settings-workspace-location {
    min-width: 0;
    max-width: 100%;
  }

  .settings-workspace-location code {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .settings-status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--opl-muted);
    white-space: nowrap;
  }

  .settings-status > span {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    corner-shape: round;
    background: var(--opl-faint);
  }

  .settings-status[data-tone="ready"] > span {
    background: var(--dsw-alias-state-business-primary, #0369a1);
  }

  .settings-status[data-tone="attention"] > span {
    background: var(--opl-warning);
  }

  .settings-muted {
    color: var(--opl-faint);
  }

  .settings-command {
    height: var(--opl-control-sm);
    min-height: var(--opl-control-sm);
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-top: 18px;
    padding: 0 12px;
    border: 0.5px solid transparent;
    box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3);
    border-radius: var(--dsw-radius-sm);
    background: transparent;
    color: var(--dsw-alias-label-primary);
    font-size: var(--dsw-font-xxs-12-font-size);
    line-height: var(--dsw-font-xxs-12-line-height);
    font-weight: 500;
  }

  .settings-command:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }

  .settings-icon-button {
    width: var(--opl-control-sm);
    height: var(--opl-control-sm);
    min-width: var(--opl-control-sm);
    flex: 0 0 var(--opl-control-sm);
    display: inline-grid;
    place-items: center;
    padding: 0;
    border: 0.5px solid transparent;
    box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3);
    border-radius: var(--dsw-radius-sm);
    background: transparent;
    color: var(--dsw-alias-label-primary);
  }

  .settings-icon-button:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }

  .settings-icon-button:disabled {
    opacity: 0.4;
  }

  .settings-detail-title-row > .settings-page-refresh {
    flex: 0 0 28px;
    width: 28px;
    height: 28px;
    margin: 0;
    padding: 6px;
    border: 0;
    border-radius: var(--dsw-radius-md, 12px);
    background: transparent;
    color: var(--dsw-alias-label-secondary, var(--opl-muted));
  }
  .settings-detail-title-row > .settings-page-refresh:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover, var(--opl-hover));
  }
  .settings-page-refresh:focus-visible {
    outline: 2px solid var(--dsw-alias-state-business-primary);
    outline-offset: 2px;
  }

  .about-mark {
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    border: 0.5px solid var(--opl-border);
    border-radius: var(--dsw-radius-sm);
    color: var(--opl-muted);
  }

  .setting-toggle,
  .setting-select {
    height: var(--opl-control-sm);
    min-height: var(--opl-control-sm);
    padding: 0 10px;
    border: 0.5px solid transparent;
    box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3);
    border-radius: var(--dsw-radius-sm);
    background: transparent;
    color: var(--dsw-alias-label-primary);
    font-size: var(--dsw-font-xs-13-font-size);
    line-height: var(--dsw-font-xs-13-line-height);
  }

  .setting-toggle:hover:not(:disabled),
  .setting-select:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }

  .setting-select {
    appearance: none;
    -webkit-appearance: none;
    width: 220px;
    max-width: 100%;
    padding: 0 30px 0 10px;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%238c8c8c' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 10px center;
    background-size: 12px 12px;
    cursor: pointer;
  }

  .settings-page-summary {
    min-height: 44px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--opl-space-4);
    margin-bottom: var(--opl-space-4);
    padding-bottom: 12px;
    border-bottom: 0.5px solid var(--opl-border);
    color: var(--opl-muted);
    font-size: var(--opl-text-sm);
    line-height: var(--opl-leading-normal);
  }

  .settings-page-summary-with-action > span:first-child {
    min-width: 0;
  }

`;
