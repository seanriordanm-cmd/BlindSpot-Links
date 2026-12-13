/**
 * BlindSpot-Links — Shared Deterministic Citation & Link-Rot Resolution Engine
 *
 * Powers both:
 *  1. The hosted static web app (index.html + app.js) on GitHub Pages
 *  2. The Firefox Manifest V2 browser extension (manifest.json + background.js)
 *
 * Redirect / Recovery Priority Order (strictly deterministic, zero semantic guessing):
 *  Priority 1 — Existing Alive Links:
 *    - Verified deterministic URL structural fixes (extension mode, CORS-free HTTP 200 check)
 *    - Open Access full-text PDF / landing pages (OpenAlex best_oa_location & OA mirrors)
 *    - Canonical publisher / scholarly registry URLs (Crossref, OpenAlex, arXiv, PubMed/PMC)
 *  Priority 2 — Preserved Web Archives:
 *    - Internet Archive Wayback Machine (archive.org — gold standard)
 *
 * Classification Verdict (two-state):
 *  - VERIFIED_RECOVERED: Deterministic evidence found in Crossref, OpenAlex, a verified live
 *    canonical variant, or the Wayback Machine. Proves link rot rather than AI fabrication.
 *  - UNREGISTERED_FABRICATED: Zero footprint across scholarly registries and web archives.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.CiteResolver = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DOI_REGEX = /(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)/i;
  const ARXIV_REGEX = /(?:arxiv\.org\/(?:abs|pdf|html)\/|arxiv:\s*)(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)/i;
  const PMC_REGEX = /(?:(?:pmc\.)?ncbi\.nlm\.nih\.gov\/(?:pmc\/)?articles\/|pmc\/articles\/|pmcid[:\s]*)(PMC\d+)/i;
  const PMID_REGEX = /(?:pubmed\.ncbi\.nlm\.nih\.gov\/|ncbi\.nlm\.nih\.gov\/pubmed\/|pmid[:\s]*)(\d{5,9})/i;

  const TRACKING_PARAMS = new Set([
    'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
    'fbclid', 'gclid', 'mc_cid', 'mc_eid', 'ref', 'ref_src'
  ]);

  const DEFAULT_TIMEOUT_MS = 9500;
  const LIVE_PROBE_TIMEOUT_MS = 3500;
  // ChatGPT public release date (2022-11-30) — helpful provenance marker for pre-AI archives
  const AI_ERA_CUTOFF = '20221130000000';

  function isExtensionRuntime() {
    try {
      if (typeof browser !== 'undefined' && browser.runtime && browser.runtime.id) {
        return true;
      }
      if (typeof location !== 'undefined' && location.protocol === 'moz-extension:') {
        return true;
      }
    } catch (_) {
      // Ignore environment inspection errors
    }
    return false;
  }

  function stripTrailingCitationPunctuation(str) {
    let cleaned = String(str || '').trim();
    cleaned = cleaned.replace(/^[<"'(\[]+/, '');
    // Strip trailing punctuation that is commonly copied from bibliographies
    let prev;
    do {
      prev = cleaned;
      cleaned = cleaned.replace(/[.,;:'">]+$/, '');
      // Strip unbalanced closing paren or bracket at end
      if (cleaned.endsWith(')')) {
        const opens = (cleaned.match(/\(/g) || []).length;
        const closes = (cleaned.match(/\)/g) || []).length;
        if (closes > opens) cleaned = cleaned.slice(0, -1);
      }
      if (cleaned.endsWith(']')) {
        const opens = (cleaned.match(/\[/g) || []).length;
        const closes = (cleaned.match(/\]/g) || []).length;
        if (closes > opens) cleaned = cleaned.slice(0, -1);
      }
    } while (cleaned !== prev);
    return cleaned.trim();
  }

  function cleanDoi(rawDoi) {
    if (!rawDoi) return null;
    let doi = rawDoi;
    try {
      doi = decodeURIComponent(doi);
    } catch (_) {
      // Keep raw if malformed percent-encoding
    }
    doi = stripTrailingCitationPunctuation(doi);
    // Strip common trailing publisher path suffixes mistakenly captured inside a DOI match
    doi = doi.replace(/\/(?:full|abstract|pdf|epdf|meta|citedby|references|suppl|xml)$/i, '');
    return doi || null;
  }

  function upgradeWaybackUrl(url) {
    if (!url) return null;
    return String(url).replace(/^http:\/\/web\.archive\.org\//i, 'https://web.archive.org/');
  }

  function formatWaybackTimestamp(ts) {
    if (!ts || String(ts).length < 8) {
      return { iso: null, display: null, year: null, isPreAiEra: false };
    }
    const s = String(ts);
    const year = s.slice(0, 4);
    const month = s.slice(4, 6);
    const day = s.slice(6, 8);
    const iso = `${year}-${month}-${day}`;
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const mIdx = parseInt(month, 10) - 1;
    const display = mIdx >= 0 && mIdx < 12
      ? `${months[mIdx]} ${parseInt(day, 10)}, ${year}`
      : iso;
    return {
      iso,
      display,
      year: parseInt(year, 10),
      isPreAiEra: s.padEnd(14, '0') < AI_ERA_CUTOFF
    };
  }

  function normalizeForComparison(urlStr) {
    try {
      const u = new URL(urlStr);
      const host = u.hostname.toLowerCase().replace(/^www\./, '');
      const path = u.pathname.replace(/\/+$/, '') || '/';
      return `${host}${path}${u.search}`;
    } catch (_) {
      return String(urlStr || '').trim().toLowerCase();
    }
  }

  function stripScheme(urlStr) {
    return String(urlStr || '').replace(/^https?:\/\//i, '');
  }

  function flipScheme(urlStr) {
    if (/^https:\/\//i.test(urlStr)) return urlStr.replace(/^https:\/\//i, 'http://');
    if (/^http:\/\//i.test(urlStr)) return urlStr.replace(/^http:\/\//i, 'https://');
    return urlStr;
  }

  function extractDomain(urlStr) {
    try {
      return new URL(urlStr).hostname.replace(/^www\./i, '');
    } catch (_) {
      return null;
    }
  }

  function cleanTrackingParams(urlStr) {
    try {
      const u = new URL(urlStr);
      let changed = false;
      for (const key of Array.from(u.searchParams.keys())) {
        if (TRACKING_PARAMS.has(key.toLowerCase())) {
          u.searchParams.delete(key);
          changed = true;
        }
      }
      return changed ? u.toString() : urlStr;
    } catch (_) {
      return urlStr;
    }
  }

  /**
   * Parse raw user input (URL, DOI, arXiv, PubMed/PMC, or pasted citation snippet).
   */
  function parseInput(rawInput) {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed) {
      throw new Error('Please enter a URL or DOI to verify.');
    }

    const cleaned = stripTrailingCitationPunctuation(trimmed);

    // 1. Extract DOI if present anywhere in the input or URL
    let doi = null;
    const doiMatch = cleaned.match(DOI_REGEX);
    if (doiMatch) {
      doi = cleanDoi(doiMatch[1]);
    }

    // 2. Extract other deterministic persistent scholarly IDs
    let arxivId = null;
    const arxivMatch = cleaned.match(ARXIV_REGEX);
    if (arxivMatch) {
      arxivId = arxivMatch[1].replace(/\.pdf$/i, '');
    }

    let pmcId = null;
    const pmcMatch = cleaned.match(PMC_REGEX);
    if (pmcMatch) {
      pmcId = pmcMatch[1].toUpperCase();
    }

    let pmid = null;
    const pmidMatch = cleaned.match(PMID_REGEX);
    if (pmidMatch) {
      pmid = pmidMatch[1];
    }

    // 3. Determine normalized target URL
    const isBareDoi = Boolean(doi) && !/^https?:\/\//i.test(cleaned) && !/^[a-z0-9-]+\.[a-z]{2,}\//i.test(cleaned);
    let targetUrl = null;
    let urlWasCleaned = cleaned !== trimmed;

    if (isBareDoi) {
      targetUrl = `https://doi.org/${doi}`;
    } else if (/^https?:\/\//i.test(cleaned)) {
      targetUrl = cleaned;
    } else if (/^doi:\s*/i.test(cleaned) && doi) {
      targetUrl = `https://doi.org/${doi}`;
    } else if (/^[a-z0-9-]+(\.[a-z0-9-]+)+([/:?#].*)?$/i.test(cleaned)) {
      targetUrl = `https://${cleaned}`;
    } else if (arxivId) {
      targetUrl = `https://arxiv.org/abs/${arxivId}`;
    } else if (pmcId) {
      targetUrl = `https://pmc.ncbi.nlm.nih.gov/articles/${pmcId}/`;
    } else if (pmid) {
      targetUrl = `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`;
    } else if (doi) {
      targetUrl = `https://doi.org/${doi}`;
    }

    let parsedUrl = null;
    if (targetUrl) {
      try {
        parsedUrl = new URL(targetUrl);
        targetUrl = parsedUrl.toString();
      } catch (_) {
        throw new Error('Could not parse a valid URL or DOI from the input.');
      }
    } else {
      throw new Error('Input must be a valid HTTP/HTTPS URL or DOI (e.g., 10.1038/...).');
    }

    const trackingCleanedUrl = cleanTrackingParams(targetUrl);
    if (trackingCleanedUrl !== targetUrl) {
      urlWasCleaned = true;
    }

    return {
      raw: trimmed,
      cleaned,
      isBareDoi,
      doi,
      arxivId,
      pmcId,
      pmid,
      targetUrl,
      trackingCleanedUrl,
      schemeStrippedUrl: stripScheme(trackingCleanedUrl),
      domain: extractDomain(targetUrl),
      urlWasCleaned
    };
  }

  /**
   * Fetch JSON with AbortController timeout.
   */
  async function fetchJsonWithTimeout(url, timeoutMs) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs || DEFAULT_TIMEOUT_MS) : null;
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        signal: controller ? controller.signal : undefined
      });
      if (!response.ok) {
        return { ok: false, status: response.status, data: null };
      }
      const data = await response.json();
      return { ok: true, status: response.status, data };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        error: err && err.name === 'AbortError' ? 'Request timed out' : (err ? err.message : 'Network error'),
        data: null
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Shared soft-404 and homepage-redirect detector used by both direct HTTP probes and web-mode checks.
   */
  function isSoft404OrBadRedirect(finalUrl, originalTargetUrl) {
    if (!finalUrl) return false;
    try {
      const orig = new URL(originalTargetUrl);
      const fin = new URL(finalUrl);
      const origHasDeepPath = orig.pathname && orig.pathname !== '/' && orig.pathname.length > 2;
      const finIsHomepage = !fin.pathname || fin.pathname === '/' || /^\/(?:index\.(?:html?|php))?$/i.test(fin.pathname);
      // Reject silent redirect from a deep citation path to a generic homepage
      if (origHasDeepPath && finIsHomepage && orig.hostname.replace(/^www\./, '') === fin.hostname.replace(/^www\./, '')) {
        return true;
      }
      // Reject explicit 404/error/not-found redirect targets (including custom soft-404 pages like /errors/not_found.php)
      if (/(?:^|\/)(?:404|410|errors?|not[_-]?found|page[_-]?not[_-]?found|missing|gone|unavailable)(?:\.[a-z0-9]+|\/|$)/i.test(fin.pathname)) {
        return true;
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  /**
   * Deterministic structural live URL candidates (zero semantic/fuzzy guessing).
   * Flags `isPathVariant: true` on .html/.php/index path normalizations so the static web app
   * can also verify them without CORS errors.
   */
  function generateDeterministicLiveVariants(parsed) {
    const candidates = [];
    const seen = new Set([parsed.targetUrl]);
    const origNorm = normalizeForComparison(parsed.targetUrl);

    function add(url, label, reason, isPathVariant) {
      if (!url || seen.has(url)) return;
      try {
        const normalized = new URL(url).toString();
        if (seen.has(normalized)) return;
        seen.add(normalized);
        candidates.push({ url: normalized, label, reason, isPathVariant: Boolean(isPathVariant) });
      } catch (_) {
        // Ignore invalid URL
      }
    }

    // DOI resolver hosts are resolved deterministically via Crossref/OpenAlex, not path/www-toggled
    if (parsed.domain === 'doi.org' || parsed.domain === 'dx.doi.org') {
      return [];
    }

    try {
      const u = new URL(parsed.trackingCleanedUrl);
      const hasDeepPath = u.pathname && u.pathname !== '/' && u.pathname.length > 1;

      // 1. Strip legacy directory index filenames (/index.php, /index.html, /index.htm, /default.aspx)
      if (/\/(?:index\.(?:php|html?|jsp|asp)|default\.aspx?)$/i.test(u.pathname)) {
        const strippedIndex = new URL(u.toString());
        strippedIndex.protocol = 'https:';
        strippedIndex.pathname = u.pathname.replace(/\/(?:index\.(?:php|html?|jsp|asp)|default\.aspx?)$/i, '/');
        if (strippedIndex.pathname !== '/' || !hasDeepPath) {
          add(strippedIndex.toString(), 'Directory Index Canonical URL', 'Removed legacy /index.php or /index.html suffix', true);
        }
      } else if (/\.(?:html?|php|aspx?|jsp)$/i.test(u.pathname)) {
        // 2. Strip legacy .html / .htm / .php extension for clean-URL migrations
        const strippedExt = new URL(u.toString());
        strippedExt.protocol = 'https:';
        strippedExt.pathname = u.pathname.replace(/\.(?:html?|php|aspx?|jsp)$/i, '');
        if (strippedExt.pathname && strippedExt.pathname !== '/') {
          add(strippedExt.toString(), 'Clean Canonical URL (no .html/.php)', 'Removed legacy .html or .php extension', true);
        }
      } else if (!parsed.doi && hasDeepPath && !u.pathname.endsWith('/') && !/\.[a-z0-9]{2,5}$/i.test(u.pathname)) {
        // 3. Check .html and .php suffixes on extensionless non-DOI paths
        const withHtml = new URL(u.toString());
        withHtml.protocol = 'https:';
        withHtml.pathname = u.pathname + '.html';
        add(withHtml.toString(), 'HTML Extension Canonical URL', 'Added .html extension to path', true);

        const withPhp = new URL(u.toString());
        withPhp.protocol = 'https:';
        withPhp.pathname = u.pathname + '.php';
        add(withPhp.toString(), 'PHP Extension Canonical URL', 'Added .php extension to path', true);
      }

      // 4. Cleaned tracking params / punctuation
      if (parsed.trackingCleanedUrl !== parsed.targetUrl) {
        add(parsed.trackingCleanedUrl, 'Cleaned Canonical URL', 'Removed tracking parameters or trailing citation punctuation', false);
      }

      // 5. HTTPS upgrade (if original was http://)
      if (u.protocol === 'http:') {
        const httpsUrl = new URL(u.toString());
        httpsUrl.protocol = 'https:';
        add(httpsUrl.toString(), 'HTTPS Canonical Upgrade', 'Upgraded legacy http:// link to https://', false);
      }

      // 6. www. subdomain toggle
      const altHost = new URL(u.toString());
      altHost.protocol = 'https:';
      if (/^www\./i.test(altHost.hostname)) {
        altHost.hostname = altHost.hostname.replace(/^www\./i, '');
        add(altHost.toString(), 'Root Domain Variant (no www)', 'Checked canonical host without www. prefix', false);
      } else {
        altHost.hostname = 'www.' + altHost.hostname;
        add(altHost.toString(), 'WWW Subdomain Variant', 'Checked canonical host with www. prefix', false);
      }

      // 7. Trailing slash toggle on deep paths (only if non-file path)
      if (hasDeepPath && !/\.[a-z0-9]{2,5}$/i.test(u.pathname)) {
        const slashAlt = new URL(u.toString());
        slashAlt.pathname = u.pathname.endsWith('/') ? u.pathname.slice(0, -1) : u.pathname + '/';
        if (normalizeForComparison(slashAlt.toString()) !== origNorm || slashAlt.toString() !== parsed.targetUrl) {
          add(slashAlt.toString(), 'Normalized Path Variant', 'Normalized trailing slash', false);
        }
      }
    } catch (_) {
      // Ignore URL manipulation failures
    }

    return candidates.slice(0, 7);
  }

  /**
   * CORS-safe verification of .html/.php path variants for the static web app via Wayback Availability API.
   */
  async function probePathVariantCorsSafe(variant, originalTargetUrl, timeoutMs) {
    const bareTarget = stripScheme(variant.url);
    const apiUrl = `https://archive.org/wayback/available?url=${encodeURIComponent(bareTarget)}`;
    const res = await fetchJsonWithTimeout(apiUrl, timeoutMs);
    if (!res.ok || !res.data) {
      return { found: false };
    }
    const closest = res.data.archived_snapshots && res.data.archived_snapshots.closest;
    if (!closest || closest.available !== true || !closest.url) {
      return { found: false };
    }
    const statusStr = closest.status ? String(closest.status) : '200';
    if (!/^[23]\d\d$/.test(statusStr)) {
      return { found: false };
    }

    // Extract original captured URL from Wayback wrapper to check for soft-404 redirects
    const embeddedMatch = String(closest.url).match(/^https?:\/\/web\.archive\.org\/web\/\d+(?:[a-z_]+)?\/(https?:\/\/.+)$/i);
    const capturedTargetUrl = embeddedMatch ? embeddedMatch[1].replace(/:80\//, '/') : variant.url;
    if (isSoft404OrBadRedirect(capturedTargetUrl, originalTargetUrl)) {
      return { found: false };
    }
    // Ensure Wayback didn't simply return the original broken path
    if (normalizeForComparison(capturedTargetUrl) === normalizeForComparison(originalTargetUrl)) {
      return { found: false };
    }

    const timeInfo = formatWaybackTimestamp(closest.timestamp);
    const currentYear = new Date().getUTCFullYear();
    const isRecentLive = Boolean(timeInfo.year && (currentYear - timeInfo.year <= 3));

    return {
      found: true,
      alive: isRecentLive,
      status: statusStr,
      finalUrl: variant.url,
      snapshotUrl: upgradeWaybackUrl(closest.url),
      timestamp: closest.timestamp || null,
      ...timeInfo
    };
  }

  /**
   * Extension-only CORS-free HTTP liveness probe with soft-404 protection.
   */
  async function probeUrlLiveness(candidateUrl, originalTargetUrl) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), LIVE_PROBE_TIMEOUT_MS) : null;

    function isEphemeralAuthUrl(urlStr) {
      try {
        const u = new URL(urlStr);
        if (/^(?:idp|sso|auth|login)\./i.test(u.hostname)) return true;
        if (/(?:^|\/)(?:transit|shibboleth|wayf|oauth|saml)(?:\/|$)/i.test(u.pathname)) return true;
        return false;
      } catch (_) {
        return false;
      }
    }

    try {
      let res = await fetch(candidateUrl, {
        method: 'HEAD',
        redirect: 'follow',
        signal: controller ? controller.signal : undefined
      });
      // Some academic hosts reject HEAD with 405/403/501 — fall back to GET
      if (res.status === 405 || res.status === 403 || res.status === 501) {
        res = await fetch(candidateUrl, {
          method: 'GET',
          redirect: 'follow',
          signal: controller ? controller.signal : undefined
        });
      }
      const rawFinal = res.url || candidateUrl;
      const finalUrl = isEphemeralAuthUrl(rawFinal) ? candidateUrl : rawFinal;
      if (res.ok && !isSoft404OrBadRedirect(finalUrl, originalTargetUrl)) {
        return { alive: true, status: res.status, finalUrl };
      }
      return { alive: false, status: res.status, finalUrl };
    } catch (err) {
      return {
        alive: false,
        status: 0,
        error: err && err.name === 'AbortError' ? 'Timed out' : (err ? err.message : 'Network error')
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Query Crossref REST API for a DOI (using Crossref polite pool).
   */
  async function queryCrossref(doi, timeoutMs) {
    const start = Date.now();
    const apiUrl = `https://api.crossref.org/works/${encodeURIComponent(doi)}?mailto=blindspot-links@users.noreply.github.com`;
    const res = await fetchJsonWithTimeout(apiUrl, timeoutMs);
    const durationMs = Date.now() - start;

    if (!res.ok || !res.data || !res.data.message) {
      return {
        found: false,
        status: res.status,
        error: res.error || null,
        durationMs,
        apiUrl
      };
    }

    const msg = res.data.message;
    const title = Array.isArray(msg.title) && msg.title.length > 0 ? msg.title[0] : null;
    const containerTitle = Array.isArray(msg['container-title']) && msg['container-title'].length > 0
      ? msg['container-title'][0]
      : null;
    const publisher = msg.publisher || containerTitle || null;

    let year = null;
    const dateFields = ['published-print', 'published-online', 'issued', 'created'];
    for (const field of dateFields) {
      const parts = msg[field] && msg[field]['date-parts'] && msg[field]['date-parts'][0];
      if (parts && parts[0]) {
        year = parts[0];
        break;
      }
    }

    const authors = Array.isArray(msg.author)
      ? msg.author.slice(0, 5).map(a => [a.given, a.family].filter(Boolean).join(' ')).filter(Boolean)
      : [];

    const canonicalUrl = (msg.resource && msg.resource.primary && msg.resource.primary.URL)
      || msg.URL
      || `https://doi.org/${doi}`;

    const fullTextLinks = Array.isArray(msg.link)
      ? msg.link
          .filter(l => l && l.URL && /^https?:\/\//i.test(l.URL))
          .map(l => ({
            url: l.URL,
            contentType: l['content-type'] || ''
          }))
      : [];

    return {
      found: true,
      status: res.status,
      durationMs,
      apiUrl,
      metadata: {
        title,
        publisher,
        journal: containerTitle,
        year,
        authors,
        doi: msg.DOI || doi,
        type: msg.type || null
      },
      canonicalUrl,
      fullTextLinks
    };
  }

  /**
   * Query OpenAlex API by DOI, PMID, or PMCID (using OpenAlex polite pool).
   */
  async function queryOpenAlex(identifier, idKind, timeoutMs) {
    const start = Date.now();
    const polite = '?mailto=blindspot-links@users.noreply.github.com';
    let apiUrl;
    if (idKind === 'doi') {
      apiUrl = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(identifier)}${polite}`;
    } else if (idKind === 'pmid') {
      apiUrl = `https://api.openalex.org/works/pmid:${encodeURIComponent(identifier)}${polite}`;
    } else if (idKind === 'pmcid') {
      apiUrl = `https://api.openalex.org/works/pmcid:${encodeURIComponent(identifier)}${polite}`;
    } else {
      return { found: false, status: 0, durationMs: 0, apiUrl: null };
    }

    const res = await fetchJsonWithTimeout(apiUrl, timeoutMs);
    const durationMs = Date.now() - start;

    if (!res.ok || !res.data || !res.data.id) {
      return {
        found: false,
        status: res.status,
        error: res.error || null,
        durationMs,
        apiUrl
      };
    }

    const w = res.data;
    const title = w.display_name || w.title || null;
    const year = w.publication_year || null;
    const primarySource = w.primary_location && w.primary_location.source;
    const journal = primarySource && primarySource.display_name ? primarySource.display_name : null;
    const publisher = (primarySource && primarySource.host_organization_name) || journal || null;
    const authors = Array.isArray(w.authorships)
      ? w.authorships.slice(0, 5).map(a => a.author && a.author.display_name).filter(Boolean)
      : [];
    const extractedDoi = w.doi ? w.doi.replace(/^https?:\/\/doi\.org\//i, '') : null;

    const oaLinks = [];
    const seen = new Set();
    function pushOa(url, label, isPdf, hostName) {
      if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) return;
      seen.add(url);
      oaLinks.push({ url, label, isPdf: Boolean(isPdf), hostName: hostName || extractDomain(url) });
    }

    const bestOa = w.best_oa_location;
    if (bestOa) {
      const host = bestOa.source && bestOa.source.display_name ? bestOa.source.display_name : extractDomain(bestOa.pdf_url || bestOa.landing_page_url);
      if (bestOa.pdf_url) {
        pushOa(bestOa.pdf_url, 'Free Open Access PDF', true, host);
      }
      if (bestOa.landing_page_url) {
        pushOa(bestOa.landing_page_url, 'Open Access Copy', false, host);
      }
    }

    if (Array.isArray(w.locations)) {
      for (const loc of w.locations) {
        if (!loc || !loc.is_oa) continue;
        const host = loc.source && loc.source.display_name ? loc.source.display_name : extractDomain(loc.pdf_url || loc.landing_page_url);
        if (loc.pdf_url) pushOa(loc.pdf_url, 'Repository OA PDF', true, host);
        if (loc.landing_page_url) pushOa(loc.landing_page_url, 'Open Access Repository', false, host);
        if (oaLinks.length >= 4) break;
      }
    }

    const canonicalUrl = (w.primary_location && w.primary_location.landing_page_url)
      || w.doi
      || null;

    return {
      found: true,
      status: res.status,
      durationMs,
      apiUrl,
      metadata: {
        title,
        publisher,
        journal,
        year,
        authors,
        doi: extractedDoi,
        isOa: Boolean(w.open_access && w.open_access.is_oa),
        oaStatus: (w.open_access && w.open_access.oa_status) || null,
        citedByCount: typeof w.cited_by_count === 'number' ? w.cited_by_count : null
      },
      canonicalUrl,
      oaLinks
    };
  }

  /**
   * Query Internet Archive Wayback Machine Availability API (archive.org).
   * Uses protocol-stripped canonical lookup first (fastest & avoids intermittent HTTPS index timeouts),
   * with automatic retry on exact/alternate scheme and optional CDX fallback inside the Firefox extension.
   */
  async function queryWayback(parsed, options) {
    const start = Date.now();
    const timeoutMs = (options && options.timeoutMs) || DEFAULT_TIMEOUT_MS;
    const canUseCdx = Boolean(options && options.canProbeLive);

    const queryTargets = [];
    const seenTargets = new Set();
    function addTarget(u) {
      if (u && !seenTargets.has(u)) {
        seenTargets.add(u);
        queryTargets.push(u);
      }
    }

    // Scheme-stripped canonical lookup hits Wayback's SURT index reliably across http/https captures
    addTarget(parsed.schemeStrippedUrl);
    addTarget(parsed.trackingCleanedUrl);
    addTarget(flipScheme(parsed.trackingCleanedUrl));

    let lastError = null;
    let lastApiUrl = null;

    for (let i = 0; i < queryTargets.length; i++) {
      const target = queryTargets[i];
      const apiUrl = `https://archive.org/wayback/available?url=${encodeURIComponent(target)}`;
      lastApiUrl = apiUrl;

      const res = await fetchJsonWithTimeout(apiUrl, timeoutMs);
      if (!res.ok) {
        lastError = res.error || `HTTP ${res.status}`;
        continue;
      }

      const data = res.data || {};
      const closest = data.archived_snapshots && data.archived_snapshots.closest;
      if (closest && closest.available === true && closest.url) {
        const statusStr = closest.status ? String(closest.status) : '200';
        // Guard against archived 404/410/5xx error pages
        if (/^[23]\d\d$/.test(statusStr)) {
          const snapshotUrl = upgradeWaybackUrl(closest.url);
          const timeInfo = formatWaybackTimestamp(closest.timestamp);
          return {
            found: true,
            source: 'Wayback Machine Availability API',
            durationMs: Date.now() - start,
            apiUrl,
            snapshotUrl,
            timestamp: closest.timestamp || null,
            snapshotStatus: statusStr,
            ...timeInfo
          };
        }
      }

      // If Wayback returned cleanly with NO error and empty snapshots on the canonical scheme-stripped query,
      // don't hammer extra queries unless there was an API error/timeout.
      if (!data.error && i === 0) {
        // Still try exact targetUrl once if trackingCleanedUrl differed in path/query
        if (parsed.trackingCleanedUrl === parsed.targetUrl) {
          break;
        }
      } else if (data.error) {
        lastError = data.error.message || data.error.code || 'Wayback timeout';
      }
    }

    // Extension-only fallback: Wayback CDX API (lacks ACAO header on static web pages)
    if (canUseCdx) {
      const cdxUrl = `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(parsed.schemeStrippedUrl)}&output=json&filter=statuscode:200&limit=-1`;
      const cdxRes = await fetchJsonWithTimeout(cdxUrl, timeoutMs);
      if (cdxRes.ok && Array.isArray(cdxRes.data) && cdxRes.data.length >= 2) {
        const row = cdxRes.data[1];
        const ts = row[1];
        const orig = row[2];
        if (ts && orig) {
          const snapshotUrl = `https://web.archive.org/web/${ts}/${orig}`;
          const timeInfo = formatWaybackTimestamp(ts);
          return {
            found: true,
            source: 'Wayback Machine CDX Index',
            durationMs: Date.now() - start,
            apiUrl: cdxUrl,
            snapshotUrl,
            timestamp: ts,
            snapshotStatus: '200',
            ...timeInfo
          };
        }
      }
    }

    return {
      found: false,
      durationMs: Date.now() - start,
      apiUrl: lastApiUrl,
      error: lastError
    };
  }

  /**
   * Main deterministic resolution entry point.
   *
   * @param {string} input - Broken URL, DOI, or scholarly identifier
   * @param {object} [options] - { canProbeLive?: boolean, timeoutMs?: number }
   * @returns {Promise<object>} Structured verdict, prioritized recovery links, metadata, and trace
   */
  async function resolve(input, options) {
    const opts = options || {};
    const startedAt = Date.now();
    const canProbeLive = typeof opts.canProbeLive === 'boolean' ? opts.canProbeLive : isExtensionRuntime();
    const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;

    const parsed = parseInput(input);
    const trace = [];

    // Trace Step 1: Deterministic Input Parsing
    const idTags = [];
    if (parsed.doi) idTags.push(`DOI ${parsed.doi}`);
    if (parsed.arxivId) idTags.push(`arXiv:${parsed.arxivId}`);
    if (parsed.pmcId) idTags.push(parsed.pmcId);
    if (parsed.pmid) idTags.push(`PMID:${parsed.pmid}`);

    trace.push({
      id: 'parse',
      stage: 'Input Parsing',
      priority: 0,
      source: 'Deterministic Parser',
      status: 'hit',
      summary: idTags.length > 0
        ? `Extracted ${idTags.join(', ')} from input`
        : `Normalized target URL on ${parsed.domain || 'target host'}`,
      detail: parsed.targetUrl,
      durationMs: 0
    });

    // Launch deterministic checks in parallel
    const effectiveDoi = parsed.doi || (parsed.arxivId ? `10.48550/arXiv.${parsed.arxivId}` : null);

    const crossrefPromise = effectiveDoi
      ? queryCrossref(effectiveDoi, timeoutMs)
      : Promise.resolve(null);

    let openAlexPromise;
    if (effectiveDoi) {
      openAlexPromise = queryOpenAlex(effectiveDoi, 'doi', timeoutMs);
    } else if (parsed.pmcId) {
      openAlexPromise = queryOpenAlex(parsed.pmcId, 'pmcid', timeoutMs);
    } else if (parsed.pmid) {
      openAlexPromise = queryOpenAlex(parsed.pmid, 'pmid', timeoutMs);
    } else {
      openAlexPromise = Promise.resolve(null);
    }

    const waybackPromise = queryWayback(parsed, { timeoutMs, canProbeLive });

    // Deterministic structural URL checks:
    // - Extension mode: direct CORS-free HTTP 200 probes across all structural variants (.html/.php, index, https, www)
    // - Static Web App mode: CORS-safe verification of .html/.php & /index.* path variants
    let liveProbeDurationMs = 0;
    let liveVariantsPromise = Promise.resolve([]);
    if (!parsed.isBareDoi) {
      const allVariants = generateDeterministicLiveVariants(parsed);
      const targetVariants = canProbeLive ? allVariants : allVariants.filter(v => v.isPathVariant);
      if (targetVariants.length > 0) {
        const probeStart = Date.now();
        liveVariantsPromise = Promise.all(
          targetVariants.map(async (variant) => {
            const probe = canProbeLive
              ? await probeUrlLiveness(variant.url, parsed.targetUrl)
              : await probePathVariantCorsSafe(variant, parsed.targetUrl, timeoutMs);
            return { ...variant, ...probe };
          })
        ).then((results) => {
          liveProbeDurationMs = Date.now() - probeStart;
          return results;
        });
      }
    }

    const [crossref, openAlex, wayback, liveProbes] = await Promise.all([
      crossrefPromise,
      openAlexPromise,
      waybackPromise,
      liveVariantsPromise
    ]);

    // If in extension mode and direct live probes + direct wayback both missed, check Wayback on .html/.php path variants too
    if (canProbeLive && !parsed.isBareDoi && !(wayback && wayback.found) && !(liveProbes || []).some(p => p.alive)) {
      const pathOnly = (liveProbes || []).filter(v => v.isPathVariant);
      if (pathOnly.length > 0) {
        const fallbackChecks = await Promise.all(
          pathOnly.map(async (v) => {
            const wbProbe = await probePathVariantCorsSafe(v, parsed.targetUrl, timeoutMs);
            return Object.assign(v, wbProbe, { alive: false });
          })
        );
        void fallbackChecks;
      }
    }

    // Build Priority 1 (Existing Alive Links) and Priority 2 (Web Archives) lists
    const priority1Links = [];
    const priority2Links = [];
    const seenUrls = new Set();
    const brokenNorm = parsed.isBareDoi
      ? null
      : normalizeForComparison(parsed.urlWasCleaned && /^https?:\/\//i.test(parsed.raw) ? parsed.raw : parsed.targetUrl);

    function addRecoveryLink(list, linkObj) {
      if (!linkObj || !linkObj.url || !/^https?:\/\//i.test(linkObj.url)) return;
      const norm = normalizeForComparison(linkObj.url);
      if (seenUrls.has(norm)) return;
      seenUrls.add(norm);
      list.push(linkObj);
    }

    // Record Priority 1A: Deterministic Structural Live / Canonical URL Variants (Extension & Web modes)
    const aliveStructural = (liveProbes || []).filter(p => p.alive);
    const archivedStructural = (liveProbes || []).filter(p => !p.alive && p.found && p.snapshotUrl);

    if (!parsed.isBareDoi) {
      if (aliveStructural.length > 0) {
        for (const hit of aliveStructural) {
          addRecoveryLink(priority1Links, {
            priority: 1,
            tier: 'LIVE_STRUCTURAL',
            badge: canProbeLive ? 'Priority 1 · Live Link' : 'Priority 1 · Canonical URL',
            label: hit.label,
            url: hit.finalUrl || hit.url,
            source: canProbeLive ? 'Direct HTTP 200 Verification' : 'Deterministic .html/.php Canonicalizer',
            verifiedLive: true,
            description: canProbeLive
              ? `${hit.reason} (verified HTTP ${hit.status})`
              : `${hit.reason} (verified canonical target)`
          });
          if (!canProbeLive && hit.snapshotUrl && !(wayback && wayback.found)) {
            addRecoveryLink(priority2Links, {
              priority: 2,
              tier: 'ARCHIVE_WAYBACK',
              badge: 'Priority 2 · archive.org',
              label: `Wayback Machine Snapshot (${hit.display || 'Preserved'})`,
              url: hit.snapshotUrl,
              source: 'Internet Archive',
              verifiedLive: true,
              timestamp: hit.timestamp,
              snapshotDate: hit.display,
              isPreAiEra: hit.isPreAiEra,
              description: `Preserved backup capture of canonical URL (${hit.display || 'archive.org'})`
            });
          }
        }
        trace.push({
          id: 'live-probe',
          stage: 'Priority 1 · URL Canonicalizer',
          priority: 1,
          source: 'Deterministic URL Canonicalizer',
          status: 'hit',
          summary: canProbeLive
            ? `Found live HTTP ${aliveStructural[0].status} canonical URL (${aliveStructural[0].label})`
            : `${aliveStructural[0].label} verified (${aliveStructural[0].finalUrl || aliveStructural[0].url})`,
          detail: aliveStructural[0].finalUrl || aliveStructural[0].url,
          durationMs: liveProbeDurationMs
        });
      } else if (archivedStructural.length > 0) {
        for (const arch of archivedStructural) {
          addRecoveryLink(priority2Links, {
            priority: 2,
            tier: 'ARCHIVE_WAYBACK',
            badge: 'Priority 2 · archive.org',
            label: `Wayback Machine Snapshot (${arch.display || 'Preserved'})`,
            url: arch.snapshotUrl,
            source: 'Internet Archive (.html/.php variant)',
            verifiedLive: true,
            timestamp: arch.timestamp,
            snapshotDate: arch.display,
            isPreAiEra: arch.isPreAiEra,
            description: `${arch.reason} — preserved on ${arch.display || 'archive.org'}`
          });
        }
        trace.push({
          id: 'live-probe',
          stage: 'Priority 1 · URL Canonicalizer',
          priority: 1,
          source: 'Deterministic URL Canonicalizer',
          status: 'hit',
          summary: `${archivedStructural[0].label} matched historical archive (${archivedStructural[0].display || 'preserved'})`,
          detail: archivedStructural[0].snapshotUrl,
          durationMs: liveProbeDurationMs
        });
      } else if ((liveProbes || []).length > 0) {
        trace.push({
          id: 'live-probe',
          stage: 'Priority 1 · URL Canonicalizer',
          priority: 1,
          source: 'Deterministic URL Canonicalizer',
          status: 'miss',
          summary: canProbeLive
            ? `Checked ${liveProbes.length} deterministic URL variant(s) (.html/.php, index, https, www) — none live`
            : `Checked ${liveProbes.length} .html/.php canonical path variant(s) — no match`,
          detail: parsed.targetUrl,
          durationMs: liveProbeDurationMs
        });
      } else {
        trace.push({
          id: 'live-probe',
          stage: 'Priority 1 · URL Canonicalizer',
          priority: 1,
          source: 'Deterministic URL Canonicalizer',
          status: 'skipped',
          summary: 'No .html/.php path variant applicable for this URL',
          detail: parsed.targetUrl,
          durationMs: 0
        });
      }
    }

    // Record Priority 1B: Crossref & OpenAlex Scholarly Registries
    if (crossref) {
      if (crossref.found) {
        trace.push({
          id: 'crossref',
          stage: 'Priority 1 · Scholarly Registry',
          priority: 1,
          source: 'Crossref REST API',
          status: 'hit',
          summary: `Registered DOI found (${crossref.metadata.publisher || 'Publisher verified'}${crossref.metadata.year ? ', ' + crossref.metadata.year : ''})`,
          detail: crossref.metadata.title || crossref.canonicalUrl,
          url: crossref.apiUrl,
          durationMs: crossref.durationMs
        });
      } else {
        trace.push({
          id: 'crossref',
          stage: 'Priority 1 · Scholarly Registry',
          priority: 1,
          source: 'Crossref REST API',
          status: crossref.status === 404 ? 'miss' : 'error',
          summary: crossref.status === 404
            ? `DOI not registered in Crossref (HTTP 404)`
            : `Crossref lookup unavailable (${crossref.error || 'HTTP ' + crossref.status})`,
          detail: effectiveDoi,
          url: crossref.apiUrl,
          durationMs: crossref.durationMs
        });
      }
    } else {
      trace.push({
        id: 'crossref',
        stage: 'Priority 1 · Scholarly Registry',
        priority: 1,
        source: 'Crossref REST API',
        status: 'skipped',
        summary: 'No DOI detected in URL — skipped Crossref DOI lookup',
        detail: 'Proceeding to OpenAlex / Wayback Machine verification',
        durationMs: 0
      });
    }

    if (openAlex) {
      if (openAlex.found) {
        const oaNote = openAlex.oaLinks.length > 0
          ? ` + ${openAlex.oaLinks.length} Open Access link(s)`
          : '';
        trace.push({
          id: 'openalex',
          stage: 'Priority 1 · Open Access Registry',
          priority: 1,
          source: 'OpenAlex API',
          status: 'hit',
          summary: `Indexed work confirmed${oaNote}`,
          detail: openAlex.metadata.title || openAlex.canonicalUrl || 'Verified scholarly record',
          url: openAlex.apiUrl,
          durationMs: openAlex.durationMs
        });
      } else {
        trace.push({
          id: 'openalex',
          stage: 'Priority 1 · Open Access Registry',
          priority: 1,
          source: 'OpenAlex API',
          status: openAlex.status === 404 ? 'miss' : 'error',
          summary: openAlex.status === 404
            ? 'Not indexed in OpenAlex (HTTP 404)'
            : `OpenAlex lookup unavailable (${openAlex.error || 'HTTP ' + openAlex.status})`,
          detail: effectiveDoi || parsed.pmcId || parsed.pmid || parsed.targetUrl,
          url: openAlex.apiUrl,
          durationMs: openAlex.durationMs
        });
      }
    } else {
      trace.push({
        id: 'openalex',
        stage: 'Priority 1 · Open Access Registry',
        priority: 1,
        source: 'OpenAlex API',
        status: 'skipped',
        summary: 'No scholarly identifier (DOI/arXiv/PMID/PMCID) in URL — skipped OpenAlex',
        detail: 'Proceeding to Wayback Machine archive verification',
        durationMs: 0
      });
    }

    // Collect deterministic Priority 1 Live Links from OpenAlex & Crossref (OA first, then canonical)
    const registryLiveCandidates = [];

    if (openAlex && openAlex.found) {
      for (const oa of openAlex.oaLinks) {
        registryLiveCandidates.push({
          priority: 1,
          tier: oa.isPdf ? 'LIVE_OA_PDF' : 'LIVE_OA',
          badge: 'Priority 1 · Live OA Copy',
          label: oa.label,
          url: oa.url,
          source: `OpenAlex (${oa.hostName || 'Open Access'})`,
          verifiedLive: false,
          description: oa.isPdf ? 'Free full-text PDF hosted by an indexed repository' : 'Free Open Access version indexed by OpenAlex'
        });
      }
    }

    if (crossref && crossref.found && crossref.canonicalUrl) {
      registryLiveCandidates.push({
        priority: 1,
        tier: 'LIVE_CANONICAL',
        badge: 'Priority 1 · Canonical URL',
        label: 'Canonical Publisher URL',
        url: crossref.canonicalUrl,
        source: 'Crossref DOI Registry',
        verifiedLive: false,
        description: `Registered publisher destination for DOI ${crossref.metadata.doi}`
      });
    }

    if (openAlex && openAlex.found && openAlex.canonicalUrl) {
      registryLiveCandidates.push({
        priority: 1,
        tier: 'LIVE_CANONICAL',
        badge: 'Priority 1 · Canonical URL',
        label: 'Canonical Landing Page',
        url: openAlex.canonicalUrl,
        source: 'OpenAlex Registry',
        verifiedLive: false,
        description: 'Primary indexed landing page for this work'
      });
    }

    // Deterministic canonical URLs for verified arXiv / PMC / PubMed records
    if (parsed.arxivId && ((openAlex && openAlex.found) || (crossref && crossref.found))) {
      registryLiveCandidates.push({
        priority: 1,
        tier: 'LIVE_OA',
        badge: 'Priority 1 · Live Preprint',
        label: 'arXiv Canonical Abstract',
        url: `https://arxiv.org/abs/${parsed.arxivId}`,
        source: 'arXiv Canonical Resolver',
        verifiedLive: false,
        description: `Canonical arXiv record for ${parsed.arxivId}`
      });
    }

    if ((crossref && crossref.found) || (openAlex && openAlex.found)) {
      const resolvedDoi = (crossref && crossref.found && crossref.metadata.doi)
        || (openAlex && openAlex.found && openAlex.metadata.doi)
        || effectiveDoi;
      if (resolvedDoi) {
        registryLiveCandidates.push({
          priority: 1,
          tier: 'LIVE_DOI',
          badge: 'Priority 1 · DOI Resolver',
          label: 'Official DOI.org Redirect',
          url: `https://doi.org/${resolvedDoi}`,
          source: 'DOI Foundation',
          verifiedLive: false,
          description: `Persistent identifier https://doi.org/${resolvedDoi}`
        });
      }
    }

    // Filter out any candidate that is identical to the broken original URL
    const filteredRegistryCandidates = registryLiveCandidates.filter(c => {
      if (!brokenNorm) return true;
      return normalizeForComparison(c.url) !== brokenNorm;
    });

    // In Firefox extension mode, verify liveness of top registry links so dead publisher URLs don't beat live OA/Wayback!
    if (canProbeLive && filteredRegistryCandidates.length > 0) {
      const probed = await Promise.all(
        filteredRegistryCandidates.slice(0, 4).map(async (c) => {
          const probe = await probeUrlLiveness(c.url, parsed.targetUrl);
          return { ...c, verifiedLive: probe.alive, probeStatus: probe.status };
        })
      );
      // Put verified HTTP 200 live links first; keep unprobed/non-200 canonical links behind verified ones
      const verified = probed.filter(p => p.verifiedLive);
      const others = probed.filter(p => !p.verifiedLive);
      for (const item of [...verified, ...others]) {
        addRecoveryLink(priority1Links, item);
      }
    } else {
      for (const item of filteredRegistryCandidates) {
        addRecoveryLink(priority1Links, item);
      }
    }

    // Record Priority 2: Wayback Machine (archive.org — gold standard)
    if (wayback && wayback.found) {
      const preAiText = wayback.isPreAiEra ? ' · Pre-AI archive' : '';
      addRecoveryLink(priority2Links, {
        priority: 2,
        tier: 'ARCHIVE_WAYBACK',
        badge: 'Priority 2 · archive.org',
        label: `Wayback Machine Snapshot (${wayback.display || 'Preserved'})`,
        url: wayback.snapshotUrl,
        source: wayback.source || 'Internet Archive',
        verifiedLive: true,
        timestamp: wayback.timestamp,
        snapshotDate: wayback.display,
        isPreAiEra: wayback.isPreAiEra,
        description: `HTTP ${wayback.snapshotStatus || '200'} historical capture preserved on ${wayback.display || 'archive.org'}${preAiText}`
      });

      trace.push({
        id: 'wayback',
        stage: 'Priority 2 · Web Archive',
        priority: 2,
        source: 'Wayback Machine (archive.org)',
        status: 'hit',
        summary: `Preserved HTTP ${wayback.snapshotStatus || '200'} snapshot from ${wayback.display || wayback.timestamp}${preAiText}`,
        detail: wayback.snapshotUrl,
        url: wayback.snapshotUrl,
        durationMs: wayback.durationMs
      });
    } else {
      trace.push({
        id: 'wayback',
        stage: 'Priority 2 · Web Archive',
        priority: 2,
        source: 'Wayback Machine (archive.org)',
        status: wayback && wayback.error ? 'error' : 'miss',
        summary: wayback && wayback.error
          ? `No snapshot returned (${wayback.error})`
          : 'No archived snapshot found in the Wayback Machine',
        detail: parsed.schemeStrippedUrl,
        url: `https://web.archive.org/web/*/${parsed.targetUrl}`,
        durationMs: wayback ? wayback.durationMs : 0
      });
    }

    // Merge recovery links strictly by priority: Priority 1 (Live) -> Priority 2 (Archive)
    const recoveryLinks = [...priority1Links, ...priority2Links];

    // If inside extension and every Priority 1 link was probed as dead while Wayback is alive,
    // promote Wayback ahead of confirmed-dead publisher links so auto-redirect always lands on a working page!
    if (canProbeLive && priority1Links.length > 0 && priority2Links.length > 0) {
      const hasAliveP1 = priority1Links.some(l => l.verifiedLive);
      if (!hasAliveP1) {
        recoveryLinks.sort((a, b) => (b.verifiedLive ? 1 : 0) - (a.verifiedLive ? 1 : 0));
      }
    }

    // Secondary unverified archive lookup links (never used to mark a citation as verified)
    const secondaryArchives = [
      {
        label: 'Search archive.today',
        url: `https://archive.today/newest/${parsed.targetUrl}`,
        source: 'archive.today'
      },
      {
        label: 'Search Memento TimeTravel',
        url: `https://timetravel.mementoweb.org/list/2020/${parsed.targetUrl}`,
        source: 'Memento Aggregator'
      }
    ];

    // Assemble unified metadata
    const crMeta = (crossref && crossref.found && crossref.metadata) || {};
    const oaMeta = (openAlex && openAlex.found && openAlex.metadata) || {};

    const fallbackArch = (wayback && wayback.found ? wayback : null) || archivedStructural[0] || aliveStructural[0] || null;
    const verifiedRegistry = Boolean((crossref && crossref.found) || (openAlex && openAlex.found));
    const verifiedArchive = Boolean((wayback && wayback.found) || archivedStructural.length > 0);
    const verifiedLiveVariant = aliveStructural.length > 0;

    const isVerified = verifiedRegistry || verifiedArchive || verifiedLiveVariant;
    const verdict = isVerified ? 'VERIFIED_RECOVERED' : 'UNREGISTERED_FABRICATED';

    let verdictReason;
    if (verifiedLiveVariant) {
      verdictReason = canProbeLive
        ? 'A live canonical URL was deterministically verified with HTTP 200 — this citation broke due to URL drift, not AI hallucination.'
        : 'A canonical .html/.php URL target was deterministically verified — this citation broke due to URL path drift, not AI hallucination.';
    } else if (verifiedRegistry && verifiedArchive) {
      verdictReason = 'Confirmed in scholarly registries (Crossref/OpenAlex) and preserved in the Internet Archive. Genuine citation affected by link rot.';
    } else if (verifiedRegistry) {
      verdictReason = 'Confirmed as a registered scholarly work in Crossref/OpenAlex. Genuine citation with live canonical or Open Access recovery.';
    } else if (verifiedArchive) {
      const archDate = (wayback && wayback.found && wayback.display) || (archivedStructural[0] && archivedStructural[0].display) || 'archive.org';
      const archPreAi = Boolean((wayback && wayback.found && wayback.isPreAiEra) || (archivedStructural[0] && archivedStructural[0].isPreAiEra));
      const eraNote = archPreAi
        ? ` Preserved on ${archDate} (pre-AI era), proving ordinary link rot rather than AI fabrication.`
        : ` Preserved on ${archDate}, proving this URL existed online and broke due to link rot.`;
      verdictReason = `Verified via Internet Archive Wayback Machine.${eraNote}`;
    } else {
      verdictReason = 'Zero matches across Crossref, OpenAlex, and the Internet Archive Wayback Machine. No deterministic registry or historical web footprint exists for this citation.';
    }

    const metadata = {
      title: crMeta.title || oaMeta.title || null,
      publisher: crMeta.publisher || oaMeta.publisher || parsed.domain || null,
      journal: crMeta.journal || oaMeta.journal || null,
      year: crMeta.year || oaMeta.year || (fallbackArch && fallbackArch.year ? fallbackArch.year : null),
      authors: (crMeta.authors && crMeta.authors.length ? crMeta.authors : oaMeta.authors) || [],
      doi: crMeta.doi || oaMeta.doi || parsed.doi || null,
      domain: parsed.domain,
      snapshotDate: fallbackArch && fallbackArch.display ? fallbackArch.display : null,
      snapshotIso: fallbackArch && fallbackArch.iso ? fallbackArch.iso : null,
      isPreAiEra: Boolean(fallbackArch && fallbackArch.isPreAiEra),
      isOa: Boolean(oaMeta.isOa || (openAlex && openAlex.found && openAlex.oaLinks.length > 0))
    };

    return {
      verdict,
      verdictLabel: isVerified ? 'VERIFIED — LINK ROT RECOVERED' : 'UNREGISTERED — POSSIBLE FABRICATION',
      verdictReason,
      input: parsed,
      metadata,
      primaryTarget: recoveryLinks[0] || null,
      priority1Links,
      priority2Links,
      recoveryLinks,
      secondaryArchives,
      sources: {
        crossref: Boolean(crossref && crossref.found),
        openAlex: Boolean(openAlex && openAlex.found),
        wayback: verifiedArchive,
        liveStructural: verifiedLiveVariant
      },
      trace,
      totalDurationMs: Date.now() - startedAt,
      runtimeMode: canProbeLive ? 'extension' : 'web'
    };
  }

  return {
    resolve,
    parseInput,
    upgradeWaybackUrl,
    formatWaybackTimestamp,
    isExtensionRuntime
  };
});
