# Architectural & Business Decisions Log

This document records every significant technical and business decision made during the planning and implementation of the Weekly Pulse Agent. Each entry follows a structured ADR (Architecture Decision Record) format: the context that led to the decision, the alternatives we considered, the decision we made, and the full rationale behind it.

> [!NOTE]
> Decisions are numbered sequentially. Once a decision is **Approved**, it should only be changed through a new decision that explicitly supersedes it.

---

## [AD-001] Integration Strategy: MCP Servers vs. Direct Google API Client Libraries

### Status
**Approved** — 2026-06-04

### Context
The Weekly Pulse Agent needs to interact with two Google Workspace services:
1. **Google Drive / Docs** — to create a new Google Doc each week and write the pulse report into it.
2. **Gmail** — to create a draft email containing or linking to the pulse report.

The traditional approach for this is to install official Google API client libraries (e.g., `@googleapis/drive`, `@googleapis/gmail` for Node.js), register an OAuth 2.0 application in Google Cloud, implement the full authorization code flow (including consent screen, redirect URI handling, token storage, and silent refresh), and then write HTTP request logic against each Google REST API endpoint.

### Alternatives Considered

| Alternative | Description | Pros | Cons |
| :--- | :--- | :--- | :--- |
| **A. Direct Google API Client Libraries** | Install `@googleapis/drive` and `@googleapis/gmail`. Write OAuth flow, token management, and REST calls in the application. | Full control over every API parameter; no dependency on third-party MCP servers; well-documented by Google. | Significant boilerplate code (hundreds of lines for OAuth alone); credentials stored in or near the application; every Google API version change requires app code updates; duplicates functionality that MCP servers already provide. |
| **B. MCP Servers (Selected)** | Use pre-built MCP servers (`@modelcontextprotocol/server-gdrive`, `@modelcontextprotocol/server-gmail`) that expose Google Workspace operations as standardized MCP tools callable via JSON-RPC over stdio. | Zero auth code in the application; credential isolation (tokens managed by server process); clean tool-calling interface; aligns with MCP-first design philosophy of the course; easy to swap or upgrade servers without changing app logic. | Dependency on third-party MCP server packages; potentially limited tool coverage (not every Google API endpoint is exposed); debugging issues requires understanding MCP protocol layer. |
| **C. Google's Official Remote MCP Servers** | Use Google-managed, cloud-hosted MCP endpoints instead of local server packages. | Zero local server management; enterprise-grade reliability; managed by Google. | Requires Google Cloud billing; may have latency overhead; less transparent about what happens between tool call and API execution; availability varies by region. |
| **D. Third-party Automation (Zapier, Make.com)** | Use a workflow automation platform to handle the Google Workspace interactions via webhooks. | No coding for Google integration; visual workflow builder. | External dependency on a paid SaaS; latency; less control over formatting; doesn't align with MCP learning objectives. |

### Decision
**Option B — Local MCP Servers.** Use `@modelcontextprotocol/server-gdrive` and `@modelcontextprotocol/server-gmail` as subprocess-based MCP servers. The application communicates with them via stdio JSON-RPC.

### Rationale
1. **Security boundary:** The single strongest argument. By using MCP servers, the core application code never touches OAuth tokens, client secrets, or Google API credentials. If the application code is ever leaked, compromised, or audited, there are zero credentials to expose. The credentials live in the MCP server's runtime context and in a local config file outside the repository.

2. **Reduced code surface:** Implementing OAuth 2.0 for Google APIs from scratch requires handling the initial authorization redirect, storing tokens, implementing silent refresh with exponential backoff, and managing token revocation. This is easily 200–400 lines of code that is tangential to our actual goal (review analysis). MCP servers handle all of this internally.

3. **Standardized interface:** The MCP tool-calling interface (`callTool(name, arguments) → result`) is the same regardless of which Google service we're talking to. This means the orchestrator doesn't need service-specific client code—it just calls tools. If we need to add Google Sheets support later, we add another MCP server and call its tools through the same interface.

4. **Alignment with project requirements:** The problem statement explicitly mandates MCP-first integration. Using direct API clients would violate this requirement.

### Consequences
*   We depend on the `@modelcontextprotocol/server-gdrive` and `@modelcontextprotocol/server-gmail` npm packages. If these packages are abandoned or have bugs, we need to fork or replace them.
*   We have less fine-grained control over API parameters compared to direct REST calls. If we need a very specific API feature not exposed as an MCP tool, we would need to extend the server or contribute upstream.
*   Developers need to understand the MCP protocol (initialization handshake, tool calls, JSON-RPC framing) in addition to the Google API concepts.

---

## [AD-002] MCP Transport Protocol: Stdio vs. SSE (Server-Sent Events)

### Status
**Approved** — 2026-06-04

### Context
The Model Context Protocol specification supports two transport mechanisms:
1. **Stdio (Standard I/O):** The MCP client spawns the server as a child process and communicates via the process's stdin (client → server) and stdout (server → client).
2. **SSE (Server-Sent Events):** The MCP server runs as an HTTP server (typically on localhost). The client sends requests via HTTP POST and receives streaming responses via an SSE endpoint.

Both transports carry the same JSON-RPC 2.0 messages—the choice is about how those messages are physically transported between client and server.

### Alternatives Considered

| Alternative | Description | Pros | Cons |
| :--- | :--- | :--- | :--- |
| **A. Stdio (Selected)** | Server runs as a subprocess; communication via stdin/stdout pipes. | Zero network overhead; server lifecycle is tied to client (auto-cleanup); no port conflicts; no network exposure; simpler to set up. | Cannot share a single server process across multiple clients; process management (spawn, monitor, kill) adds some complexity. |
| **B. SSE over HTTP** | Server runs as a persistent HTTP service on a local port. | Server can be shared across multiple clients; familiar HTTP debugging tools (curl, Postman); server can run independently of the client. | Requires finding and managing a free port; potential port conflicts; HTTP server adds attack surface (even on localhost); server must be started/stopped separately; more complex configuration. |

### Decision
**Option A — Stdio transport.** MCP servers will be spawned as child processes by the agent controller and communicate exclusively via stdin/stdout streams.

### Rationale
1. **Lifecycle coupling:** For our use case, each pipeline run is a discrete, short-lived operation (typically under 60 seconds). We want the MCP servers to start when the pipeline starts and stop when it ends. Stdio naturally provides this—when the parent process exits, child processes receive a termination signal. With SSE, we'd need separate start/stop management.

2. **Zero network surface:** Stdio communication happens entirely within the OS's process management layer. There is no TCP port opened, no HTTP endpoint listening, no possibility of another process on the machine connecting to our MCP server. This eliminates an entire category of security concerns.

3. **No port conflict risk:** In development environments, ports like 3000, 8080, etc. are frequently occupied by other tools. Stdio sidesteps this entirely.

4. **Simplicity:** The stdio transport requires only spawning a process and reading/writing streams—a primitive that every programming language supports natively. SSE requires an HTTP client library, connection management, and potentially CORS handling.

### Consequences
*   Each pipeline run spawns fresh MCP server processes. There is a small startup overhead (typically 1–3 seconds per server) as the Node.js runtime initializes. This is acceptable for our weekly batch use case but would be a concern for high-frequency, real-time use cases.
*   We cannot share a running MCP server across multiple parallel pipeline invocations. If we ever need concurrent pipeline runs, each would spawn its own server instances. For our current single-run-per-week model, this is not a concern.

---

## [AD-003] Zero-PII Policy — Enforcement Strategy & Placement

### Status
**Approved** — 2026-06-04

### Context
App store reviews frequently contain personally identifiable information (PII). Reviewers sometimes include their email addresses ("contact me at user@mail.com"), phone numbers, social media handles, full names, or device-specific identifiers in their review text. Even reviewer display names (attached to the review metadata) constitute PII.

The Weekly Pulse report will be published to Google Docs and distributed via email. If PII leaks into the report, it could violate privacy regulations (GDPR, CCPA), expose the organization to legal liability, and erode user trust.

### Alternatives Considered

| Alternative | Description | Pros | Cons |
| :--- | :--- | :--- | :--- |
| **A. Rely entirely on the LLM to avoid PII** | Instruct the LLM via prompts to never include PII in its output. | Simple; no extra code. | LLMs are probabilistic—they can and do reproduce PII from their context window despite instructions. Unacceptable risk. |
| **B. Post-processing PII scan only (on final output)** | Let PII flow through the pipeline and strip it only from the final report before publishing. | Catches PII at the last mile. | PII is present in LLM context, logs, intermediate files. Broader exposure surface. |
| **C. Multi-layer defense-in-depth (Selected)** | Strip PII at ingestion (before it ever reaches the LLM), AND instruct the LLM to avoid PII, AND scan the final output as a last-resort check. | PII is removed at the earliest possible point; defense in depth; even if one layer fails, others catch it. | Slightly more complex implementation (three checkpoints instead of one). |

### Decision
**Option C — Multi-layer defense-in-depth.** PII is handled at three distinct points in the pipeline.

### Rationale
1. **Layer 1 — Ingestion (primary defense):** The PII sanitizer runs immediately after normalization, before data enters the LLM context. This means the LLM never sees email addresses, phone numbers, or reviewer names. It cannot reproduce what it never received.

2. **Layer 2 — LLM prompt instructions (secondary defense):** Even though the data should already be clean, the system prompt explicitly instructs the model: "Do not include any personally identifiable information such as names, emails, phone numbers, or user IDs in your output." This catches edge cases where the sanitizer might miss an unusual PII format.

3. **Layer 3 — Output post-processing (final safety net):** Before the compiled report is sent to Google Docs, a final regex-based scan checks for PII patterns. If any are found, they are stripped and a warning is logged. This layer exists for defense-in-depth—it should ideally never trigger if Layers 1 and 2 are working correctly.

### Consequences
*   The sanitization layer may occasionally over-strip content (e.g., an email address mentioned in a generic context like "the email feature doesn't work" could have "email" flagged). We accept this trade-off—over-stripping is preferable to under-stripping.
*   The sanitization adds a small processing overhead to the ingestion pipeline. For our expected volume (hundreds to low thousands of reviews per batch), this is negligible.

---

## [AD-004] LLM Provider Selection: Google Gemini

### Status
**Superseded by [AD-008]** — Originally approved 2026-06-04, superseded 2026-06-04

### Context
The theme clustering, quote extraction, and recommendation generation require a capable large language model. Several options are available, including OpenAI GPT models, Anthropic Claude, open-source models (LLaMA, Mistral), and Google Gemini.

### Alternatives Considered

| Alternative | Description | Pros | Cons |
| :--- | :--- | :--- | :--- |
| **A. OpenAI GPT-4 / GPT-4o** | Industry-leading model family from OpenAI. | Excellent language understanding; strong instruction following; well-documented API. | Separate vendor account required; costs can escalate; data sent to OpenAI servers (may conflict with corporate data policies). |
| **B. Anthropic Claude** | Strong reasoning model with large context window. | Excellent at structured output; strong safety features. | Separate vendor account; different pricing model; smaller ecosystem. |
| **C. Open-source (LLaMA, Mistral)** | Self-hosted models running on local hardware or cloud GPU. | Full data control; no per-token costs after setup; no vendor lock-in. | Requires GPU infrastructure; significantly more setup; smaller models may not perform well on complex clustering tasks. |
| **D. Google Gemini (Selected)** | Google's multimodal LLM accessible via the Gemini API. | Native integration with Google ecosystem; supports structured output (JSON mode); multiple model sizes (Flash for speed, Pro for quality); generous free tier for development; data stays within Google's infrastructure (consistent with our Google Workspace integration). | Google-specific; less community tooling compared to OpenAI. |

### Decision
**Option D — Google Gemini.** Use the Gemini API (specifically `gemini-2.5-flash` for routine runs and `gemini-2.5-pro` for complex analysis) as the LLM backend.

### Rationale
1. **Ecosystem consistency:** The entire system already integrates with Google Workspace (Drive, Gmail) via MCP. Using Gemini keeps the vendor ecosystem consistent, simplifying account management, billing, and support.

2. **Structured output support:** Gemini supports JSON-mode output, which allows us to request responses in a strict JSON schema. This significantly reduces parsing failures and makes validation easier.

3. **Multilingual capability:** Gemini handles multilingual input well, which is important because app store reviews come in many languages. We can analyze non-English reviews without a separate translation step.

4. **Cost profile:** Gemini's pricing is competitive, and the Flash variant offers a good balance of quality and speed for our weekly batch workload. The free tier is sufficient for development and testing.

### Consequences
*   We are coupled to Google's Gemini API. If Gemini experiences outages or deprecates models we depend on, the pipeline is blocked.
*   Migration to another LLM provider would require adapting prompt templates (different models respond differently to the same prompt) and updating the SDK client code. The core pipeline logic would remain unchanged.

---

## [AD-005] Report Publishing Strategy: New Document Per Week vs. Rolling Document

### Status
**Approved** — 2026-06-04

### Context
Each week, the agent generates a new pulse report. We need to decide how this report is stored in Google Docs.

### Alternatives Considered

| Alternative | Description | Pros | Cons |
| :--- | :--- | :--- | :--- |
| **A. New Google Doc every week (Selected)** | Create a fresh document each week with a title that includes the week number and year. | Clean history: each week's report is a standalone, shareable artifact; easy to link to a specific week; no risk of accidentally overwriting past data. | Accumulates many documents over time; requires periodic cleanup or folder organization. |
| **B. Single rolling document, appended weekly** | Maintain one Google Doc and prepend each week's report to the top. | Single URL to bookmark; all history in one place. | Document grows very large over time; formatting complexity increases; risk of accidentally corrupting past weeks' content during a write operation; harder to link to a specific week's section. |
| **C. Google Sheet with one row per week** | Store reports as rows in a spreadsheet. | Structured data; easy to query and compare across weeks. | Loses the rich formatting of a document; user experience is inferior for reading a narrative report. |

### Decision
**Option A — Create a new Google Doc for each weekly run.** Each document is titled "Weekly Pulse — [Product Name] — Week [N], [Year]."

### Rationale
1. **Simplicity and safety:** Each document is an independent artifact. A bug in the writing logic for Week 24 cannot corrupt Week 23's report.
2. **Shareability:** Each week's report has its own unique URL. Stakeholders can be sent a direct link to the specific week they need, rather than being directed to a long document and told to "scroll to this week's section."
3. **Archival value:** Individual documents serve as a clean historical record. They can be organized into a Drive folder by quarter or year.

### Consequences
*   Over a year, 52 documents will accumulate. We should create a dedicated Google Drive folder (e.g., "Weekly Pulse Reports") and configure the `create_file` tool call to place new documents in this folder.
*   The email draft must include the correct document URL each week. The orchestrator captures this URL from the `create_file` response and passes it to the Gmail draft step.

---

## [AD-006] Email Notification Strategy: Draft vs. Auto-Send

### Status
**Approved** — 2026-06-04

### Context
After publishing the report to Google Docs, the system needs to notify the team. The notification mechanism is email via Gmail. The question is whether the system should automatically send the email or create a draft for human review.

### Alternatives Considered

| Alternative | Description | Pros | Cons |
| :--- | :--- | :--- | :--- |
| **A. Auto-send email** | The agent sends the email immediately after creating the report. | Fully automated; no human step required. | Risk of sending a report with errors, formatting issues, or edge-case PII that slipped through; no opportunity for the sender to add personal context or adjust the recipient list; harder to recall a sent email vs. deleting a draft. |
| **B. Create draft for review (Selected)** | The agent creates a Gmail draft. The human reviews and sends it manually. | Human-in-the-loop for quality control; sender can review content, adjust recipients, add a personal note; low-risk (a draft can simply be deleted if the report is wrong). | Requires a manual step each week (opening Gmail and clicking Send); delays distribution by however long it takes the human to review. |

### Decision
**Option B — Create a draft email.** The agent creates a Gmail draft; a human reviews and sends it.

### Rationale
1. **Human-in-the-loop safety:** Despite our multi-layered PII defenses and LLM output validation, there is always a non-zero chance that the generated report contains something unexpected—a misattributed quote, an awkward phrasing, or a recommendation that doesn't make sense in the current business context. Having a human review the draft before sending provides a critical final checkpoint.

2. **Organizational trust:** Automated emails from AI systems are still met with skepticism in many organizations. Having the report come from a known person (who reviewed it before sending) builds more trust than an automated sender.

3. **Flexibility:** The human can adjust the recipient list based on the week's content (e.g., loop in the payments team if this week's report highlights payment issues), add a personal note ("Hey team, this week's pulse is particularly interesting because of the KYC complaints—worth discussing at Friday's standup"), or delay sending if the timing isn't right.

### Consequences
*   The pipeline is not fully hands-free. Each week, someone needs to open Gmail, review the draft, and click Send. This is a 2-minute task, but it is a manual step.
*   If the human forgets to send the draft, the report is effectively not distributed. This could be mitigated with a follow-up reminder (e.g., a calendar event or Slack notification) but that is out of scope for the initial implementation.

---

## [AD-007] Review Data Source: Public Exports Only vs. Authenticated Store APIs

### Status
**Approved** — 2026-06-04

### Context
There are two ways to access app store reviews:
1. **Public feeds and exports:** Apple provides public RSS feeds; Google Play Console provides CSV exports that developers can download manually.
2. **Authenticated store APIs and scraping:** Apple's App Store Connect API and Google Play Developer API provide programmatic access to reviews, but require developer account credentials and are bound by strict ToS.

### Alternatives Considered

| Alternative | Description | Pros | Cons |
| :--- | :--- | :--- | :--- |
| **A. Public exports only (Selected)** | Use Apple RSS feeds and Play Store CSV exports. | Compliant with both stores' Terms of Service; no developer account credentials needed in the system; straightforward parsing. | Limited to what public feeds expose (e.g., Apple RSS may cap at ~500 recent reviews); requires manual CSV download for Play Store (unless automated export is set up). |
| **B. Authenticated store APIs** | Use App Store Connect API and Google Play Developer API. | Full programmatic access; more reviews; richer metadata. | Requires embedding store developer credentials in the system; subject to strict API usage policies; potential ToS violations if used improperly; adds another credential management burden. |
| **C. Third-party scraping services** | Use services that scrape store pages for reviews. | Convenient; often provide unified APIs across stores. | May violate store ToS; data freshness depends on scraping frequency; paid service dependency; ethical concerns. |

### Decision
**Option A — Public exports only.** We will use Apple's public RSS feeds and manually exported (or programmatically exported via developer console) Play Store CSV files.

### Rationale
1. **Terms of Service compliance:** The problem statement explicitly mandates "no scraping behind store logins or ToS-violating automation." Public RSS feeds are explicitly intended for public consumption. CSV exports from Play Console are a developer's own data export—no ToS issues.

2. **Credential minimalism:** The system already manages Google Cloud OAuth credentials for Workspace integration and a Groq API key. Adding App Store Connect and Play Store Developer API credentials would increase the attack surface and operational complexity. By using public feeds, we avoid this entirely.

3. **Sufficient for our use case:** We are analyzing 8–12 weeks of recent reviews. For most apps, public feeds provide enough data for meaningful analysis. The ≤500-review cap per country on Apple RSS is a known limitation, but for a weekly pulse targeting recent reviews, this is typically sufficient.

### Consequences
*   For apps with very high review volumes (thousands per week), the Apple RSS feed's ~500-review cap may mean we miss some reviews. This is an acceptable trade-off for the initial version. If needed in the future, we could explore authenticated APIs as an enhancement.
*   Play Store CSV exports may need to be downloaded manually from the Play Console and placed in a designated input directory. Automating this step would require Play Developer API access (a future enhancement if needed).

---

## [AD-008] LLM Provider: Groq (llama-3.3-70b-versatile) vs. Gemini

### Status
**Approved** — 2026-06-04

### Context
The Phase 2 intelligence layer requires an LLM to analyze 635–1,000 app reviews and extract themes, quotes, and actions. The original plan used Google Gemini. After evaluating the requirements—structured JSON output, fast generation, cost constraints for a weekly internal tool—we reassessed the LLM choice.

### Alternatives Considered

| Alternative | Description | Pros | Cons |
| :--- | :--- | :--- | :--- |
| **A. Google Gemini (gemini-2.5-flash)** | Google's multimodal LLM. | Well-integrated with Google Cloud; high quality; generous free tier. | Separate API key management; output format enforcement requires specific configuration; heavier setup for structured JSON. |
| **B. Groq — llama-3.3-70b-versatile (Selected)** | Llama 3.3 70B served on Groq's LPU hardware. | Sub-second generation speed; native `response_format: json_object` support; 128k context window; free tier sufficient for weekly runs; GPT-4-class quality for extraction tasks. | Strict rate limits on free tier (12K TPM, 30 RPM); requires batching for corpora >250 reviews; Groq is a younger platform. |
| **C. OpenAI GPT-4o** | OpenAI's flagship model. | Best-in-class quality; excellent structured output support. | Significantly more expensive; adds another vendor dependency; slower than Groq. |

### Decision
**Option B — Groq with `llama-3.3-70b-versatile`.** Use Groq as the LLM provider with the Llama 3.3 70B model.

### Rationale
1. **Speed:** Groq's LPU hardware generates tokens at ~500 tokens/second, making the analysis step nearly instant. For a weekly internal tool where user experience matters less than pipeline speed, this is ideal.

2. **Structured output:** `response_format: { type: 'json_object' }` eliminates the need for markdown-wrapping workarounds or output parsing. The model returns valid JSON directly.

3. **Cost:** The free tier provides 100K tokens/day and 1K requests/day. Our pipeline uses ~28K–42K tokens per run with 4–5 API calls. Running once weekly means we'll use <1% of the daily quota over the week.

4. **Quality:** Llama 3.3 70B performs at or near GPT-4 level on structured extraction benchmarks, which is our primary use case (theme clustering, quote selection, action generation).

### Consequences
*   The 12K tokens-per-minute limit forces a batched processing design (see AD-009), adding architectural complexity.
*   If Groq discontinues the free tier or changes rate limits, we'd need to migrate to a paid tier or switch providers. The abstraction layer in `src/phase2/` is designed to make this switch straightforward.
*   Gemini API key references in older documentation have been replaced with `GROQ_API_KEY`.

---

## [AD-009] LLM Call Strategy: Batched Processing (250 reviews/call) vs. Single-Call

### Status
**Approved** — 2026-06-04

### Context
Groq's free tier for `llama-3.3-70b-versatile` imposes a hard limit of **12,000 tokens per minute (TPM)**. Our clean review corpus (635 reviews) generates approximately 19,400 tokens when formatted for the prompt—exceeding the TPM limit by 62%. We cannot send the full corpus in a single API call.

**Rate limits (free tier):**
| Constraint | Limit |
|---|---|
| Tokens/min (TPM) | 12,000 |
| Requests/min (RPM) | 30 |
| Requests/day (RPD) | 1,000 |
| Tokens/day (TPD) | 100,000 |

### Alternatives Considered

| Alternative | Description | Pros | Cons |
| :--- | :--- | :--- | :--- |
| **A. Single call with truncated corpus** | Reduce the corpus to ~250 reviews to fit in 12K tokens. | Simplest architecture; no batching logic needed. | Discards 60% of data; themes may be unrepresentative; defeats the purpose of analyzing comprehensive feedback. |
| **B. Batched processing with local merge (Selected)** | Split reviews into batches of 250, send each batch for theme discovery independently, then merge themes programmatically, then send a lightweight Step 2 call for quotes/actions. | Analyzes 100% of the corpus; each call fits within 12K TPM; scales to 1,000 reviews; total runtime ~3–4 minutes. | Requires theme merge logic (fuzzy label matching); themes discovered in different batches may use different labels; adds 2–3 minutes of wall-clock time. |
| **C. Upgrade to Groq paid tier** | Pay for higher rate limits. | No batching needed; simpler code. | Adds recurring cost for what should be a free internal tool; violates the project's cost-minimization principle. |
| **D. Pre-cluster locally, then send summaries to LLM** | Use keyword-based clustering locally (no LLM), then send only cluster summaries to the LLM for refinement. | Minimal token usage (~2K tokens). | Loses the LLM's ability to discover nuanced themes; keyword clustering is brittle; produces lower quality output. |

### Decision
**Option B — Batched processing with local theme merge.** Split the corpus into batches of 250 reviews, process each batch through Step 1 (Theme Discovery) independently with 60-second spacing, merge themes programmatically, then run a single Step 2 (Quote + Action) call on only 50 sample reviews.

### Rationale
1. **Full corpus coverage:** Every review is analyzed by the LLM. Themes are based on 100% of the data, not a truncated sample.

2. **Stays within all rate limits:**
   - Each call uses ~9,600 tokens (under 12K TPM).
   - Calls are spaced 60 seconds apart (under 30 RPM).
   - 4–5 calls per run (negligible vs. 1K RPD and 100K TPD limits).

3. **Scalable to 1,000 reviews:** The design works for our current 635 reviews (3 Step 1 batches + 1 Step 2 = 4 calls, ~3 min) and scales linearly to the 1,000-review cap (4 Step 1 batches + 1 Step 2 = 5 calls, ~4 min).

4. **Lightweight Step 2:** By sending only 50 sample reviews (17 per theme) in Step 2, the quote/action generation call uses only ~3,700 tokens—well within limits and fast to retry if validation fails.

### Consequences
*   The theme merge step introduces fuzzy matching complexity. If "Technical Glitches" appears in batch 1 and "App Errors & Bugs" in batch 2, the merge logic must recognize these as related. We'll use keyword overlap (≥50% shared tokens) as the primary heuristic.
*   Pipeline wall-clock time increases from ~5 seconds (hypothetical single call) to ~3–4 minutes due to mandatory 60-second spacing. This is acceptable for a weekly batch job.
*   Each retry of a failed validation also incurs a 60-second wait. Worst case (2 retries on Step 2): adds ~2 minutes.

