 # Weekly Pulse: Mobile-Store Feedback Aggregator & Summarizer

## Context & Problem Statement
The goal of this project is to build an automated workflow that turns raw mobile app store feedback into a structured, weekly "pulse" report that product teams can scan in minutes. 

Customer reviews on the Google Play Store and Apple App Store are invaluable channels for understanding user satisfaction, bugs, and feature requests. However, manually gathering, categorizing, and digesting hundreds of reviews is time-consuming and inefficient. 

This system automates this entire lifecycle:
1. **Aggregating** recent customer reviews from public store exports.
2. **Clustering** feedback into meaningful themes (e.g., performance, payments, usability).
3. **Summarizing** findings into a scannable, weekly report containing real user quotes and actionable recommendations.
4. **Delivering** this pulse document to Google Docs for stakeholder review.
5. **Notifying** team members by drafting an email summary in Gmail.

To keep the application light, maintainable, and secure, all interactions with Google Workspace (Google Docs/Drive and Gmail) must be handled through **Model Context Protocol (MCP) servers** rather than direct, bespoke API integrations (such as writing custom OAuth2 flows or calling raw REST endpoints).

---

## End-to-End Flow
The complete workflow operates as follows:
1. **Ingest:** Pull recent App Store and Play Store reviews for your product (from public exports).
2. **Analyze:** Cluster the reviews into a small set of themes and distill them into a scannable weekly report.
3. **Publish:** Put that note where stakeholders can read it (Google Docs via MCP).
4. **Notify:** Create a draft email to yourself (or an alias) that contains or links to that pulse (Gmail via MCP).

---

## Deliverables
Each weekly one-page pulse must include:
*   **Top Themes:** Highlights of what users are talking about most.
*   **Real User Quotes:** Verbatim snippets from reviews (with no invented wording or added interpretations).
*   **Three Action Ideas:** Concrete next steps grounded in the themes.
*   **Draft Notification:** A draft email containing this weekly note or a clear pointer to it.

---

## Target Audience

| Audience | Why |
| :--- | :--- |
| **Product / Growth** | Prioritize fixes and improvements from real user signals. |
| **Support** | Align messaging with what users are actually saying. |
| **Leadership** | Quick health check of the product without drowning in raw reviews. |

---

## System Requirements & Features
*   **Review Ingestion:** Import reviews from roughly the last 8–12 weeks. Fields should include rating, title, text, date, and platform.
*   **Theme Clustering:** Group reviews into at most 5 themes (e.g., onboarding, KYC, payments, statements, withdrawals—tailored to the product).
*   **Report Generation:** Compile a scannable report featuring the top 3 themes, 3 verbatim user quotes, and 3 actionable ideas.
*   **Email Drafting:** Automatically draft an email with the report content to yourself or a team alias.

---

## Integrations: Google Docs & Gmail via MCP

To interface with Google Workspace, this project **MUST** use Model Context Protocol (MCP) servers instead of writing custom OAuth client and REST client code (such as using the official Google APIs client libraries or making direct HTTPS requests to Google REST endpoints).

This decoupled architecture allows the application (the MCP client) to delegate authentication, credential handling, token refresh, and protocol translation to dedicated, standardized MCP servers.

### Required MCP Servers
1. **Google Drive / Google Docs MCP Server (`@modelcontextprotocol/server-gdrive`)**
   - **Purpose:** Creating, writing, and updating the weekly pulse document in Google Docs.
   - **Key Tools Exposed & Utilized:**
     - `create_file`: To generate the new Google Doc for the weekly pulse.
     - `write_file` or `append_to_file`: To populate the document with structured markdown content or text.
     - `read_file`: To fetch existing document contents if appending or updating.

2. **Gmail MCP Server (`@modelcontextprotocol/server-gmail`)**
   - **Purpose:** Creating a draft email summarizing the weekly pulse.
   - **Key Tools Exposed & Utilized:**
     - `create_draft`: To draft an email containing the weekly pulse report, formatted with recipient, subject, and body.

### Architecture Comparison

| Aspect | Custom API Integration (Forbidden) | MCP-Based Integration (Required) |
| :--- | :--- | :--- |
| **Authentication** | Custom OAuth 2.0 flow, token storage, and refresh token handling inside the application code. | Handled externally by the MCP server using local config/keys. The application code stays completely auth-agnostic. |
| **Network Communication** | Writing HTTP clients, managing headers, parsing complex Google REST API JSON schemas. | Communicating via standard JSON-RPC over stdio or SSE with the local/remote MCP server. |
| **Google Client Code** | Initializing `google.auth.OAuth2`, `google.docs()`, and `google.gmail()`. | Instantiating an MCP client (`@modelcontextprotocol/sdk`) and calling generic tools like `callTool('create_file', ...)`. |
| **Maintenance** | High. Any Google API version bump or deprecation requires updating application code. | Low. The app only targets stable, simple MCP tool interfaces. |

---

## Key Constraints

> [!IMPORTANT]
> **Reviews Source:** Use public review exports only—no scraping behind store logins or ToS-violating automation.

> [!WARNING]
> **Themes Limit:** Maximum 5 themes for clustering; the written pulse highlights the top 3.
> **Length:** Keep the weekly note scannable and ≤250 words.

> [!CAUTION]
> **Privacy & PII:** Do not include PII (Personally Identifiable Information)—no usernames, emails, device IDs, or other identifiable reviewer data in any artifact (quotes should be anonymous / stripped as needed).