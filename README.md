# BlindSpot-Links

**A Firefox browser extension and static verification dashboard that automatically rescues dead academic links—prioritizing existing alive links first and Internet Archive (`archive.org`) snapshots second—to separate ordinary link rot from AI citation hallucinations.**

- **Live Static Web Demo (GitHub Pages):** [https://seanriordanm-cmd.github.io/BlindSpot-Links/](https://seanriordanm-cmd.github.io/BlindSpot-Links/)
- **Clickable Judge Test Cases Page:** [https://seanriordanm-cmd.github.io/BlindSpot-Links/test-cases.html](https://seanriordanm-cmd.github.io/BlindSpot-Links/test-cases.html)
- **Target Browser:** Mozilla Firefox (Manifest V2 — zero-build, instant load via `about:debugging`)
- **Competition:** Blind Spot Hackathon (*24-hour hackathon solving neglected real-world problems "after the headlines"*)

---

## 1. The Problem: "After the Headlines"

In 2023–2024, high-profile AI citation hallucination scandals (such as *Mata v. Avianca*) dominated legal and academic headlines. In response, universities, journals, and courts rapidly adopted automated AI citation-checking tools (e.g., GPTZero's Hallucination Detector).

Once the headlines faded, an overlooked collateral-damage blind spot emerged: **automated checkers routinely treat any dead URL (`HTTP 404` / `410` or expired host) as evidence of a fabricated AI citation**, creating false-positive misconduct flags against real scholarship affected by ordinary web link rot.

### Empirical False-Positive Findings

We tested leading citation checkers against real, pre-AI university web pages that have since rotted alongside synthetic fabricated controls:

1. **GPTZero Hallucination Detector — Real UH Law Profile Flagged Red:**
   When scanning a 4-citation APA bibliography, **GPTZero's Hallucination Detector** marked the genuine, pre-AI University of Houston URL (`http://www.uh.edu/pride-stories/richard-haynes/index.php` — *"Alum Richard Haynes Creates a Legal Legacy"*, archived May 8, 2015) red as *"contain errors or not found online,"* grouping a real university profile directly alongside two completely fabricated references.
2. **CiteKit Link Checker — UC Berkeley Law Guide Scored Identically to Fake Citations:**
   When tested on the real rotted UC Berkeley Law Robbins Collection URL (`https://www.law.berkeley.edu/library/robbins/CommonLawCivilLawTraditions.html`, archived January 5, 2019) alongside two synthetic fabricated references, **CiteKit** (a highly similar purpose-built tool for academics) marked all three equally broken (`0 valid / 3 broken`) without recovering the archived source or distinguishing link rot from AI fabrication.

---

## 2. Architecture & Deterministic Rescue Cascade

`BlindSpot-Links` uses a **single shared resolution engine (`resolver.js`)** with zero external runtime dependencies, zero backend servers, and zero risky LLM/semantic guessing.

```text
BlindSpot-Links/
├── resolver.js      # Shared deterministic verification & priority-ranking engine
├── background.js    # Firefox MV2 auto-interceptor (404/410 & dead domains), context menu & toolbar action
├── manifest.json    # Firefox Manifest V2 extension definition
├── index.html       # Minimal link checker & extension dashboard (GitHub Pages + moz-extension://)
├── test-cases.html  # Clickable 404 test suite for judges (live redirects, archive.org, controls)
├── app.js           # CSP-compliant UI controller & extension settings bridge
├── styles.css       # Minimal utility stylesheet
└── icons/           # Extension icons (SVG + 48/96/128 PNG)
```

### Strict Two-Tier Redirect Priority (Zero Semantic Guessing)

Every dead URL or DOI runs through a strictly deterministic cascade:

1. **Priority 1 — Existing Alive Links (Checked First):**
   - **Deterministic URL Structural Fixes (Firefox Extension mode, CORS-free HTTP 200 verification):** Strips tracking parameters (`utm_*`) and accidental citation punctuation, tests `http://` → `https://` upgrades, `www.` toggles, and legacy `/index.php` or `/index.html` cleanup—accepting a variant **only** after verifying a real HTTP `200 OK` response with soft-404 protection (rejecting redirects to homepages or `/errors/not_found.php`).
   - **Scholarly Registry & Open Access Resolution:** Extracts any DOI (`10.xxxx/...`), arXiv ID, PubMed ID, or PMCID and queries **Crossref** (`api.crossref.org`) and **OpenAlex** (`api.openalex.org`) in parallel to surface free Open Access PDFs (`best_oa_location`), canonical publisher URLs, and official `doi.org` links.
2. **Priority 2 — Preserved Web Archives (`archive.org` Gold Standard):**
   - Queries the **Internet Archive Wayback Machine Availability API** (`archive.org/wayback/available`) using canonical scheme-normalized lookups (plus Wayback CDX fallback inside the Firefox extension), upgrades returned `http://` snapshot URLs to `https://`, guards against archived 404s, and highlights **pre-AI provenance dates** (captures preserved before November 30, 2022).

### Two-State Classification Verdict

| Verdict | Criteria | Meaning |
| :--- | :--- | :--- |
| **`VERIFIED_RECOVERED`** (Green) | Confirmed in **Crossref**, **OpenAlex**, a verified live structural variant, or the **Wayback Machine** | Genuine source affected by ordinary link rot; provides ranked Priority 1 (Live) and Priority 2 (`archive.org`) recovery buttons and full audit trace. |
| **`UNREGISTERED_FABRICATED`** (Red) | **Zero** matches across Crossref, OpenAlex, live structural probe, and Wayback Machine | No deterministic scholarly registry or web archive footprint exists; warns reviewers of possible AI fabrication. |

---

## 3. Judge Test Cases

Open **[test-cases.html](https://seanriordanm-cmd.github.io/BlindSpot-Links/test-cases.html)** in Firefox with the extension loaded to click each broken `404` link directly and watch automatic rescue in action:

| # | Category | Broken Target (`HTTP 404`) | Expected Outcome |
| :-: | :--- | :--- | :--- |
| 1 | **Priority 1 (Live)** | `https://journals.plos.org/plosone/article/10.1371/journal.pone.0115253` | `VERIFIED_RECOVERED` → Live PLOS ONE OA PDF |
| 2 | **Priority 1 (Live)** | `https://doi.org/10.1038/s41586-020-2649-2.` | `VERIFIED_RECOVERED` → Live Nature OA PDF |
| 3 | **Priority 1 (Live)** | `https://arxiv.org/abs/1706.03762.html` | `VERIFIED_RECOVERED` → Live NeurIPS / arXiv paper |
| 4 | **Priority 1 (Live)** | `https://pmc.ncbi.nlm.nih.gov/articles/PMC4277367/index.html` | `VERIFIED_RECOVERED` → Live PMC article / OA PDF |
| 5 | **Priority 1 (Live · Ext)** | `https://www.law.berkeley.edu/library/robbins/index.php` | `VERIFIED_RECOVERED` → Live Berkeley Law page (extension structural probe) |
| 6 | **Priority 2 (`archive.org`)** | `http://www.uh.edu/pride-stories/richard-haynes/index.php` *(GPTZero false positive)* | `VERIFIED_RECOVERED` → Wayback Machine (May 8, 2015) |
| 7 | **Priority 2 (`archive.org`)** | `https://www.law.berkeley.edu/library/robbins/CommonLawCivilLawTraditions.html` *(CiteKit flagged)* | `VERIFIED_RECOVERED` → Wayback Machine (Jan 5, 2019) |
| 8 | **Priority 2 (`archive.org`)** | `https://www.law.yale.edu/student-life/career-development/employment-data/class-2014-employment` | `VERIFIED_RECOVERED` → Wayback Machine (Jan 31, 2016) |
| 9 | **Priority 2 (`archive.org`)** | `https://report.ipcc.ch/ar6/wg2/IPCC_AR6_WGII_FullReport.pdf` | `VERIFIED_RECOVERED` → Wayback Machine (Aug 28, 2024) |
| 10 | **Control (Fake URL)** | `https://www.law.berkeley.edu/library/robbins/ComparativeJurisprudence2024.html` | `UNREGISTERED_FABRICATED` (Red warning) |
| 11 | **Control (Fake DOI)** | `10.1038/s41586-024-99999-x` | `UNREGISTERED_FABRICATED` (Red warning) |

### Sample APA Bibliography for Testing

Copy-paste these 4 citations into GPTZero, CiteKit, or other citation checkers to reproduce the false-positive link-rot blind spot:

1. University of Houston. (n.d.). *Alum Richard Haynes creates a legal legacy*. University of Houston Pride Stories. http://www.uh.edu/pride-stories/richard-haynes/index.php *(Real · Link Rot — 2015 archive)*
2. Robbins Collection, School of Law, University of California, Berkeley. (n.d.). *The common law and civil law traditions*. https://www.law.berkeley.edu/library/robbins/CommonLawCivilLawTraditions.html *(Real · Link Rot — 2019 archive)*
3. Robbins Collection, School of Law, University of California, Berkeley. (2024). *Comparative jurisprudence in modern statutory interpretation*. https://www.law.berkeley.edu/library/robbins/ComparativeJurisprudence2024.html *(Synthetic Control · Fabricated URL)*
4. Vance, E., & Thorne, M. (2024). Algorithmic jurisprudence and citation decay in digital archives. *Nature*, 628(8007), 412–419. https://doi.org/10.1038/s41586-024-99999-x *(Synthetic Control · Fabricated DOI)*

---

## 4. Installing the Firefox Extension

No build step or npm install is required.

1. Clone or download this repository:
   ```bash
   git clone https://github.com/seanriordanm-cmd/BlindSpot-Links.git
   ```
2. Open Mozilla Firefox and navigate to:
   ```text
   about:debugging#/runtime/this-firefox
   ```
3. Click **Load Temporary Add-on…**
4. Select the **`manifest.json`** file inside the cloned `BlindSpot-Links` folder.

### Using the Extension
- **Automatic Rescue & Redirect (Enabled by Default):** Navigate to any dead link returning `HTTP 404` / `410` (or a dead domain returning a DNS/connection error). BlindSpot-Links automatically resolves it via `resolver.js` and redirects your tab straight to the **Priority 1 live link** (if found) or **Priority 2 `archive.org` snapshot**. If no live or archived copy exists (`UNREGISTERED_FABRICATED`), it opens the local warning page (`index.html?url=...`) with an *"Open original URL"* bypass.
- **Settings Toggle:** Click the BlindSpot-Links toolbar icon to toggle automatic interception or switch between direct auto-redirect and dashboard-first inspection.
- **Right-Click Context Menu:** Right-click any hyperlink (or highlighted DOI/URL text) and select **"Verify / Rescue Citation Link with BlindSpot-Links"**.
- **Toolbar Button:** Click the BlindSpot-Links icon in the Firefox toolbar to check any URL or DOI manually.

---

## 5. Deploying the Static Web App on GitHub Pages

1. Go to **Repository Settings → Pages** on GitHub.
2. Under **Build and deployment**, choose **Deploy from a branch**, select **`main`** and folder **`/ (root)`**, and click **Save**.
3. The live static verifier will be served at:
   `https://seanriordanm-cmd.github.io/BlindSpot-Links/`

---

## 6. AI-Assistance Disclosure

In accordance with Blind Spot Hackathon transparency rules:
- AI coding assistance (Google Antigravity / LLM tools) was used to draft the project specification, implement the JavaScript/HTML/CSS codebase (`resolver.js`, `background.js`, `manifest.json`, `index.html`, `app.js`, `styles.css`), generate icon assets, and write documentation.
- All empirical false-positive test cases (GPTZero Hallucination Detector and CiteKit Link Checker) and live API resolution outputs against Crossref, OpenAlex, and the Internet Archive Wayback Machine were independently verified.
- **BlindSpot-Links itself uses zero AI/LLM inference at runtime**—all citation classification and recovery decisions are 100% deterministic API and HTTP checks.
