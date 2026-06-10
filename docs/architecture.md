# Architecture Design: MCP-Powered Weekly Pulse Agent

This document provides a comprehensive architectural blueprint of the **Weekly Pulse Agent**—an AI-driven system that aggregates mobile app store reviews, clusters feedback into themes using an LLM, and delivers structured weekly reports via Google Docs and Gmail. All Google Workspace interactions are handled exclusively through **Model Context Protocol (MCP) servers**, keeping the core application free of direct API integrations.

---

## 1. System Overview & Design Philosophy

### 1.1 High-Level Philosophy

The system is architected around three guiding principles:

1. **Separation of Concerns:** Each logical responsibility (ingestion, analysis, publishing, notification) is encapsulated in its own module. No single component handles more than one domain.
2. **MCP-First Integration:** Instead of embedding Google API client libraries, OAuth token management, and REST payloads in the application code, the system delegates all Google Workspace communication to external MCP server processes. The application only speaks the MCP tool-calling protocol.
3. **Privacy by Design:** PII stripping is not an afterthought—it is built into the ingestion layer before any data reaches the LLM or publishing stages. No raw reviewer identity ever leaves the parsing boundary.

### 1.2 System Context Diagram

```mermaid
graph TD
    subgraph External Data Sources
        AS[Apple App Store: Public RSS/JSON Feed]
        PS[Google Play Store: Public CSV/JSON Export]
    end

    subgraph Agent System Boundary
        IE[Ingestion Engine]
        PII[PII Sanitizer]
        LLM["LLM Engine: Groq (llama-3.3-70b-versatile)"]
        RC[Report Compiler]
        MC[MCP Client Controller]
    end

    subgraph MCP Server Layer
        GD["MCP Server: Google Drive (@modelcontextprotocol/server-gdrive)"]
        GM["MCP Server: Gmail (@modelcontextprotocol/server-gmail)"]
    end

    subgraph Google Workspace
        DOCS[Google Docs: Weekly Pulse Document]
        GMAIL[Gmail: Draft Email Notification]
    end

    AS --> IE
    PS --> IE
    IE --> PII
    PII --> LLM
    LLM --> RC
    RC --> MC
    MC -->|JSON-RPC over stdio| GD
    MC -->|JSON-RPC over stdio| GM
    GD -->|Google Drive REST API| DOCS
    GM -->|Gmail REST API| GMAIL

    style MC fill:#e1bee7,stroke:#6a1b9a,stroke-width:2px
    style LLM fill:#bbdefb,stroke:#1565c0,stroke-width:2px
    style GD fill:#c8e6c9,stroke:#2e7d32,stroke-width:2px
    style GM fill:#c8e6c9,stroke:#2e7d32,stroke-width:2px
    style PII fill:#ffcdd2,stroke:#c62828,stroke-width:2px
```

---

## 2. Core Architectural Components

### 2.1 Ingestion Engine

**Responsibility:** Fetching, parsing, and normalizing raw review data from multiple mobile store platforms into a single, consistent internal format.

**Why this matters:** App Store and Play Store expose review data in fundamentally different schemas—different field names, date formats, rating scales, and export file structures. Without normalization, every downstream component would need platform-specific logic, creating a maintenance nightmare.

**What it does:**
*   Accepts raw data files (CSV, JSON, or RSS/XML feeds) as input.
*   Detects the source platform based on file structure and field signatures.
*   Maps platform-specific fields to a unified internal review schema (covering fields like `id`, `platform`, `rating`, `title`, `content`, `date`).
*   Filters out reviews older than the configurable lookback window (default: 8–12 weeks).
*   Validates data integrity—rejects reviews with missing required fields (e.g., empty content body, null rating).
*   Produces a clean, normalized array of review objects ready for downstream processing.

**Boundary Contract:**
*   **Input:** Raw file path(s) or data stream from external stores.
*   **Output:** Array of sanitized, normalized review objects (post-PII stripping).

---

### 2.2 PII Sanitization Layer

**Responsibility:** Ensuring that no Personally Identifiable Information from reviewers survives past the ingestion boundary.

**Why a dedicated layer:** PII can appear anywhere in a review—embedded in the text body ("My email is john@example.com, please fix this"), in the reviewer display name, or in metadata fields. A regex-only approach catches obvious patterns but misses subtle ones. This layer combines pattern matching with heuristic scanning.

**What it does:**
*   Scans all text fields (title, content) for common PII patterns: email addresses, phone numbers, social media handles, and URLs containing user identifiers.
*   Strips or redacts detected patterns (replaces with `[REDACTED]` or removes entirely depending on configuration).
*   Removes reviewer identity fields (display names, user IDs, device identifiers) from the normalized output.
*   Logs redaction counts per batch for audit and monitoring purposes (without logging the redacted content itself).

**Position in Pipeline:** This layer sits between the Ingestion Engine and the LLM Engine. The LLM never receives un-sanitized data.

---

### 2.3 LLM Engine (Theme Clustering & Summarization)

**Responsibility:** Analyzing the corpus of sanitized reviews to extract actionable insights—themes, representative quotes, and recommendations.

**LLM Choice — Groq (`llama-3.3-70b-versatile`):**
We use **Groq** as the LLM provider instead of Gemini or OpenAI for the following reasons:
- **Speed:** Groq's LPU (Language Processing Unit) hardware delivers sub-second token generation, which keeps the weekly pipeline fast.
- **Cost:** Groq's free tier is well-suited for a weekly internal tool running ~52 times per year.
- **Quality:** Llama 3.3 70B is on par with GPT-4-class models for structured extraction and theme classification tasks.

#### Rate Limits & Token Budget

The free tier of `llama-3.3-70b-versatile` has strict constraints that drive the entire batch design:

| Constraint | Limit | Our Design |
|---|---|---|
| **Tokens/min (TPM)** | 12,000 | Each call ≤ 10,000 tokens (2K safety margin) |
| **Requests/min (RPM)** | 30 | 1 call per 60s spacing (never exceeds 1 RPM) |
| **Requests/day (RPD)** | 1,000 | 4–5 calls per weekly run = negligible |
| **Tokens/day (TPD)** | 100,000 | ~45K per run = well under limit |

**Per-review token cost:** ~31 tokens (avg 21 words × 1.3 + index/rating prefix)

**Per-call budget breakdown:**
- Hard limit: 12,000 TPM
- Safe target: 10,000 tokens/call
- System prompt: ~800 tokens
- Output buffer: ~1,000 tokens
- **Available for reviews: ~8,200 tokens → 250 reviews per batch**

#### Batched Processing Architecture

Since the full corpus (up to 1,000 reviews ≈ 31,000 tokens) exceeds the 12K TPM limit, we split processing into **batches of 250 reviews** with 60-second spacing between calls:

```
┌──────────────────────────────────────────────────────────────┐
│                  PHASE 2: LLM PIPELINE                       │
│                                                              │
│  ┌─────────────┐     ┌─────────────┐     ┌─────────────┐    │
│  │ Step 1a     │ 60s │ Step 1b     │ 60s │ Step 1c     │    │
│  │ Batch 1     │────▶│ Batch 2     │────▶│ Batch 3     │    │
│  │ (250 rev)   │     │ (250 rev)   │     │ (250 rev)   │    │
│  └──────┬──────┘     └──────┬──────┘     └──────┬──────┘    │
│         │                   │                   │            │
│         └─────────┬─────────┘                   │            │
│                   │   ┌─────────────────────────┘            │
│                   ▼   ▼                                      │
│          ┌────────────────────┐                               │
│          │ LOCAL MERGE        │  (no API call)                │
│          │ Deduplicate themes │                               │
│          │ Recompute counts   │                               │
│          │ Rank by urgency    │                               │
│          └────────┬───────────┘                               │
│                   │ 60s                                       │
│                   ▼                                           │
│          ┌────────────────────┐                               │
│          │ Step 2             │                               │
│          │ Top 3 themes       │                               │
│          │ + 50 sample reviews│  (~3,700 tokens)              │
│          │ → Quotes + Actions │                               │
│          └────────────────────┘                               │
└──────────────────────────────────────────────────────────────┘
```

**Call schedule for 1,000 reviews (worst case):**

| Call # | Step | Reviews | Est. Tokens | Wait After |
|--------|------|---------|-------------|------------|
| 1 | Step 1a | 1–250 | ~9,600 | 60s |
| 2 | Step 1b | 251–500 | ~9,600 | 60s |
| 3 | Step 1c | 501–750 | ~9,600 | 60s |
| 4 | Step 1d | 751–1000 | ~9,600 | 60s |
| 5 | Step 2 | 50 samples | ~3,700 | — |
| **Total** | | | **~42,100** | **~4 min** |

**Call schedule for 635 reviews (current Groww data):**

| Call # | Step | Reviews | Est. Tokens | Wait After |
|--------|------|---------|-------------|------------|
| 1 | Step 1a | 1–250 | ~9,600 | 60s |
| 2 | Step 1b | 251–500 | ~9,600 | 60s |
| 3 | Step 1c | 501–635 | ~5,900 | 60s |
| 4 | Step 2 | 50 samples | ~3,700 | — |
| **Total** | | | **~28,800** | **~3 min** |

#### Multi-Step Analysis

**Step 1 (batched) — Theme Discovery per Batch:**
*   Each batch of 250 reviews is sent with a system prompt instructing the LLM to identify up to 5 themes with: `label`, `description`, `review_count`, `avg_rating`, and `review_indices`.
*   Each call returns an independent set of themes for its batch.
*   Review format: `[N] (R★) review_text` — compact, numbered, with inline rating.

**Local Merge (no API call):**
*   After all Step 1 batches complete, themes are merged programmatically:
    *   Themes with similar labels are grouped (fuzzy string matching or exact match).
    *   Review counts are summed across batches.
    *   Average ratings are recomputed as weighted averages.
    *   **Urgency score** is calculated: `urgency = review_count × (6 − avg_rating)`.
    *   Top 3 themes by urgency are selected.

**Step 2 (single call) — Quote Selection & Action Generation:**
*   Input: Top 3 merged themes + only 50 sample reviews (the most relevant reviews from each theme's `review_indices`).
*   This keeps the call at ~3,700 tokens — well within 12K TPM.
*   For each theme: selects one verbatim quote and generates one specific action item.
*   Critical constraint: quotes must be exact substrings, verified programmatically.

#### Output Validation
*   Exactly 3 themes, 3 quotes, 3 actions in final output.
*   Each quote verified via `String.includes()` against source corpus.
*   Total word count ≤ 250 words.
*   PII post-check on entire output.
*   **Retry budget:** Max 2 retries per validation failure. Each retry respects the 60s spacing. If all retries exhausted, pipeline aborts.

**Review cap:** The pipeline accepts a maximum of **1,000 reviews** per run. If more are fetched in Phase 1, only the 1,000 most recent reviews (by date) are passed to Phase 2.

---

### 2.4 Report Compiler

**Responsibility:** Formatting the raw LLM output into a polished, publication-ready document structure.

**Why a separate compiler:** The LLM produces structured data (themes, quotes, actions), but the final Google Doc needs consistent formatting—headers, bullet points, date stamps, week numbers, and branding elements. Decoupling formatting from generation means we can change the report template without re-tuning prompts.

**What it does:**
*   Takes the validated LLM output (themes, quotes, actions) and merges it with metadata (report date, week number, product name, review count).
*   Applies a consistent document template:
    *   Title: "Weekly Pulse — [Product Name] — Week [N], [Year]"
    *   Section 1: **Top Themes** with brief descriptions and review counts per theme.
    *   Section 2: **User Voices** with verbatim quotes, each attributed to its theme and tagged with platform and star rating.
    *   Section 3: **Recommended Actions** with numbered action items.
    *   Footer: Summary statistics (total reviews analyzed, date range, average rating).
*   Outputs the formatted content as a plain-text or markdown string ready for insertion into Google Docs.

---

### 2.5 MCP Client Controller (Application Core & Orchestrator)

**Responsibility:** Orchestrating the entire pipeline and managing all communication with external MCP servers.

**Why this is the core:** This is the central nervous system of the agent. It owns the execution sequence, spawns and manages MCP server subprocesses, translates high-level intentions ("publish report to Google Docs") into specific MCP tool calls, and handles errors at each stage.

**What it does:**

#### Pipeline Orchestration
*   Runs the sequential pipeline: Ingest → Sanitize → Analyze → Compile → Publish → Notify.
*   Manages state between stages (e.g., passes the Google Doc ID created during publishing to the notification stage so the email can include the document link).
*   Implements circuit-breaker logic: if any critical stage fails after retries, the pipeline aborts cleanly rather than publishing partial results.

#### MCP Server Lifecycle Management
*   Spawns MCP server processes as child processes (subprocesses) using the configured command (e.g., `npx -y @modelcontextprotocol/server-gdrive`).
*   Establishes stdio transport: attaches to the child process's stdin (for sending requests) and stdout (for receiving responses).
*   Performs the MCP initialization handshake:
    1. Sends `initialize` request with protocol version and client capabilities.
    2. Receives server capabilities and version confirmation.
    3. Sends `initialized` notification to signal readiness.
*   Discovers available tools by calling `tools/list` and validates that required tools exist.
*   Gracefully shuts down server processes on pipeline completion or failure.

#### Tool Call Dispatch
*   Translates pipeline actions into JSON-RPC `tools/call` requests:
    *   **Publishing:** Calls `create_file` on the GDrive server to create a new Google Doc, then `write_file` to insert the compiled report content.
    *   **Notification:** Calls `create_draft` on the Gmail server with the recipient, subject line, and email body (which includes the Google Doc link).
*   Parses tool results and extracts relevant data (e.g., the newly created document ID and URL).

---

### 2.6 MCP Servers (Google Workspace Bridge)

**Responsibility:** Acting as the authenticated bridge between the agent's tool calls and Google's REST APIs.

**Why MCP servers instead of direct API calls:** See [AD-001 in decision.md](file:///c:/Users/Abhishek%20kapoor/Pulse%20review/docs/decision.md). In short: the MCP server handles all OAuth 2.0 credential management, token refresh, HTTP client setup, and Google API versioning. The main application never touches any of this.

#### 2.6.1 Google Drive / Docs MCP Server (`@modelcontextprotocol/server-gdrive`)

*   **Exposed Tools:**
    *   `search_files` — Search Drive for existing documents by name or query.
    *   `create_file` — Create a new Google Doc (or other Drive file) with a given name and MIME type.
    *   `read_file` — Retrieve the content of an existing file by ID.
    *   `write_file` — Write or overwrite content in a file by ID.
*   **Authentication:** Manages OAuth 2.0 tokens via a local `gcp-oauth.keys.json` credential file. Handles initial browser-based consent flow and subsequent silent token refresh.
*   **Permissions:** Requires `https://www.googleapis.com/auth/drive.file` scope (limited to files created or opened by the app).

#### 2.6.2 Gmail MCP Server (`@modelcontextprotocol/server-gmail`)

*   **Exposed Tools:**
    *   `create_draft` — Create a draft email with specified recipient(s), subject, and body content.
    *   `send_message` — Send an email directly (used only if the user opts for immediate send rather than draft review).
    *   `search_emails` — Search the user's mailbox (used for checking if a pulse was already sent for this week).
*   **Authentication:** Same OAuth credential flow as the GDrive server, potentially sharing the same Google Cloud project credentials.
*   **Permissions:** Requires `https://www.googleapis.com/auth/gmail.compose` scope (draft creation and sending).

---

## 3. Communication Protocol & Data Flows

### 3.1 MCP Protocol Lifecycle

All communication between the MCP Client Controller and MCP Servers follows the Model Context Protocol specification over stdio transport using JSON-RPC 2.0 message framing.

#### Initialization Handshake
```mermaid
sequenceDiagram
    participant Client as MCP Client Controller
    participant GDrive as GDrive MCP Server
    participant Gmail as Gmail MCP Server

    Note over Client: Spawn GDrive server subprocess
    Client->>GDrive: initialize {protocolVersion: "2024-11-05", capabilities: {}}
    GDrive-->>Client: {capabilities: {tools: {}}, serverInfo: {name: "gdrive-server"}}
    Client->>GDrive: initialized (notification)

    Note over Client: Spawn Gmail server subprocess
    Client->>Gmail: initialize {protocolVersion: "2024-11-05", capabilities: {}}
    Gmail-->>Client: {capabilities: {tools: {}}, serverInfo: {name: "gmail-server"}}
    Client->>Gmail: initialized (notification)

    Client->>GDrive: tools/list
    GDrive-->>Client: [create_file, read_file, write_file, search_files]

    Client->>Gmail: tools/list
    Gmail-->>Client: [create_draft, send_message, search_emails]
```

#### Full Pipeline Data Flow
```mermaid
sequenceDiagram
    participant FS as Review Files (CSV/JSON)
    participant IE as Ingestion Engine
    participant PII as PII Sanitizer
    participant LLM as "LLM Engine (Groq)"
    participant RC as Report Compiler
    participant MC as MCP Client Controller
    participant GD as GDrive MCP Server
    participant GM as Gmail MCP Server

    FS->>IE: Raw review files
    IE->>PII: Parsed & normalized reviews
    PII->>LLM: PII-stripped reviews
    LLM->>RC: Themes + Quotes + Actions (structured JSON)
    RC->>MC: Formatted report content (markdown/text)

    MC->>GD: tools/call: create_file {name: "Weekly Pulse - Week 23"}
    GD-->>MC: {fileId: "doc_abc123", url: "https://docs.google.com/..."}

    MC->>GD: tools/call: write_file {fileId: "doc_abc123", content: "...report..."}
    GD-->>MC: {success: true}

    MC->>GM: tools/call: create_draft {to: "team@company.com", subject: "Weekly Pulse - Week 23", body: "...summary + link..."}
    GM-->>MC: {draftId: "draft_xyz789"}

    Note over MC: Pipeline complete. Log results, shut down servers.
```

---

## 4. Error Handling & Resilience Strategy

The system is designed to **fail safely**—it is better to skip a weekly report than to publish an inaccurate or privacy-violating one.

### 4.1 Ingestion Failures
| Scenario | Behavior |
| :--- | :--- |
| Missing or empty review file | Log warning, continue with remaining files. If zero reviews are ingested, abort pipeline. |
| Malformed file (corrupt CSV, invalid JSON) | Parser catches the exception, logs the file path and error, skips the file. |
| All reviews older than lookback window | Abort pipeline with "No recent reviews found" message. |

### 4.2 LLM Failures
| Scenario | Behavior |
| :--- | :--- |
| LLM returns fewer than 3 themes/quotes/actions | Retry with a stricter prompt (up to 2 retries). If still non-compliant, abort. |
| Fabricated quote (not found in source corpus) | Reject the output, retry with explicit "you must use exact text" instruction. |
| Report exceeds 250-word limit | Retry with "condense further" instruction. If still over after retries, truncate with a note. |
| LLM API timeout or rate limit | Exponential backoff with 3 retries. Abort if all fail. |

### 4.3 MCP Server Failures
| Scenario | Behavior |
| :--- | :--- |
| Server subprocess fails to start | Log the error, check that `npx` and the server package are available. Abort pipeline. |
| Handshake timeout (no response in 30 seconds) | Kill subprocess, retry spawn once. Abort if second attempt fails. |
| Tool call returns an error (e.g., Google API quota exceeded) | Log the error details, retry the tool call once. If still failing, abort with diagnostic message. |
| Server process crashes mid-pipeline | Detect via closed stdio streams, log the crash, abort pipeline. Do not attempt partial recovery. |

### 4.4 Privacy Violations
| Scenario | Behavior |
| :--- | :--- |
| PII detected in LLM output (post-processing check) | Strip the PII from the final report. Log a warning. If PII appears in a quote, replace the quote with the next-best candidate from the source. |

---

## 5. Security Model

### 5.1 Credential Isolation

```mermaid
graph LR
    subgraph Application Code
        A[Agent Controller]
        B[Ingestion Engine]
        C[LLM Engine]
    end

    subgraph Credential Boundary
        D[MCP GDrive Server]
        E[MCP Gmail Server]
        F["OAuth Tokens (gcp-oauth.keys.json)"]
    end

    A -->|"JSON-RPC (no credentials)"| D
    A -->|"JSON-RPC (no credentials)"| E
    D --> F
    E --> F

    style F fill:#fff3e0,stroke:#e65100,stroke-width:2px
    style A fill:#e8eaf6,stroke:#283593,stroke-width:1px
```

*   **Zero credentials in application code:** The agent controller, ingestion engine, and LLM engine never handle, store, or transmit Google OAuth tokens or API keys. These exist only within the MCP server process boundary.
*   **No credentials in version control:** OAuth key files are stored outside the project directory and referenced by path in the MCP server configuration. The `.gitignore` explicitly excludes credential files.
*   **Minimal OAuth scopes:** The Google Cloud project is configured with the narrowest possible scopes—`drive.file` (only files the app creates) and `gmail.compose` (draft and send only, no inbox reading beyond search).

### 5.2 Data Flow Security
*   **No external network calls from the core app:** The only network-touching components are the MCP server processes (which call Google APIs) and the LLM Engine (which calls the Groq API). The core pipeline logic makes zero outbound HTTP requests.
*   **PII never reaches Google Docs:** The sanitization layer ensures that even if a reviewer includes PII in their review text, it is stripped before the report is compiled and published.

---

## 6. Deployment Topology

### 6.1 Local Development Environment

```
┌─────────────────────────────────────────────────────────┐
│  Developer Machine                                      │
│                                                         │
│  ┌─────────────────────────────────────────────────┐    │
│  │  Agent Controller Process (Node.js)             │    │
│  │  ┌──────────┐  ┌──────────┐  ┌──────────────┐  │    │
│  │  │ Ingest   │→ │ LLM Call │→ │ Report       │  │    │
│  │  │ Engine   │  │ (Groq)   │  │ Compiler     │  │    │
│  │  └──────────┘  └──────────┘  └──────────────┘  │    │
│  │          │                          │           │    │
│  │          │    MCP Client SDK        │           │    │
│  │          └──────────┬───────────────┘           │    │
│  └─────────────────────┼───────────────────────────┘    │
│                        │ stdio                          │
│         ┌──────────────┼──────────────┐                 │
│         │              │              │                 │
│    ┌────▼─────┐   ┌────▼─────┐                          │
│    │ GDrive   │   │ Gmail    │                          │
│    │ MCP Srv  │   │ MCP Srv  │                          │
│    └────┬─────┘   └────┬─────┘                          │
│         │              │                                │
└─────────┼──────────────┼────────────────────────────────┘
          │ HTTPS        │ HTTPS
    ┌─────▼──────┐  ┌────▼───────┐
    │ Google     │  │ Gmail      │
    │ Drive API  │  │ API        │
    └────────────┘  └────────────┘
```

*   All components run on a single machine.
*   MCP servers are spawned as child processes by the controller.
*   No Docker, no containers, no cloud infrastructure required for local operation.
*   Review data files are read from the local filesystem.

### 6.2 Component Runtime Summary

| Component | Runtime | Lifecycle | Communication |
| :--- | :--- | :--- | :--- |
| Agent Controller | Node.js (main process) | Long-lived (duration of pipeline run) | Orchestrates all other components |
| Ingestion Engine | In-process module | Called synchronously by controller | Direct function calls |
| PII Sanitizer | In-process module | Called synchronously by controller | Direct function calls |
| LLM Engine | In-process module + external API call | Called by controller, makes HTTPS to Groq API | Function call → HTTPS → response |
| Report Compiler | In-process module | Called synchronously by controller | Direct function calls |
| GDrive MCP Server | Child process (spawned via `npx`) | Spawned at pipeline start, killed at end | stdio (JSON-RPC 2.0) |
| Gmail MCP Server | Child process (spawned via `npx`) | Spawned at pipeline start, killed at end | stdio (JSON-RPC 2.0) |
