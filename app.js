/**
 * BlindSpot-Links — Frontend Controller (Static Web App & Firefox Extension Page)
 *
 * CSP-compliant (zero inline handlers or innerHTML injection of untrusted data).
 * Supports:
 *  - Manual URL / DOI verification
 *  - ?url=<encoded_target> query parameter auto-execution (from Firefox extension redirects & context menu)
 *  - Pre-loaded 4-case verified benchmark chips + live DOI/OA demo
 *  - Extension settings sync (intercept toggle & direct auto-redirect toggle) when running under moz-extension://
 */
(function () {
  'use strict';

  const APA_BIBLIOGRAPHY_PLAIN = [
    'University of Houston. (n.d.). Alum Richard Haynes creates a legal legacy. University of Houston Pride Stories. http://www.uh.edu/pride-stories/richard-haynes/index.php',
    'Robbins Collection, School of Law, University of California, Berkeley. (n.d.). The common law and civil law traditions. https://www.law.berkeley.edu/library/robbins/CommonLawCivilLawTraditions.html',
    'Robbins Collection, School of Law, University of California, Berkeley. (2024). Comparative jurisprudence in modern statutory interpretation. https://www.law.berkeley.edu/library/robbins/ComparativeJurisprudence2024.html',
    'Vance, E., & Thorne, M. (2024). Algorithmic jurisprudence and citation decay in digital archives. Nature, 628(8007), 412-419. https://doi.org/10.1038/s41586-024-99999-x'
  ].join('\n\n');

  // DOM References
  const runtimePill = document.getElementById('runtime-pill');
  const extensionControls = document.getElementById('extension-controls');
  const toggleIntercept = document.getElementById('toggle-intercept');
  const toggleDirectRedirect = document.getElementById('toggle-direct-redirect');
  const extensionSettingsStatus = document.getElementById('extension-settings-status');

  const interceptBanner = document.getElementById('intercept-banner');
  const interceptBannerText = document.getElementById('intercept-banner-text');
  const bypassOriginalBtn = document.getElementById('bypass-original-btn');

  const verifyForm = document.getElementById('verify-form');
  const citationInput = document.getElementById('citation-input');
  const verifyBtn = document.getElementById('verify-btn');
  const inputError = document.getElementById('input-error');

  const loadingSection = document.getElementById('loading-section');
  const loadingDetail = document.getElementById('loading-detail');
  const resultSection = document.getElementById('result-section');

  const verdictHeader = document.getElementById('verdict-header');
  const verdictCode = document.getElementById('verdict-code');
  const preAiTag = document.getElementById('pre-ai-tag');
  const verdictHeading = document.getElementById('verdict-heading');
  const verdictReason = document.getElementById('verdict-reason');
  const verdictTiming = document.getElementById('verdict-timing');

  const metaGrid = document.getElementById('meta-grid');
  const recoveryHeading = document.getElementById('recovery-heading');
  const recoveryList = document.getElementById('recovery-list');
  const secondaryArchives = document.getElementById('secondary-archives');
  const traceList = document.getElementById('trace-list');
  const copyReportBtn = document.getElementById('copy-report-btn');
  const copyApaBtn = document.getElementById('copy-apa-btn');

  const testChips = Array.from(document.querySelectorAll('[data-test-input]'));

  let activeRunId = 0;
  let lastResult = null;
  let interceptedOriginalUrl = null;

  const isExtension = Boolean(window.CiteResolver && window.CiteResolver.isExtensionRuntime());

  function el(tag, className, textContent) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (textContent !== undefined && textContent !== null) {
      node.textContent = String(textContent);
    }
    return node;
  }

  function clearChildren(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function showInputError(msg) {
    inputError.textContent = msg;
    inputError.classList.remove('hidden');
  }

  function hideInputError() {
    inputError.textContent = '';
    inputError.classList.add('hidden');
  }

  function markActiveChip(inputValue) {
    const trimmed = String(inputValue || '').trim();
    for (const chip of testChips) {
      if (chip.classList.contains('test-chip')) {
        chip.classList.toggle('is-active', chip.dataset.testInput === trimmed);
      }
    }
  }

  function initRuntimeUI() {
    if (isExtension) {
      runtimePill.textContent = 'Firefox Extension Active';
      runtimePill.classList.add('is-extension');
      extensionControls.classList.remove('hidden');

      if (typeof browser !== 'undefined' && browser.runtime && browser.runtime.sendMessage) {
        browser.runtime.sendMessage({ type: 'GET_SETTINGS' }).then((resp) => {
          if (resp && resp.ok && resp.settings) {
            toggleIntercept.checked = Boolean(resp.settings.interceptEnabled);
            toggleDirectRedirect.checked = Boolean(resp.settings.autoRedirectDirect);
          }
        }).catch(() => {});

        const syncSettings = () => {
          const next = {
            interceptEnabled: toggleIntercept.checked,
            autoRedirectDirect: toggleDirectRedirect.checked
          };
          browser.runtime.sendMessage({ type: 'UPDATE_SETTINGS', settings: next }).then(() => {
            extensionSettingsStatus.textContent = next.interceptEnabled
              ? (next.autoRedirectDirect
                ? 'Saved · Direct live-first auto-redirect active'
                : 'Saved · Intercepting 404/410 & dead domains to dashboard')
              : 'Saved · Automatic interception paused';
          }).catch(() => {});
        };

        toggleIntercept.addEventListener('change', syncSettings);
        toggleDirectRedirect.addEventListener('change', syncSettings);
      }
    } else {
      runtimePill.textContent = 'Static Web App · Firefox Extension Ready';
    }
  }

  function initInterceptBanner(params) {
    const source = params.get('source');
    const url = params.get('url');
    if (source !== 'intercept' || !url) return;

    interceptedOriginalUrl = url;
    const status = params.get('status');
    const err = params.get('error');

    clearChildren(interceptBannerText);
    const strong = el('strong', null, 'Dead link intercepted by Firefox extension: ');
    interceptBannerText.appendChild(strong);

    let reason = 'Navigation failed';
    if (status) {
      reason = `HTTP ${status} (${status === '410' ? 'Gone' : 'Not Found'})`;
    } else if (err) {
      reason = `Dead Domain / Network Failure (${err})`;
    }
    interceptBannerText.appendChild(
      document.createTextNode(`${reason} on ${url}. Checking Priority 1 live links and Priority 2 web archives.`)
    );
    interceptBanner.classList.remove('hidden');
  }

  bypassOriginalBtn.addEventListener('click', () => {
    if (!interceptedOriginalUrl) return;
    if (isExtension && typeof browser !== 'undefined' && browser.runtime && browser.runtime.sendMessage) {
      browser.runtime.sendMessage({ type: 'BYPASS_URL', url: interceptedOriginalUrl }).then(() => {
        window.location.href = interceptedOriginalUrl;
      }).catch(() => {
        window.location.href = interceptedOriginalUrl;
      });
    } else {
      window.location.href = interceptedOriginalUrl;
    }
  });

  function renderMetadata(result) {
    clearChildren(metaGrid);
    const m = result.metadata || {};

    const items = [];
    if (m.title) {
      items.push({ label: 'Citation Title', value: m.title });
    }
    items.push({
      label: m.publisher && m.publisher !== m.domain ? 'Publisher / Source' : 'Host Domain',
      value: m.publisher || m.domain || 'Unknown'
    });
    if (m.authors && m.authors.length > 0) {
      items.push({ label: 'Authors', value: m.authors.join(', ') });
    }
    if (m.year) {
      items.push({
        label: result.sources.crossref || result.sources.openAlex ? 'Publication Year' : 'Archive Year',
        value: String(m.year)
      });
    }
    if (m.snapshotDate) {
      items.push({ label: 'Wayback Snapshot', value: m.snapshotDate });
    }
    if (m.doi) {
      items.push({ label: 'DOI', value: m.doi, mono: true });
    } else {
      items.push({ label: 'Evaluated Target', value: result.input.targetUrl, mono: true });
    }

    for (const item of items) {
      const cell = el('div', 'meta-item');
      cell.appendChild(el('span', 'meta-label', item.label));
      const val = el('span', item.mono ? 'meta-value mono' : 'meta-value', item.value);
      cell.appendChild(val);
      metaGrid.appendChild(cell);
    }
  }

  function renderRecoveryActions(result) {
    clearChildren(recoveryList);
    clearChildren(secondaryArchives);

    const links = result.recoveryLinks || [];
    if (links.length === 0) {
      recoveryHeading.textContent = 'No Verified Recovery Targets Found';
      const emptyBox = el('div', 'recovery-item');
      const info = el('div', 'recovery-info');
      info.appendChild(el('div', 'recovery-title', 'Zero matches across scholarly registries and archive.org'));
      info.appendChild(el('div', 'recovery-desc', 'No deterministic live canonical link, Open Access copy, or Wayback Machine capture exists for this citation. Verify manually with the author before citing.'));
      emptyBox.appendChild(info);
      recoveryList.appendChild(emptyBox);
    } else {
      recoveryHeading.textContent = 'Prioritized Recovery Links (Live First → archive.org Second)';
      links.forEach((link, idx) => {
        const isPrimary = idx === 0;
        const row = el('div', isPrimary ? 'recovery-item is-primary' : 'recovery-item');

        const info = el('div', 'recovery-info');
        const badges = el('div', 'recovery-badges');
        badges.appendChild(
          el('span', link.priority === 1 ? 'priority-tag p1' : 'priority-tag p2', link.badge || `Priority ${link.priority}`)
        );
        if (link.verifiedLive) {
          badges.appendChild(el('span', 'verified-live-pill', 'Verified Working'));
        }
        info.appendChild(badges);
        info.appendChild(el('div', 'recovery-title', link.label));
        if (link.description) {
          info.appendChild(el('div', 'recovery-desc', link.description));
        }
        info.appendChild(el('div', 'recovery-url-preview', link.url));

        const cta = el('a', isPrimary ? 'recovery-cta cta-primary' : 'recovery-cta cta-secondary');
        cta.href = link.url;
        cta.target = '_blank';
        cta.rel = 'noopener noreferrer';
        cta.textContent = isPrimary
          ? (link.priority === 1 ? 'Open Live Source ↗' : 'Open Wayback Snapshot ↗')
          : 'Open Copy ↗';

        row.appendChild(info);
        row.appendChild(cta);
        recoveryList.appendChild(row);
      });
    }

    // Secondary unverified archive lookup links (always clearly labeled as manual fallbacks)
    const secLabel = el('span', null, 'Manual secondary archive lookups (unverified):');
    secondaryArchives.appendChild(secLabel);
    for (const sec of (result.secondaryArchives || [])) {
      const a = el('a', 'secondary-archive-link', `${sec.label} ↗`);
      a.href = sec.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      secondaryArchives.appendChild(a);
    }
  }

  function renderTrace(result) {
    clearChildren(traceList);
    for (const step of (result.trace || [])) {
      const li = el('li', 'trace-row');

      const statusBadge = el('span', `trace-status status-${step.status}`, step.status);
      li.appendChild(statusBadge);

      const main = el('div', 'trace-main');
      const titleLine = el('div');
      titleLine.appendChild(el('span', 'trace-source', step.source));
      if (step.stage) {
        titleLine.appendChild(el('span', 'trace-stage', `· ${step.stage}`));
      }
      main.appendChild(titleLine);
      main.appendChild(el('div', 'trace-summary', step.summary));
      if (step.detail) {
        main.appendChild(el('div', 'trace-detail', step.detail));
      }
      li.appendChild(main);

      const msText = typeof step.durationMs === 'number' && step.durationMs > 0
        ? `${step.durationMs} ms`
        : '—';
      li.appendChild(el('span', 'trace-ms', msText));

      traceList.appendChild(li);
    }
  }

  function renderResult(result) {
    lastResult = result;
    const isOk = result.verdict === 'VERIFIED_RECOVERED';

    verdictHeader.className = isOk ? 'verdict-header verdict-ok' : 'verdict-header verdict-danger';
    verdictCode.textContent = result.verdict;
    verdictHeading.textContent = isOk
      ? 'Verified Real Source — Link Rot Recovered'
      : 'Unregistered Citation — Possible AI Fabrication';
    verdictReason.textContent = result.verdictReason;
    verdictTiming.textContent = `Resolved in ${result.totalDurationMs} ms`;

    if (isOk && result.metadata && result.metadata.isPreAiEra && result.metadata.snapshotDate) {
      preAiTag.textContent = `Pre-AI Provenance (${result.metadata.snapshotDate})`;
      preAiTag.classList.remove('hidden');
    } else {
      preAiTag.classList.add('hidden');
    }

    renderMetadata(result);
    renderRecoveryActions(result);
    renderTrace(result);

    loadingSection.classList.add('hidden');
    resultSection.classList.remove('hidden');
    if (typeof resultSection.scrollIntoView === 'function') {
      resultSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  function buildPlainTextReport(result) {
    const lines = [
      '=== BlindSpot-Links Verification Report ===',
      `Verdict: ${result.verdict}`,
      `Input: ${result.input.raw}`,
      `Normalized Target: ${result.input.targetUrl}`,
      `Summary: ${result.verdictReason}`
    ];
    if (result.primaryTarget) {
      lines.push(`Primary Recovery [Priority ${result.primaryTarget.priority}]: ${result.primaryTarget.label} -> ${result.primaryTarget.url}`);
    }
    lines.push('', 'Verification Trace:');
    for (const step of result.trace) {
      lines.push(`- [${step.status.toUpperCase()}] ${step.source}: ${step.summary} (${step.detail || ''})`);
    }
    return lines.join('\n');
  }

  async function runVerification(rawInput, updateUrlParam) {
    const trimmed = String(rawInput || '').trim();
    hideInputError();

    if (!trimmed) {
      showInputError('Please enter a URL or DOI to verify.');
      citationInput.focus();
      return;
    }

    const myRunId = ++activeRunId;
    citationInput.value = trimmed;
    markActiveChip(trimmed);

    // Keep URL shareable on the web demo (without clobbering intercept params)
    if (updateUrlParam && !isExtension && window.history && window.history.replaceState) {
      try {
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.set('url', trimmed);
        window.history.replaceState({}, '', nextUrl.toString());
      } catch (_) {}
    }

    verifyBtn.disabled = true;
    resultSection.classList.add('hidden');
    loadingDetail.textContent = `Checking live registries & archive.org for ${trimmed}`;
    loadingSection.classList.remove('hidden');

    try {
      const result = await window.CiteResolver.resolve(trimmed);
      if (myRunId !== activeRunId) return;
      renderResult(result);
    } catch (err) {
      if (myRunId !== activeRunId) return;
      loadingSection.classList.add('hidden');
      showInputError(err && err.message ? err.message : 'Unable to resolve input.');
    } finally {
      if (myRunId === activeRunId) {
        verifyBtn.disabled = false;
      }
    }
  }

  function flashCopyButton(btn, originalLabel) {
    btn.textContent = 'Copied!';
    setTimeout(() => {
      btn.textContent = originalLabel;
    }, 1800);
  }

  async function copyToClipboard(text, btn, originalLabel) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        flashCopyButton(btn, originalLabel);
        return;
      }
    } catch (_) {}
    // Fallback textarea copy
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      flashCopyButton(btn, originalLabel);
    } finally {
      document.body.removeChild(ta);
    }
  }

  // Event Bindings
  verifyForm.addEventListener('submit', (e) => {
    e.preventDefault();
    runVerification(citationInput.value, true);
  });

  for (const chip of testChips) {
    chip.addEventListener('click', () => {
      const val = chip.dataset.testInput;
      if (val) runVerification(val, true);
    });
  }

  copyReportBtn.addEventListener('click', () => {
    if (!lastResult) return;
    copyToClipboard(buildPlainTextReport(lastResult), copyReportBtn, 'Copy Evidence Summary');
  });

  copyApaBtn.addEventListener('click', () => {
    copyToClipboard(APA_BIBLIOGRAPHY_PLAIN, copyApaBtn, 'Copy All 4 Citations');
  });

  // Boot
  initRuntimeUI();

  const params = new URLSearchParams(window.location.search);
  initInterceptBanner(params);

  const initialQuery = params.get('url') || params.get('doi');
  if (initialQuery) {
    runVerification(initialQuery, false);
  }
})();
