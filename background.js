/**
 * BlindSpot-Links — Firefox Extension Background Script (Manifest V2)
 *
 * Responsibilities:
 *  1. Intercept 404 / 410 HTTP responses (webRequest.onCompleted) on main_frame navigations.
 *  2. Intercept DNS / dead-domain network failures (webRequest.onErrorOccurred) on main_frame.
 *  3. Redirect broken navigations safely without redirect loops:
 *     - Standard mode (default): Redirects to bundled index.html?url=<encoded_url>&source=intercept
 *       so the user sees the full deterministic verdict, Priority 1 live link, and Priority 2 archive.org link.
 *     - Direct Auto-Redirect mode (optional setting in dashboard): Resolves immediately via shared
 *       CiteResolver.resolve(url, { canProbeLive: true }) — prioritizing Priority 1 existing alive
 *       links first and Priority 2 archive.org snapshots second — and redirects straight to the
 *       recovered source (or opens index.html with the red warning if UNREGISTERED_FABRICATED).
 *  4. Provide right-click context menu ("Verify / Rescue Citation Link with BlindSpot-Links")
 *     for hyperlinks and selected citation text / DOIs.
 *  5. Provide toolbar icon (browser_action) to open the verifier dashboard.
 */
(function () {
  'use strict';

  const CONTEXT_MENU_ID = 'blindspot-verify-rescue-link';
  const LOOP_GUARD_TTL_MS = 12000;
  const BYPASS_TTL_MS = 90000;

  // Hosts that must never be intercepted (avoid archive/API/local dev loops)
  const IGNORED_HOSTS = new Set([
    'localhost',
    '127.0.0.1',
    '0.0.0.0',
    'web.archive.org',
    'archive.org',
    'archive.today',
    'archive.is',
    'archive.ph',
    'archive.li',
    'perma.cc',
    'timetravel.mementoweb.org',
    'api.crossref.org',
    'api.openalex.org'
  ]);

  // Firefox network errors indicating a dead domain or unreachable host (never NS_BINDING_ABORTED / offline)
  const INTERCEPTABLE_NETWORK_ERRORS = new Set([
    'NS_ERROR_UNKNOWN_HOST',
    'NS_ERROR_DNS_LOOKUP_FAILED',
    'NS_ERROR_CONNECTION_REFUSED',
    'NS_ERROR_NET_TIMEOUT',
    'NS_ERROR_NET_RESET',
    'NS_ERROR_NET_INTERRUPT',
    'NS_ERROR_UNKNOWN_PROXY_HOST'
  ]);

  const DEFAULT_SETTINGS = {
    interceptEnabled: true,
    autoRedirectDirect: false
  };

  let settings = { ...DEFAULT_SETTINGS };

  // In-memory loop guards: key -> expiry timestamp
  const recentIntercepts = new Map();
  const bypassUrls = new Map();
  const recentRecoveryTargets = new Map();

  function pruneMap(map) {
    const now = Date.now();
    for (const [k, exp] of map.entries()) {
      if (exp <= now) map.delete(k);
    }
  }

  function loadSettings() {
    if (!browser.storage || !browser.storage.local) return Promise.resolve(settings);
    return browser.storage.local.get(DEFAULT_SETTINGS).then((stored) => {
      settings = { ...DEFAULT_SETTINGS, ...stored };
      return settings;
    }).catch(() => settings);
  }

  function saveSettings(partial) {
    settings = { ...settings, ...partial };
    if (!browser.storage || !browser.storage.local) return Promise.resolve(settings);
    return browser.storage.local.set(settings).then(() => settings).catch(() => settings);
  }

  function isIgnoredUrl(urlStr) {
    if (!urlStr || typeof urlStr !== 'string') return true;
    if (!/^https?:\/\//i.test(urlStr)) return true;

    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch (_) {
      return true;
    }

    const host = parsed.hostname.toLowerCase();
    if (IGNORED_HOSTS.has(host)) return true;
    if (host.endsWith('.archive.org') || host.endsWith('.local')) return true;

    // Never intercept the BlindSpot-Links hosted web app itself
    if (host === 'seanriordanm-cmd.github.io' && parsed.pathname.toLowerCase().startsWith('/blindspot-links')) {
      return true;
    }

    return false;
  }

  function shouldIntercept(tabId, urlStr) {
    if (!settings.interceptEnabled) return false;
    if (typeof tabId !== 'number' || tabId < 0) return false;
    if (isIgnoredUrl(urlStr)) return false;

    pruneMap(recentIntercepts);
    pruneMap(bypassUrls);
    pruneMap(recentRecoveryTargets);

    if (bypassUrls.has(urlStr)) return false;
    if (recentRecoveryTargets.has(urlStr)) return false;

    const key = `${tabId}:${urlStr}`;
    if (recentIntercepts.has(key)) return false;

    recentIntercepts.set(key, Date.now() + LOOP_GUARD_TTL_MS);
    return true;
  }

  function buildDashboardUrl(targetUrl, extraParams) {
    const base = browser.runtime.getURL('index.html');
    const params = new URLSearchParams();
    if (targetUrl) params.set('url', targetUrl);
    if (extraParams) {
      for (const [k, v] of Object.entries(extraParams)) {
        if (v !== undefined && v !== null && v !== '') {
          params.set(k, String(v));
        }
      }
    }
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  }

  async function handleBrokenNavigation(details, reasonMeta) {
    const urlStr = details.url;
    const tabId = details.tabId;

    if (!shouldIntercept(tabId, urlStr)) return;

    const dashboardUrl = buildDashboardUrl(urlStr, {
      source: 'intercept',
      status: reasonMeta.statusCode || '',
      error: reasonMeta.errorCode || ''
    });

    // Optional Direct Auto-Redirect Mode: resolve live link first, then archive.org, and jump directly
    if (settings.autoRedirectDirect && typeof CiteResolver !== 'undefined') {
      try {
        const result = await CiteResolver.resolve(urlStr, { canProbeLive: true });
        if (result.verdict === 'VERIFIED_RECOVERED' && result.primaryTarget && result.primaryTarget.url) {
          const dest = result.primaryTarget.url;
          if (dest !== urlStr) {
            recentRecoveryTargets.set(dest, Date.now() + LOOP_GUARD_TTL_MS * 2);
            await browser.tabs.update(tabId, { url: dest });
            return;
          }
        }
      } catch (_) {
        // Fall through to dashboard on any unexpected error
      }
    }

    // Standard rescue flow: redirect tab to BlindSpot-Links dashboard with ?url=<encoded_broken_url>
    try {
      await browser.tabs.update(tabId, { url: dashboardUrl });
    } catch (_) {
      // Tab may have been closed before update completed
    }
  }

  // 1. Intercept HTTP 404 / 410 responses on main_frame
  browser.webRequest.onCompleted.addListener(
    (details) => {
      if (details.statusCode === 404 || details.statusCode === 410) {
        handleBrokenNavigation(details, { statusCode: details.statusCode });
      }
    },
    { urls: ['<all_urls>'], types: ['main_frame'] }
  );

  // 2. Intercept DNS / dead-domain network failures on main_frame
  browser.webRequest.onErrorOccurred.addListener(
    (details) => {
      if (details.error && INTERCEPTABLE_NETWORK_ERRORS.has(details.error)) {
        handleBrokenNavigation(details, { errorCode: details.error });
      }
    },
    { urls: ['<all_urls>'], types: ['main_frame'] }
  );

  // 3. Context Menu: "Verify / Rescue Citation Link with BlindSpot-Links"
  function setupContextMenu() {
    if (!browser.contextMenus) return;
    browser.contextMenus.removeAll().then(() => {
      browser.contextMenus.create({
        id: CONTEXT_MENU_ID,
        title: 'Verify / Rescue Citation Link with BlindSpot-Links',
        contexts: ['link', 'selection']
      });
    }).catch(() => {
      // Fallback if removeAll rejects in older Firefox builds
      try {
        browser.contextMenus.create({
          id: CONTEXT_MENU_ID,
          title: 'Verify / Rescue Citation Link with BlindSpot-Links',
          contexts: ['link', 'selection']
        });
      } catch (_) {
        // Ignore duplicate menu creation
      }
    });
  }

  if (browser.contextMenus && browser.contextMenus.onClicked) {
    browser.contextMenus.onClicked.addListener((info) => {
      if (info.menuItemId !== CONTEXT_MENU_ID) return;
      const target = info.linkUrl || (info.selectionText ? info.selectionText.trim() : '');
      if (!target) return;
      const url = buildDashboardUrl(target, { source: 'context_menu' });
      browser.tabs.create({ url });
    });
  }

  // 4. Toolbar Icon (browser_action): Open Verifier Dashboard
  if (browser.browserAction && browser.browserAction.onClicked) {
    browser.browserAction.onClicked.addListener(() => {
      browser.tabs.create({ url: browser.runtime.getURL('index.html') });
    });
  }

  // 5. Runtime message bridge for dashboard settings & original-URL bypass
  if (browser.runtime && browser.runtime.onMessage) {
    browser.runtime.onMessage.addListener((message) => {
      if (!message || typeof message !== 'object') return undefined;

      if (message.type === 'GET_SETTINGS') {
        return loadSettings().then((s) => ({ ok: true, settings: s }));
      }
      if (message.type === 'UPDATE_SETTINGS' && message.settings) {
        return saveSettings(message.settings).then((s) => ({ ok: true, settings: s }));
      }
      if (message.type === 'BYPASS_URL' && typeof message.url === 'string') {
        bypassUrls.set(message.url, Date.now() + BYPASS_TTL_MS);
        return Promise.resolve({ ok: true });
      }
      return undefined;
    });
  }

  // Initialize on startup and installation
  loadSettings();
  setupContextMenu();
  if (browser.runtime && browser.runtime.onInstalled) {
    browser.runtime.onInstalled.addListener(() => {
      loadSettings();
      setupContextMenu();
    });
  }
})();
