# Phase-Wise Implementation Plan: Weekly Pulse Agent

This document provides a detailed, phase-by-phase breakdown of how the **Weekly Pulse Agent** will be built. Each phase is designed to be independently testable and deliverable. The phases are sequential—each builds on the outputs of the previous one.

> [!NOTE]
> This plan describes **what we are doing and why** at each stage. Refer to [eval.md](file:///c:/Users/Abhishek%20kapoor/Pulse%20review/docs/eval.md) for the testing and exit criteria for each phase, and [architecture.md](file:///c:/Users/Abhishek%20kapoor/Pulse%20review/docs/architecture.md) for the technical architecture.

---

## Phase 1: Data Ingestion, Normalization & PII Sanitization

### Objective
Build a robust data pipeline that can accept raw review exports from the Apple App Store and Google Play Store, normalize them into a single consistent schema, strip any personally identifiable information, and produce a clean dataset ready for AI analysis.

### Why This Phase Comes First
Everything downstream—the LLM analysis, the report generation, the publishing—depends on having clean, structured, privacy-safe review data. If the ingestion layer is unreliable, every subsequent phase inherits that unreliability. This is the foundation.

### What We Are Doing

#### 1.1 Understanding the Raw Data Formats
Before writing any parsing logic, we need to inventory the actual data formats we will encounter:

*   **Apple App Store Reviews:** Apple provides review data through public RSS feeds in JSON/XML format. Each entry typically includes the review title, body text, star rating (1–5), author name, updated date, and app version. The feed URL follows a predictable pattern based on the app's store ID and country code. We will document the exact feed URL structure, the JSON path to each field, and any known limitations (e.g., RSS feeds may only return the most recent ~500 reviews per country).

*   **Google Play Store Reviews:** Google Play Console allows developers to export reviews as CSV files. Each row includes the review text, star rating, reviewer language, device model, app version, date, and a reply field. We will also explore the publicly available review data accessible without authenticated console access—specifically the data available through third-party aggregation services or public-facing APIs that comply with Google's Terms of Service.

*   We will **document the exact field mapping** from each platform's native schema to our internal normalized format. This mapping table will be the single source of truth for all parsing decisions.

#### 1.2 Building Platform-Specific Parsers
We will create a dedicated parser for each platform:

*   **App Store Parser:** Reads the JSON/XML RSS feed response, extracts review entries, and maps each entry to the internal schema. Handles pagination if the feed supports it. Handles edge cases such as reviews with no title (common on App Store), reviews in non-English languages (we preserve them as-is but tag the language), and reviews with Unicode characters or emoji in the body.

*   **Play Store Parser:** Reads CSV exports (or equivalent JSON dumps), maps columns to the internal schema. Handles encoding issues (UTF-8 BOM markers in CSVs), missing columns, and rows with empty review body text. Reviews with only a star rating and no text are included in the dataset (they contribute to theme frequency counts) but flagged as "rating-only."

#### 1.3 Schema Normalization
Both parsers output data in a single unified format. The normalization process:

*   Converts all dates to ISO 8601 format in UTC, regardless of the source timezone.
*   Normalizes star ratings to a consistent 1–5 integer scale (both stores already use this, but we validate and clamp).
*   Generates a deterministic internal ID for each review (hash of platform + original review ID) to enable deduplication.
*   Tags each review with its source platform for downstream analysis (e.g., "are Play Store users more negative about payments than App Store users?").

#### 1.4 Date Filtering & Lookback Window
The system applies a configurable lookback window (default: 8–12 weeks from the current date). Reviews outside this window are discarded before any downstream processing. The window is defined as a configuration parameter so it can be adjusted without changing application logic (e.g., for a quarterly deep-dive, the window could be expanded to 26 weeks).

#### 1.5 PII Detection & Sanitization
This is a critical step that runs on every review before it leaves the ingestion boundary:

*   **Email detection:** Regex-based scanning for email address patterns (e.g., `user@domain.com`). Matches are replaced with `[EMAIL REDACTED]`.
*   **Phone number detection:** Pattern matching for international phone formats (with and without country codes, dashes, spaces, parentheses). Matches are replaced with `[PHONE REDACTED]`.
*   **Social media handles:** Detection of `@username` patterns that appear to reference social accounts. Replaced with `[HANDLE REDACTED]`.
*   **URLs with user identifiers:** Detection of URLs containing `/user/`, `/profile/`, or query parameters like `?uid=`. The entire URL is replaced with `[URL REDACTED]`.
*   **Reviewer identity stripping:** The reviewer's display name and user ID (if present in the export) are completely removed from the normalized output. They are never stored, logged, or passed downstream.
*   **Redaction audit log:** The sanitizer keeps a count of how many redactions were applied per category per batch (e.g., "Batch 2026-W23: 3 emails, 1 phone number, 0 handles redacted"). This count is logged for audit purposes but the redacted content itself is never logged.

#### 1.6 Output: Clean Review Dataset
The final output of Phase 1 is a JSON array of normalized, PII-stripped review objects. This dataset is the input for Phase 2. It can also be persisted locally as a snapshot for debugging, replay testing, or historical comparison.

### Dependencies
*   Access to App Store RSS feed URLs for the target product.
*   Access to Play Store review CSV exports (or equivalent public data source).
*   Node.js runtime environment.

### Risks & Mitigations
| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| RSS feed rate-limiting by Apple | Cannot fetch reviews | Implement caching; fetch once per run, not per request. Store last fetch timestamp. |
| CSV export format changes by Google | Parser breaks silently | Add schema validation; fail loudly if expected columns are missing. |
| PII patterns we haven't anticipated | Privacy violation | Defense in depth: the LLM prompt also instructs the model to avoid reproducing PII. Post-processing check on final output. |
| Non-English reviews | Wasted LLM tokens or misclassification | Applied at ingestion: English-only filter (< 6 words, emoji, and non-ASCII detection all discard noise before LLM sees data). |

---

## Phase 2: LLM Integration — Theme Clustering, Quote Extraction & Report Generation

### Objective
Connect the system to **Groq** (`llama-3.3-70b-versatile`) and implement the intelligence layer that transforms raw review data into structured insights: themed clusters, verbatim user quotes, and actionable recommendations — using a 2-step prompt architecture informed by pre-LLM data analysis.

### Why This Phase Comes Second
We now have clean, normalized, PII-safe data from Phase 1. This phase applies the core AI logic to that data. We need the ingestion pipeline working and producing real output before we can design and test effective prompts—prompt engineering requires iterating against actual data, not hypothetical inputs.

### What We Are Doing

#### 2.1 Setting Up the Groq Client
We will integrate the **Groq SDK** (`groq-sdk` npm package) as the LLM backend:

*   **Model:** `llama-3.3-70b-versatile` — 128k context window, strong structured-output capability, sub-second generation on Groq's LPU hardware.
*   **API key management:** `GROQ_API_KEY` stored as an environment variable in `.env` (never in source code).
*   **Response format:** We will use `response_format: { type: 'json_object' }` in all calls to guarantee JSON output and eliminate markdown wrapping.
*   **Timeout:** 60 seconds per Groq API call.

#### 2.2 Rate Limit Constraints

The free tier of `llama-3.3-70b-versatile` has strict constraints that drive the entire batch design:

| Constraint | Limit | Impact on Design |
|---|---|---|
| **Tokens/min (TPM)** | 12,000 | **Hardest constraint.** Full corpus (~19K tokens) exceeds this → must batch. |
| **Requests/min (RPM)** | 30 | Easy to stay under — we space calls 60s apart. |
| **Requests/day (RPD)** | 1,000 | Negligible — we make 4–5 calls per weekly run. |
| **Tokens/day (TPD)** | 100,000 | ~45K per run = well under limit. |

**Per-review token cost:** ~31 tokens (avg 21 words × 1.3 tokens/word + index/rating prefix)

**Per-call token budget:**
| Component | Tokens |
|-----------|--------|
| Hard limit | 12,000 TPM |
| Safe target per call | **10,000** (2K safety margin) |
| System prompt | ~800 |
| Output buffer | ~1,000 |
| **Available for review data** | **~8,200 → 250 reviews per batch** |

**Review cap:** The pipeline accepts a maximum of **1,000 reviews** per run. If Phase 1 fetches more, only the 1,000 most recent (by date) are passed to Phase 2. This cap ensures worst-case LLM usage is predictable and within daily limits.

#### 2.3 Pre-LLM Data Analysis (Already Done)
Before designing any prompt, we analyzed the 635 clean Groww reviews to understand the corpus:

| Metric | Value |
|--------|-------|
| Total clean reviews | 635 |
| Negative (1-2★) | 267 (42%) |
| Positive (4-5★) | 335 (53%) |
| Avg word count | 21.2 words |
| Token estimate (full corpus) | **~19,400 tokens** (exceeds 12K TPM) |

**Observed theme signals (keyword frequency):**
| Theme | Coverage | Avg Rating |
|-------|----------|------------|
| Portfolio & Returns | 27.9% | ~3.5 |
| UI & Experience | 27.1% | ~3.2 |
| Trading & Orders | 23.5% | 2.71 |
| Technical Issues | 20.2% | **1.85** |
| Customer Support | 14.6% | 2.35 |
| Brokerage & Charges | 14.6% | 2.22 |
| Fund Transfer | 13.5% | 2.97 |

> The analysis confirmed that **Technical Issues has the lowest avg rating (1.85)** despite not being the most frequent theme. This validates our urgency-score approach over a pure frequency sort.

#### 2.4 Review Formatting for Prompt
Each review is serialized into a compact, numbered format before being injected into the prompt:

```
[1] (1★) From past few days unable to add fund, whenever try it comes verifying your device
[2] (2★) Customer Support is pathetic. Experiencing technical glitches but no reliable support.
[3] (5★) Good Discount Broker. Easy to find relevant details and take an informed decision.
...
[250] (4★) Very easy to use apart from some technical issues.
```

This format:
- Is compact (minimal token overhead — ~5 tokens for the `[N] (R★) ` prefix)
- Provides the rating signal inline so the LLM can reason about severity
- Provides an index number so the LLM can reference specific reviews in its output

#### 2.5 Prompt Architecture — Batched Multi-Step Analysis

Since the full corpus exceeds the 12K TPM limit, we split processing into **batches of 250 reviews** with mandatory **60-second spacing** between API calls:

**Step 1 (batched) — Theme Discovery per Batch:**
Each batch of 250 reviews is sent independently with a system prompt instructing the LLM to identify up to 5 themes. Each call returns:

```json
{
  "themes": [
    {
      "label": "Technical Glitches During Transactions",
      "description": "Users report app errors causing failed fund transfers and missed trades",
      "review_count": 42,
      "avg_rating": 1.85,
      "review_indices": [5, 14, 22]
    }
  ]
}
```

**Call schedule for 635 reviews (current Groww data):**

| Call # | Step | Reviews | Est. Tokens | Wait After |
|--------|------|---------|-------------|------------|
| 1 | Step 1a | 1–250 | ~9,600 | 60s |
| 2 | Step 1b | 251–500 | ~9,600 | 60s |
| 3 | Step 1c | 501–635 | ~5,900 | 60s |
| 4 | Step 2 | 50 samples | ~3,700 | — |
| **Total** | | | **~28,800** | **~3 min** |

**Call schedule for 1,000 reviews (max cap):**

| Call # | Step | Reviews | Est. Tokens | Wait After |
|--------|------|---------|-------------|------------|
| 1 | Step 1a | 1–250 | ~9,600 | 60s |
| 2 | Step 1b | 251–500 | ~9,600 | 60s |
| 3 | Step 1c | 501–750 | ~9,600 | 60s |
| 4 | Step 1d | 751–1000 | ~9,600 | 60s |
| 5 | Step 2 | 50 samples | ~3,700 | — |
| **Total** | | | **~42,100** | **~4 min** |

**Local Theme Merge (no API call — runs between Step 1 and Step 2):**
After all Step 1 batches complete, themes from each batch are merged programmatically:

1. **Deduplicate:** Themes with similar labels across batches are grouped. We use a keyword overlap heuristic (e.g., "Technical Glitches" from batch 1 and "App Glitches & Errors" from batch 2 share ≥50% keywords → merge).
2. **Recompute counts:** Sum `review_count` across merged batches.
3. **Recompute avg rating:** Weighted average: `(batch1_avg × batch1_count + batch2_avg × batch2_count) / total_count`.
4. **Calculate urgency:** `urgency_score = review_count × (6 − avg_rating)`.
5. **Rank & select:** Sort by urgency score descending. Pick top 3 themes.
6. **Collect sample reviews:** From each top theme's `review_indices`, pick up to ~17 reviews per theme (50 total across 3 themes) — these are the reviews sent to Step 2 for quote selection.

**Step 2 (single call) — Quote Selection & Action Generation:**
- Input: Top 3 merged themes + only **50 sample reviews** (the most relevant reviews from each theme's `review_indices`).
- This keeps the call at **~3,700 tokens** — well within 12K TPM.
- For each theme: selects one verbatim quote and generates one specific action item.
- Critical constraint: `"The quote MUST be copied character-for-character from the reviews below. Do NOT paraphrase."`

```json
{
  "top_themes": [
    {
      "label": "Technical Glitches During Transactions",
      "verbatim_quote": "due to glitch I lost 1000",
      "quote_review_index": 14,
      "action_item": "Audit the fund addition and order execution flow for device verification timeout errors; prioritize a hotfix given direct user financial loss reported."
    }
  ]
}
```

#### 2.6 Rate Limit Enforcement in Code

The pipeline includes a **RateLimiter** utility that:
- Tracks the timestamp of the last API call.
- Before each call, computes `elapsed = now - lastCallTime`. If `elapsed < 60,000ms`, sleeps for the remainder.
- Logs each call with its token count and timestamp for debugging.
- If a 429 (Rate Limit) response is received despite the 60s spacing, applies exponential backoff: 120s → 240s → abort.

```
[Groq] Call 1/4 — Step 1a — 250 reviews — ~9,600 tokens
[Groq] Waiting 60s for TPM reset...
[Groq] Call 2/4 — Step 1b — 250 reviews — ~9,600 tokens
[Groq] Waiting 60s for TPM reset...
...
[Groq] Call 4/4 — Step 2 — 50 reviews — ~3,700 tokens
[Groq] All calls complete. Total: ~28,800 tokens in 3m 12s.
```

#### 2.7 Output Validation & Guardrails
Every Groq response goes through a validation layer before being accepted:

| Check | How |
|-------|-----|
| Exactly 3 themes in output | Assert `top_themes.length === 3`; retry if not |
| Verbatim quote integrity | `sourceReviews.some(r => r.content.includes(quote))` — exact substring check |
| Word count ≤ 250 | Count programmatically across all theme descriptions + actions |
| PII post-check | Run Phase 1 PII regex over entire JSON output string |
| Retry budget | Max 2 retries per validation failure; each retry respects 60s spacing |

Retry behaviour:
- **Quote failure:** Retry Step 2 only (lightweight call). Add note: `"Quote [X] was not found verbatim. Retry with a different quote from review indices: [N, N, N...]"`
- **Structure failure:** Retry with explicit schema reminder.
- **Word count failure:** Retry with `"Condense all descriptions and action items. Target under 250 words total."`
- **Rate limit hit (429):** Exponential backoff: 120s → 240s → abort with logged error.

#### 2.8 Prompt Template Management
Prompts are stored as separate `.txt` template files (not hardcoded in application logic) so they can be version-controlled and iterated independently:

*   `src/phase2/prompts/step1_theme_discovery.txt` — System instruction + user message template for each batch
*   `src/phase2/prompts/step2_quote_action.txt` — System instruction + user message template for Step 2

Each template uses `{{REVIEWS}}`, `{{BATCH_INDEX}}`, `{{TOTAL_BATCHES}}`, and `{{TOP_THEMES}}` as placeholders filled at runtime.

#### 2.9 Report Content Compilation
Once all LLM outputs are validated, the Report Compiler assembles the final document structure:

*   **Header:** "Weekly Pulse — [Product Name] — Week [N], [Year]"
*   **Summary line:** "[X] reviews analyzed | [date range] | avg rating: [R]★ | [X]% negative"
*   **Section 1 — Top Themes:** Each of the 3 themes with label, description, review count, avg rating, and urgency score.
*   **Section 2 — User Voices:** 3 verbatim quotes, each tagged with platform, star rating, and theme label.
*   **Section 3 — Recommended Actions:** Numbered list of 3 action items, each linked to its theme.
*   **Footer:** Generation timestamp and data source attribution.

### Dependencies
*   `groq-sdk` npm package.
*   `GROQ_API_KEY` environment variable.
*   Clean review dataset from Phase 1 (`data/reviews_clean.json`), capped at 1,000 reviews.
*   Prompt templates (created during this phase in `src/phase2/prompts/`).

### Risks & Mitigations
| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| LLM fabricates quotes | Erodes trust in the entire system | Programmatic `String.includes()` verification after every Step 2 call. |
| LLM produces fewer than 3 themes | Non-compliant report | Structured JSON output + retry with explicit count constraint. |
| Groq rate limits hit (12K TPM) | Pipeline stalls | 60s spacing between calls; exponential backoff on 429; worst-case 4 min total. |
| Theme labels differ across batches | Merge fails to combine related themes | Keyword overlap heuristic + Levenshtein distance fallback during merge. |
| Prompt injection via review content | LLM misbehaves | Reviews are passed as data context in user turn, not as system instructions. System prompt is hardened. |
| Urgency score ranks low-volume theme too high | Misleading prioritization | Cap review_count minimum at 10 before urgency calculation; manual review during testing. |


---

## Phase 3: MCP Client Setup, Server Configuration & Google Cloud Preparation

### Objective
Establish the MCP client infrastructure, configure and test connectivity to the Google Drive and Gmail MCP servers, set up the Google Cloud project with the required OAuth credentials, and verify that the agent can successfully call MCP tools to interact with Google Workspace.

### Why This Phase Comes Third
We now have a working ingestion pipeline (Phase 1) and a working LLM analysis engine (Phase 2) that produces validated, formatted report content. Before we can publish that content to Google Docs and Gmail, we need the MCP communication layer to be fully operational. This phase is pure infrastructure—no business logic changes.

### What We Are Doing

#### 3.1 Google Cloud Project Setup
Before any MCP server can authenticate with Google APIs, a Google Cloud project must be properly configured:

*   **Create a Google Cloud Project:** Register a new project (or use an existing one) in the Google Cloud Console. This project will host the OAuth 2.0 credentials that the MCP servers use.
*   **Enable Required APIs:** Turn on the following APIs in the project:
    *   Google Drive API (for creating and writing Google Docs).
    *   Gmail API (for creating draft emails).
*   **Configure OAuth Consent Screen:**
    *   Set the app name (e.g., "Weekly Pulse Agent").
    *   Set the app type to "Internal" (if using a Google Workspace domain) or "External" (for personal accounts, which requires adding test users).
    *   Define the required scopes:
        *   `https://www.googleapis.com/auth/drive.file` — Allows the app to create and manage files it has created. Does NOT grant access to the user's entire Drive.
        *   `https://www.googleapis.com/auth/gmail.compose` — Allows the app to create drafts and send emails. Does NOT grant read access to the user's inbox.
    *   Add the developer's Google account as a test user (required for "External" apps in testing mode).
*   **Generate OAuth 2.0 Client Credentials:**
    *   Create an OAuth 2.0 Client ID of type "Desktop Application."
    *   Download the credentials JSON file (commonly named `client_secret_XXXX.json` or `gcp-oauth.keys.json`).
    *   Store this file in a secure location **outside the project repository** and add its path to `.gitignore`.

#### 3.2 MCP Server Installation & Local Configuration
Install the two MCP server packages and verify they can start:

*   **Google Drive MCP Server (`@modelcontextprotocol/server-gdrive`):**
    *   Verify the package installs and runs via `npx -y @modelcontextprotocol/server-gdrive`.
    *   Configure the server to use the OAuth credentials from step 3.1.
    *   Run the initial OAuth consent flow: the server will open a browser window for the user to authorize access. After consent, the server stores the refresh token locally.
    *   Verify that subsequent runs use the stored token without re-prompting for consent.

*   **Gmail MCP Server (`@modelcontextprotocol/server-gmail`):**
    *   Same installation and configuration process as the GDrive server.
    *   Verify OAuth consent and token persistence.
    *   Confirm that the server can connect to the Gmail API with the `gmail.compose` scope.

#### 3.3 MCP Client SDK Integration
Integrate the MCP client SDK (`@modelcontextprotocol/sdk`) into the agent's codebase:

*   **Transport Setup:** Configure the client to communicate with MCP servers over stdio. This means the client spawns the server as a child process and communicates via the child's stdin/stdout streams.
*   **Connection Manager:** Build a connection manager that:
    *   Spawns MCP server subprocesses with the correct command and environment variables.
    *   Performs the initialization handshake (sends `initialize`, receives capabilities, sends `initialized` notification).
    *   Caches the server's tool list after calling `tools/list`.
    *   Provides a clean `callTool(serverName, toolName, arguments)` interface for the rest of the application.
    *   Handles graceful shutdown: sends close signal, waits for the process to exit, cleans up streams.

#### 3.4 Tool Discovery & Capability Verification
After connecting to each server, the client must verify that the expected tools are available:

*   **GDrive Server — Required Tools:**
    *   `create_file` — Must accept at minimum: file name and MIME type. Returns file ID.
    *   `write_file` — Must accept at minimum: file ID and content string.
    *   `read_file` — Must accept at minimum: file ID. Returns file content.
*   **Gmail Server — Required Tools:**
    *   `create_draft` — Must accept at minimum: recipient email, subject, and body text. Returns draft ID.

If any required tool is missing from the server's `tools/list` response, the system logs a clear error message indicating which tool is missing from which server, and aborts. This prevents silent failures during the publishing phase.

#### 3.5 Connectivity Smoke Tests
Run a series of lightweight integration tests to confirm end-to-end MCP connectivity:

*   **GDrive Smoke Test:** Create a test Google Doc with a known title (e.g., "MCP Connectivity Test — [timestamp]"), write a small content string to it, read it back, and verify the content matches. Then optionally delete or move the test file.
*   **Gmail Smoke Test:** Create a draft email to the developer's own address with a test subject line. Verify the draft appears in the Gmail drafts folder. Delete the test draft.
*   These smoke tests confirm that: (a) OAuth tokens are valid, (b) the MCP servers are correctly translating tool calls to API requests, and (c) the client's JSON-RPC framing is correct.

#### 3.6 Configuration File Structure
Create a configuration file that the agent reads at startup to know how to spawn and connect to MCP servers:

*   Server name (logical identifier used internally).
*   Spawn command (e.g., `npx -y @modelcontextprotocol/server-gdrive`).
*   Environment variables to pass to the subprocess (e.g., path to OAuth credentials file).
*   Required tools (list of tool names the client expects the server to expose).

### Dependencies
*   Google Cloud account with billing enabled (or free tier).
*   The developer's Google account (personal or workspace) for OAuth consent.
*   Node.js and npm installed on the development machine.
*   `@modelcontextprotocol/sdk`, `@modelcontextprotocol/server-gdrive`, `@modelcontextprotocol/server-gmail` npm packages.

### Risks & Mitigations
| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| OAuth tokens expire during long pipeline runs | Tool calls fail mid-pipeline | MCP servers handle token refresh internally. If refresh fails, client receives an error and retries after a short delay. |
| MCP server npm package has breaking changes | Server won't start or tools change | Pin package versions in configuration. Test against specific versions before upgrading. |
| User has not authorized the required scopes | Tool calls are rejected by Google API | Pre-flight check: call a simple read-only operation at startup to validate token scopes. If scopes are insufficient, prompt the user to re-authorize. |
| Firewall or proxy blocks Google API traffic | MCP servers can't reach Google | Document network requirements; provide troubleshooting guide for corporate proxy setups. |

---

## Phase 4: End-to-End Pipeline Integration, Publishing & Notification

### Objective
Connect all previously built components into a single, automated pipeline that runs from raw review ingestion through AI analysis to published Google Doc and Gmail draft notification—all triggered by a single command.

### Why This Phase Comes Last
Every prerequisite is now in place: we can ingest and clean reviews (Phase 1), generate AI-powered insights (Phase 2), and communicate with Google Workspace via MCP (Phase 3). This phase is about wiring them together, handling cross-component state, and ensuring the entire system works as a cohesive unit.

### What We Are Doing

#### 4.1 Pipeline Orchestrator Design
Build a central orchestrator that manages the execution sequence and passes data between stages:

*   **Step 1 — Initialize MCP Connections:** Spawn both MCP server subprocesses (GDrive and Gmail), complete the initialization handshakes, and verify tool availability. If either server fails to initialize, abort the entire pipeline immediately.
*   **Step 2 — Ingest & Sanitize Reviews:** Run the ingestion engine against the configured data sources. Apply PII sanitization. If zero reviews are ingested (all too old, or all files empty), abort with a clear "nothing to report" message.
*   **Step 3 — Run LLM Analysis:** Pass the sanitized reviews to the LLM engine. Perform all validation checks (quote integrity, word count, structure). If validation fails after retries, abort.
*   **Step 4 — Compile Report:** Format the validated LLM output into the document template, including metadata (date, week number, review count).
*   **Step 5 — Publish to Google Docs:** Use the GDrive MCP server to create a new Google Doc and write the compiled report into it. Capture the document ID and shareable URL from the server response.
*   **Step 6 — Create Gmail Draft:** Use the Gmail MCP server to create a draft email. The email body includes:
    *   A brief summary of the top 3 themes.
    *   A clickable link to the Google Doc.
    *   The report date range and review count for context.
    *   The recipient is the configured team email or the user's own address.
*   **Step 7 — Cleanup & Logging:** Shut down MCP server subprocesses. Log the pipeline result: success/failure, document URL, draft ID, duration, and any warnings.

#### 4.2 Cross-Component State Management
Several pieces of state need to flow between pipeline stages:

*   **Review count and date range** (from ingestion) → needed by the report compiler for the summary statistics and by the email body for context.
*   **Google Doc ID and URL** (from the GDrive publish step) → needed by the Gmail draft step to include the document link.
*   **Validated report content** (from the LLM engine) → needed by both the report compiler and the email body formatter.

The orchestrator maintains a simple pipeline context object that accumulates these values as each stage completes. Each stage reads from and writes to this shared context.

#### 4.3 Google Docs Publishing Details
The publishing process follows a two-step MCP tool call sequence:

1.  **Create the document:** Call `create_file` on the GDrive MCP server with:
    *   `name`: "Weekly Pulse — [Product Name] — Week [N], [Year]"
    *   `mimeType`: "application/vnd.google-apps.document"
    *   The server creates an empty Google Doc and returns its file ID and web URL.

2.  **Write the report content:** Call `write_file` on the GDrive MCP server with:
    *   `fileId`: The ID returned from step 1.
    *   `content`: The compiled report text (markdown or plain text, depending on what the server accepts).
    *   The server writes the content into the document body.

If the user prefers to update an existing document each week (rather than creating a new one), the orchestrator can be configured to search for an existing doc by name pattern first (using `search_files`), and only create a new one if none is found.

#### 4.4 Gmail Draft Creation Details
The notification draft follows a single MCP tool call:

*   Call `create_draft` on the Gmail MCP server with:
    *   `to`: The configured recipient email address (team alias or self).
    *   `subject`: "📊 Weekly Pulse — [Product Name] — Week [N]"
    *   `body`: A formatted email body containing:
        *   Opening line: "Here's this week's pulse based on [X] reviews from [date range]."
        *   The top 3 theme headlines (one-liner each).
        *   A prominent link to the full Google Doc: "📄 Read the full report: [Google Doc URL]"
        *   Closing line: "This pulse was generated automatically by the Weekly Pulse Agent."
*   The draft is intentionally **not sent automatically.** It is created as a draft so the user can review, edit, and send it manually. This prevents accidental distribution of a report that might need tweaking.

#### 4.5 Single-Command Execution
The entire pipeline is triggered by a single terminal command (e.g., `npm run pulse` or `node src/index.js`). The command:

*   Reads configuration (data source paths, MCP server settings, recipient email, product name).
*   Runs the full pipeline sequentially.
*   Outputs a summary to the console: success/failure, document URL, draft status.
*   Returns a non-zero exit code on failure (for CI/CD integration if desired).

#### 4.6 Idempotency & Duplicate Prevention
To avoid accidentally creating multiple documents or drafts for the same week:

*   Before creating a new Google Doc, the orchestrator searches for an existing doc with the same week-number title pattern. If found, it can either update the existing doc or skip creation (configurable behavior).
*   Before creating a new Gmail draft, the orchestrator can optionally check for existing drafts with the same subject line pattern. If a draft already exists, it skips creation and logs a "draft already exists" message.

#### 4.7 Logging & Observability
The pipeline produces a structured log for each run:

*   **Timestamp** of pipeline start and end.
*   **Stage-by-stage status:** PASS / FAIL / SKIPPED for each stage.
*   **Review statistics:** Total ingested, total after date filtering, total after PII stripping.
*   **LLM metrics:** Number of retries, final validation result.
*   **MCP interactions:** Tool calls made, response times, any errors.
*   **Output references:** Google Doc URL, Gmail draft ID.
*   **Duration:** Total pipeline runtime.

This log is written to both the console and a local log file for post-mortem analysis.

### Dependencies
*   All outputs from Phases 1, 2, and 3 (working ingestion, LLM engine, and MCP connectivity).
*   Configured recipient email address.
*   Product name for report titles.

### Risks & Mitigations
| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| MCP server crashes mid-pipeline after doc is created but before email is drafted | Orphaned document with no notification | Orchestrator logs the doc URL on creation; user can manually share it. Retry logic for the Gmail step. |
| Google Doc content formatting looks wrong | Report is unreadable | Test with sample reports during Phase 3 smoke tests. Iterate on content format. |
| Email draft recipient is misconfigured | Draft goes to wrong address or fails | Validate email format at pipeline start. Use self-address as fallback. |
| Pipeline takes too long for weekly automation | Delays weekly delivery | Optimize by batching LLM calls, caching review fetches, and setting timeouts per stage. |
