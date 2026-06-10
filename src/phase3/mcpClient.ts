/**
 * Phase 3 — MCP Client
 *
 * A lightweight HTTP client for the Saksham MCP Server hosted on Render.
 * Provides typed wrappers around `append_to_doc` and `create_email_draft`.
 */

import * as https from 'https';
import * as http from 'http';
import { URL } from 'url';

// ---- Configuration -------------------------------------------------------

export interface McpClientConfig {
  /** Base URL of the MCP server, e.g. https://saksham-mcp-server-870h.onrender.com */
  serverUrl: string;
  /** Request timeout in milliseconds (default: 90_000 for Render free-tier cold starts) */
  timeoutMs?: number;
}

// ---- Request / Response shapes -------------------------------------------

export interface AppendToDocInput {
  doc_id: string;
  content: string;
}

export interface CreateEmailDraftInput {
  to: string;
  subject: string;
  body: string;
}

export interface McpToolResult {
  status: 'ok' | 'rejected' | 'error';
  message?: string;
  [key: string]: unknown;
}

export interface AvailableTool {
  name: string;
  description: string;
}

// ---- Core HTTP helper -----------------------------------------------------

/**
 * Performs an HTTP/HTTPS POST with a JSON body and returns the parsed response.
 */
function postJson<T>(url: string, payload: object, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const body = JSON.stringify(payload);

    const options: http.RequestOptions = {
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    };

    const transport = parsed.protocol === 'https:' ? https : http;

    const req = transport.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(`MCP server returned HTTP ${res.statusCode}: ${data}`));
          } else {
            resolve(parsed as T);
          }
        } catch {
          reject(new Error(`Failed to parse MCP server response: ${data}`));
        }
      });
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`MCP request timed out after ${timeoutMs}ms. The Render free-tier service may be cold-starting; try again.`));
    });

    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

/**
 * Performs an HTTP/HTTPS GET and returns the parsed JSON response.
 */
function getJson<T>(url: string, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);

    const options: http.RequestOptions = {
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: 'GET',
    };

    const transport = parsed.protocol === 'https:' ? https : http;

    const req = transport.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          resolve(JSON.parse(data) as T);
        } catch {
          reject(new Error(`Failed to parse MCP server response: ${data}`));
        }
      });
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`MCP request timed out after ${timeoutMs}ms.`));
    });

    req.on('error', reject);
    req.end();
  });
}

// ---- MCP Client class -----------------------------------------------------

export class McpClient {
  private serverUrl: string;
  private timeoutMs: number;

  constructor(config: McpClientConfig) {
    // Strip trailing slash for clean URL construction
    this.serverUrl = config.serverUrl.replace(/\/$/, '');
    this.timeoutMs = config.timeoutMs ?? 90_000;
  }

  /**
   * Checks the server health endpoint.
   * Returns true if the server is up.
   */
  async ping(): Promise<boolean> {
    try {
      const res = await getJson<{ message: string }>(
        `${this.serverUrl}/`,
        this.timeoutMs
      );
      return typeof res.message === 'string';
    } catch {
      return false;
    }
  }

  /**
   * Lists all available tools registered on the MCP server.
   */
  async listTools(): Promise<AvailableTool[]> {
    return getJson<AvailableTool[]>(`${this.serverUrl}/tools`, this.timeoutMs);
  }

  /**
   * Appends content to a Google Document via the MCP server.
   *
   * @param docId  - The Google Doc ID (from the URL: /d/<DOC_ID>/edit)
   * @param content - Plain text or markdown to append
   */
  async appendToDoc(docId: string, content: string): Promise<McpToolResult> {
    const payload: AppendToDocInput = { doc_id: docId, content };
    console.log(`[MCP] Calling append_to_doc on doc: ${docId}`);
    const result = await postJson<McpToolResult>(
      `${this.serverUrl}/append_to_doc`,
      payload,
      this.timeoutMs
    );
    console.log(`[MCP] append_to_doc result:`, result);
    return result;
  }

  /**
   * Creates a Gmail draft via the MCP server.
   *
   * @param to      - Recipient email address
   * @param subject - Email subject line
   * @param body    - Email body (plain text)
   */
  async createEmailDraft(to: string, subject: string, body: string): Promise<McpToolResult> {
    const payload: CreateEmailDraftInput = { to, subject, body };
    console.log(`[MCP] Calling create_email_draft to: ${to}`);
    const result = await postJson<McpToolResult>(
      `${this.serverUrl}/create_email_draft`,
      payload,
      this.timeoutMs
    );
    console.log(`[MCP] create_email_draft result:`, result);
    return result;
  }
}
