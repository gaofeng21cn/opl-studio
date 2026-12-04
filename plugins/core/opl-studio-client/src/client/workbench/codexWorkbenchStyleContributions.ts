export const codexWorkbenchStyleContributions = `  .opl-contribution-slot {
    display: grid;
    gap: 0;
    min-width: 0;
  }

  .opl-contribution {
    display: grid;
    gap: 8px;
    min-width: 0;
    padding: 12px 0;
    border-top: 0.5px solid var(--dsw-alias-border-l2);
  }

  .opl-contribution-header,
  .opl-contribution-title,
  .opl-contribution-meta,
  .opl-contribution-badges,
  .opl-contribution-actions,
  .opl-contribution-fallback {
    display: flex;
    align-items: center;
  }

  .opl-contribution-header {
    justify-content: space-between;
    gap: 12px;
  }

  .opl-contribution-title,
  .opl-contribution-meta,
  .opl-contribution-badges,
  .opl-contribution-actions,
  .opl-contribution-fallback {
    gap: 7px;
  }

  .opl-contribution-title {
    min-width: 0;
  }

  .opl-contribution-title strong {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .opl-contribution-meta,
  .opl-contribution-badges,
  .opl-contribution-actions {
    flex-wrap: wrap;
  }

  .opl-contribution-result,
  .opl-structured-fields,
  .opl-structured-list {
    min-width: 0;
  }

  .opl-contribution-result {
    padding: 2px 0;
  }

  .opl-service-status-summary {
    display: grid;
    gap: 8px;
  }

  .opl-service-status-state {
    display: flex;
    align-items: center;
    gap: 7px;
    margin: 0;
  }

  .opl-service-status-technical-details > .opl-structured-fields,
  .opl-service-status-technical-details > .opl-structured-list {
    margin-top: 8px;
  }

  .opl-runtime-detail-result {
    display: grid;
    gap: 14px;
  }

  .opl-runtime-detail-result > section > h4 {
    margin: 0 0 6px;
    font-size: var(--opl-text-sm);
    font-weight: var(--opl-weight-semibold);
  }

  .opl-runtime-detail-result .opl-structured-list > li > strong {
    display: block;
    margin-bottom: 4px;
    overflow-wrap: anywhere;
    font-size: var(--opl-text-xs);
  }

  .opl-structured-fields,
  .opl-structured-list {
    display: grid;
    gap: 8px;
    margin: 0;
    padding: 0;
  }

  .opl-structured-list {
    padding-left: 18px;
  }

  .opl-structured-fields > div {
    min-width: 0;
    display: grid;
    grid-template-columns: minmax(76px, 0.3fr) minmax(0, 1fr);
    gap: 10px;
    padding: 5px 0;
    border-bottom: 0.5px solid var(--opl-border);
  }

  .opl-structured-fields > div:last-child {
    border-bottom: 0;
  }

  .opl-structured-fields dt,
  .opl-structured-fields dd {
    min-width: 0;
    margin: 0;
    overflow-wrap: anywhere;
  }

  .opl-structured-fields dt,
  .opl-structured-empty {
    color: var(--opl-muted);
  }

  .opl-structured-scalar {
    color: var(--opl-text);
  }

  .opl-contribution-fallback {
    margin: 0;
    color: var(--opl-muted);
  }

  .settings-contribution-section {
    display: grid;
    gap: 8px;
  }

  .settings-contribution-section > h2 {
    margin: 0;
    font-size: var(--opl-text-md);
    font-weight: var(--opl-weight-semibold);
  }

  .settings-contribution-package {
    display: grid;
    gap: 0;
    min-width: 0;
  }

  .settings-contribution-package > h3 {
    margin: 8px 0 0;
    color: var(--opl-text);
    font-size: var(--opl-text-md);
    font-weight: var(--opl-weight-semibold);
  }

  /* Contributions are declarative App-owned content, so their internal
     headings must stay inside the Studio typography boundary instead of
     inheriting browser defaults (for example h3 = 1.17em / 700). */
  .opl-contribution :where(h1, h2, h3, h4, h5, h6) {
    margin: 8px 0 0;
    color: var(--dsw-alias-label-primary);
    font-size: var(--dsw-font-xs-13-font-size);
    font-weight: 500;
    line-height: 20px;
  }

  .opl-contribution-result :where(h3, h4) {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 14px 0 8px;
  }

  .opl-contribution-result :where(h3, h4) > svg {
    flex: none;
    color: var(--dsw-alias-label-secondary);
  }

  .opl-contribution :where(p) {
    margin: 0;
    font-size: var(--opl-text-body);
    line-height: var(--opl-leading-normal);
  }

  .opl-contribution-technical-details {
    color: var(--opl-muted);
    font-size: var(--opl-text-sm);
  }

  .opl-contribution-technical-details summary {
    cursor: pointer;
  }

  .opl-contribution-technical-details dl {
    display: grid;
    gap: 2px;
    margin: 6px 0 0;
  }

  .opl-contribution-technical-details dl > div {
    display: flex;
    gap: 6px;
  }

  .opl-contribution-technical-details dt,
  .opl-contribution-technical-details dd {
    margin: 0;
  }

  .opl-settings-form {
    display: grid;
    gap: 10px;
  }

  .opl-settings-form-timing {
    color: var(--opl-muted);
    font-size: var(--dsw-font-xxs-12-font-size);
  }

  .opl-form-error {
    margin: 4px 0 0;
    color: var(--dsw-alias-state-error-primary, #c62828);
    font-size: var(--dsw-font-xs-13-font-size);
    font-weight: 500;
  }

  .opl-settings-form [aria-invalid="true"] {
    border-color: var(--dsw-alias-state-error-primary, #c62828);
  }

  .opl-settings-form-radio-group {
    border: 0;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    justify-content: flex-end;
  }

  .opl-settings-form-radio-option {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 10px;
    border: 0.5px solid var(--dsw-alias-border-l2, var(--opl-border));
    border-radius: var(--dsw-radius-sm, 6px);
    cursor: pointer;
    font-size: var(--dsw-font-xs-13-font-size);
  }

  .opl-settings-form-radio-option[data-checked="true"] {
    border-color: var(--dsw-alias-label-primary, currentColor);
    background: var(--dsw-alias-interactive-bg-active, transparent);
    font-weight: 500;
  }

  .opl-settings-form-directory,
  .opl-settings-form-secret {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }

  .opl-settings-form-textarea {
    width: min(320px, 100%);
    min-height: 72px;
    padding: 8px 10px;
    border: 0.5px solid var(--dsw-alias-border-l2, var(--opl-border));
    border-radius: var(--dsw-radius-sm, 6px);
    background: transparent;
    color: inherit;
    font: inherit;
  }

  .opl-settings-form-actions {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    padding-top: 4px;
  }

  .opl-settings-form-status {
    margin: 0;
    color: var(--opl-muted);
    font-size: var(--dsw-font-xs-13-font-size);
  }

  .opl-ui-empty-state {
    display: grid;
    gap: 6px;
    padding: 12px 0;
  }

  .opl-ui-empty-state p {
    margin: 0;
    color: var(--opl-muted);
  }

`;
