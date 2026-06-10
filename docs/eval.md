# Phase-Wise Evaluation & Exit Criteria (eval.md)

This document establishes the testing matrices and exit criteria required to validate and approve the implementation at the end of each development phase.

---

## Phase 1 Evaluation: Ingestion & Normalization

### Testing Matrix
*   **Unit Tests:** Validate parsers with standard exports (JSON, CSV).
*   **Edge Case Tests:** Feed malformed input (missing fields, blank bodies, negative ratings, future dates).
*   **PII Check:** Pass mock reviews containing email addresses, phone numbers, and names. Verify that the normalization engine strips them completely.

### Exit Criteria
1.  All raw reviews are successfully converted to the standard internal review schema.
2.  Parser completes execution without throwing unhandled exceptions on malformed files.
3.  Zero PII elements (emails, phone numbers, names) survive the sanitization process.

---

## Phase 2 Evaluation: LLM Engine & Summarization

### Testing Matrix
*   **Clustering Consistency:** Run the summarizer 10 times on the same feedback dataset. Verify that categories remain stable (at most 5 themes).
*   **Verbatim Quote Verification:** Programmatically run substring search comparisons between the LLM-extracted quotes and the source review files to ensure 100% character matching.
*   **Output Compliance:** Check word-count formatting. Assert that word count is ≤250 words.

### Exit Criteria
1.  LLM outputs exactly 3 top themes, 3 verbatim quotes, and 3 actionable ideas.
2.  100% of extracted quotes match their corresponding raw source review text character-for-character.
3.  Final report output does not exceed the 250-word constraint.

---

## Phase 3 Evaluation: MCP Client & Server Setup

### Testing Matrix
*   **Handshake Protocol:** Initialize connections to GDrive and Gmail servers and verify response codes.
*   **Discovery Integrity:** Query and assert that required tools (`create_file`, `write_file`, `create_draft`) are listed and accessible.
*   **Timeout & Recovery:** Force-kill an MCP subprocess and ensure the client logs the crash and safely disposes of the streams.

### Exit Criteria
1.  The MCP client completes the handshake and receives capabilities from both servers.
2.  Listing tools returns all required operations.
3.  The client successfully persists connection tokens in local cache files without needing user interaction on repeat boots.

---

## Phase 4 Evaluation: End-to-End Integration

### Testing Matrix
*   **Execution Flow:** Execute the pipeline from a single entrypoint using raw mock files.
*   **Document Verification:** Fetch the created Google Doc ID and verify that the content is correctly structured and formatted.
*   **Email Verification:** Verify that a draft exists in the user's Gmail folder containing the summary and the correct link.

### Exit Criteria
1.  The entire pipeline runs end-to-end under 60 seconds with a single terminal command.
2.  A new Google Doc is successfully populated in the user's Drive.
3.  A corresponding draft email is active in Gmail, containing a pointer to the created document.
