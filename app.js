/**
 * BlindSpot-Links — Minimal UI Controller (Static Web App & Firefox Extension)
 * CSP-compliant: zero inline handlers or innerHTML injection.
 */
(function () {
  'use strict';

  const extensionControls = document.getElementById('extension-controls');
  const toggleIntercept = document.getElementById('toggle-intercept');
  const toggleDirectRedirect = document.getElementById('toggle-direct-redirect');

  const interceptBanner = document.getElementById('intercept-banner');
  const interceptBannerText = document.getElementById('intercept-banner-text');
  const bypassOriginalBtn = document.getElementById('bypass-original-btn');

  const verifyForm = document.getElementById('verify-form');
  const citationInput = document.getElementById('citation-input');
  const verifyBtn = document.getElementById('verify-btn');
  const inputError = document.getElementById('input-error');

  const loadingSection = document.getElementById('loading-section');
  const resultSection = document.getElementById('result-section');

  const verdictBar = document.getElementById('verdict-bar');
  const verdictTitle = document.getElementById('verdict-title');
  const verdictCode = document.getElementById('verdict-code');
  const verdictSummary = document.getElementById('verdict-summary');

  const metaLine = document.getElementById('meta-line');
  const linksList = document.getElementById('links-list');
  const fallbackLinks = document.getElementById('fallback-links');
  const traceSummary = document.getElementById('trace-summary');
  const traceList = document.getElementById('trace-list');

  const testChips = Array.from(document.querySelectorAll('[data-test-input]'));

  let activeRunId = 0;
  let interceptedOriginalUrl = null;
  const isExtension = Boolean(window.CiteResolver && window.CiteResolver.isExtensionRuntime());

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function setActiveChip(val) {
    const t = String(val || '').trim();
    for (const chip of testChips) {
      chip.classList.toggle('is-active', chip.dataset.testInput === t);
    }
  }

  function initExtensionControls() {
    if (!isExtension) return;
    extensionControls.classList.remove('hidden');

    if (typeof browser !== 'undefined' && browser.runtime && browser.runtime.sendMessage) {
      browser.runtime.sendMessage({ type: 'GET_SETTINGS' }).then((resp) => {
        if (resp && resp.ok && resp.settings) {
          toggleIntercept.checked = Boolean(resp.settings.interceptEnabled);
          toggleDirectRedirect.checked = Boolean(resp.settings.autoRedirectDirect);
        }
      }).catch(() => {});

      const sync = () => {
        browser.runtime.sendMessage({
          type: 'UPDATE_SETTINGS',
          settings: {
            interceptEnabled: toggleIntercept.checked,
            autoRedirectDirect: toggleDirectRedirect.checked
          }
        }).catch(() => {});
      };

      toggleIntercept.addEventListener('change', sync);
      toggleDirectRedirect.addEventListener('change', sync);
    }
  }

  function initInterceptBanner(params) {
    const source = params.get('source');
    const url = params.get('url');
    if (source !== 'intercept' || !url) return;

    interceptedOriginalUrl = url;
    const status = params.get('status');
    const err = params.get('error');
    const cause = status ? `HTTP ${status}` : (err || 'dead link');
    interceptBannerText.textContent = `Intercepted ${cause}: ${url}`;
    interceptBanner.classList.remove('hidden');
  }

  bypassOriginalBtn.addEventListener('click', () => {
    if (!interceptedOriginalUrl) return;
    if (isExtension && typeof browser !== 'undefined' && browser.runtime && browser.runtime.sendMessage) {
      browser.runtime.sendMessage({ type: 'BYPASS_URL', url: interceptedOriginalUrl }).finally(() => {
        window.location.href = interceptedOriginalUrl;
      });
    } else {
      window.location.href = interceptedOriginalUrl;
    }
  });

  function renderResult(result) {
    const ok = result.verdict === 'VERIFIED_RECOVERED';

    verdictBar.className = ok ? 'verdict-bar is-ok' : 'verdict-bar is-err';
    verdictTitle.textContent = ok ? 'Verified — Link Rot Recovered' : 'Unregistered — Not Found';
    verdictCode.textContent = result.verdict;
    verdictSummary.textContent = result.verdictReason;

    // Compact metadata line
    const m = result.metadata || {};
    const parts = [];
    if (m.title) parts.push(m.title);
    if (m.publisher) parts.push(m.publisher);
    if (m.year) parts.push(String(m.year));
    if (m.snapshotDate) parts.push(`Archived ${m.snapshotDate}`);
    if (m.doi) parts.push(`DOI: ${m.doi}`);

    if (parts.length > 0) {
      metaLine.textContent = parts.join(' · ');
      metaLine.classList.remove('hidden');
    } else {
      metaLine.classList.add('hidden');
    }

    // Recovery links
    clear(linksList);
    const links = result.recoveryLinks || [];
    if (links.length === 0) {
      linksList.classList.add('hidden');
    } else {
      linksList.classList.remove('hidden');
      links.forEach((link, idx) => {
        const isPrimary = idx === 0;
        const row = el('div', isPrimary ? 'link-row is-primary' : 'link-row');
        const info = el('div', 'link-meta');

        const labelRow = el('div', 'link-label', link.label);
        labelRow.appendChild(
          el('span', 'link-priority', link.priority === 1 ? '[Priority 1 · Live]' : '[Priority 2 · archive.org]')
        );
        info.appendChild(labelRow);
        info.appendChild(el('div', 'link-url', link.url));

        const a = el('a', isPrimary ? 'link-open primary' : 'link-open secondary', 'Open');
        a.href = link.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';

        row.appendChild(info);
        row.appendChild(a);
        linksList.appendChild(row);
      });
    }

    // Manual secondary archive links
    clear(fallbackLinks);
    fallbackLinks.appendChild(el('span', null, 'Manual check:'));
    for (const sec of (result.secondaryArchives || [])) {
      const a = el('a', null, sec.source);
      a.href = sec.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      fallbackLinks.appendChild(a);
    }

    // Compact trace
    traceSummary.textContent = `Verification trace (${result.totalDurationMs} ms)`;
    clear(traceList);
    for (const step of (result.trace || [])) {
      const li = el('li');
      li.appendChild(el('span', `trace-tag ${step.status}`, step.status));
      const ms = step.durationMs > 0 ? ` (${step.durationMs} ms)` : '';
      li.appendChild(el('span', null, `${step.source}: ${step.summary}${ms}`));
      traceList.appendChild(li);
    }

    loadingSection.classList.add('hidden');
    resultSection.classList.remove('hidden');
  }

  async function runCheck(rawInput, syncQuery) {
    const trimmed = String(rawInput || '').trim();
    inputError.classList.add('hidden');
    inputError.textContent = '';

    if (!trimmed) {
      inputError.textContent = 'Enter a URL or DOI.';
      inputError.classList.remove('hidden');
      citationInput.focus();
      return;
    }

    const runId = ++activeRunId;
    citationInput.value = trimmed;
    setActiveChip(trimmed);

    if (syncQuery && !isExtension && window.history && window.history.replaceState) {
      try {
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.set('url', trimmed);
        window.history.replaceState({}, '', nextUrl.toString());
      } catch (_) {}
    }

    verifyBtn.disabled = true;
    resultSection.classList.add('hidden');
    loadingSection.classList.remove('hidden');

    try {
      const result = await window.CiteResolver.resolve(trimmed);
      if (runId !== activeRunId) return;
      renderResult(result);
    } catch (err) {
      if (runId !== activeRunId) return;
      loadingSection.classList.add('hidden');
      inputError.textContent = err && err.message ? err.message : 'Unable to check input.';
      inputError.classList.remove('hidden');
    } finally {
      if (runId === activeRunId) verifyBtn.disabled = false;
    }
  }

  verifyForm.addEventListener('submit', (e) => {
    e.preventDefault();
    runCheck(citationInput.value, true);
  });

  for (const chip of testChips) {
    chip.addEventListener('click', () => {
      if (chip.dataset.testInput) runCheck(chip.dataset.testInput, true);
    });
  }

  initExtensionControls();
  const params = new URLSearchParams(window.location.search);
  initInterceptBanner(params);

  const initial = params.get('url') || params.get('doi');
  if (initial) runCheck(initial, false);
})();
