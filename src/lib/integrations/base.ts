import { syncT } from "@/i18n/sync-text";
import {
  isProviderRefusal,
  type ProviderError,
  providerErrorText,
  readProviderError,
} from "./provider-error";

/**
 * Base Integration Class
 *
 * Provides common functionality for all accounting integrations:
 * - Exponential backoff retry logic
 * - Rate limiting support
 * - Standardized error handling
 * - Request/response logging
 */

/**
 * A failed call to a provider. A real Error, so callers that test
 * `instanceof Error` save the provider's own message instead of "unknown".
 */
export class IntegrationError extends Error {
  code: string;
  statusCode?: number;
  retryable: boolean;
  /** The provider itself said that it carried out no attempt at this write. */
  isRefusedWrite = false;
  originalError?: unknown;
  constructor(details: {
    code: string;
    message: string;
    statusCode?: number;
    retryable: boolean;
    originalError?: unknown;
  }) {
    super(details.message);
    this.name = "IntegrationError";
    this.code = details.code;
    this.statusCode = details.statusCode;
    this.retryable = details.retryable;
    this.originalError = details.originalError;
  }
}

/** The provider still answered 429 after the retries: stop asking for now. */
export function isRateLimited(error: unknown): boolean {
  return error instanceof IntegrationError && error.statusCode === 429;
}

export class IntegrationAuthError extends Error {
  statusCode: number;
  integrationName: string;
  constructor(
    integrationName: string,
    statusCode: number,
    /** As on IntegrationError. */
    readonly isRefusedWrite = false,
  ) {
    super(syncT("integrations.authExpired", { name: integrationName }));
    this.name = "IntegrationAuthError";
    this.statusCode = statusCode;
    this.integrationName = integrationName;
  }
}

/** Frist for enkeltkald uden genforsøg (forbindelsestest, OAuth-tokens). */
export const INTEGRATION_REQUEST_TIMEOUT_MS = 15_000;

/**
 * fetch med en frist. Uden den kan et regnskabs-API, der ikke svarer, holde
 * en forespørgsel (og brugerens spinner) åben, til proxyen giver op.
 * Fristen gælder også læsningen af kroppen: timeren stoppes ikke, når headerne
 * er kommet, og at afbryde et svar, der er læst færdig, gør intet. Den holder
 * dog ikke processen i live, så et kort script kan slutte med det samme.
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = INTEGRATION_REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    timeoutId.unref?.();
    return response;
  } catch (error) {
    clearTimeout(timeoutId);
    throw error;
  }
}

/** A web page never comes from a provider's API, whatever the status says. */
function isWebPage(body: string, response: Response): boolean {
  const start = body.trimStart();
  return (
    /^<(!doctype\s+html|html)\b/i.test(start) ||
    (start.startsWith("<") &&
      /^text\/html\b/i.test(response.headers.get("content-type") ?? ""))
  );
}

/**
 * A 403 with a web page comes from something in front of the provider's API,
 * such as its load balancer during an outage, and says nothing about the login.
 * So does a 403 whose body has not arrived when the caller's deadline aborts it.
 * Any other answer, also an empty one, counts as the provider's own. The same
 * goes for a 404 in a connection test.
 */
async function isBlockedBeforeApi(response: Response): Promise<boolean> {
  if (response.status !== 403 && response.status !== 404) return false;
  const body = await response
    .text()
    .catch((error: unknown) =>
      error instanceof Error && error.name === "AbortError" ? null : "",
    );
  return body === null || isWebPage(body, response);
}

/**
 * What a connection test found. Only "refused" means that the user must
 * connect again; "unavailable" says nothing about the login.
 */
export type ConnectionResult = "active" | "refused" | "unavailable" | "failed";

/** Did the provider not answer, or not with anything that can be used? */
export function isProviderOutage(error: unknown): boolean {
  return (
    error instanceof IntegrationError &&
    (error.code === "UNAVAILABLE" ||
      error.code === "NETWORK_ERROR" ||
      (error.statusCode !== undefined && error.statusCode >= 500) ||
      (error.retryable && error.statusCode !== 429))
  );
}

/** Query strings can hold search terms such as names and CVR numbers. */
function withoutQuery(url: string): string {
  return url.split("?", 1)[0];
}

/** Field names of an unexpected response, for error messages without data. */
export function responseFields(data: unknown): string {
  return typeof data === "object" && data !== null
    ? Object.keys(data).join(", ") || "empty"
    : typeof data;
}

export interface RetryConfig {
  maxRetries: number;
  baseDelay: number; // milliseconds
  maxDelay: number; // milliseconds
  retryableStatusCodes: number[];
}

const DEFAULT_RETRY_CONFIG: RetryConfig = {
  maxRetries: 3,
  baseDelay: 1000, // 1 second
  maxDelay: 30000, // 30 seconds
  retryableStatusCodes: [408, 429, 500, 502, 503, 504],
};

export abstract class BaseIntegration {
  protected abstract integrationName: string;
  protected retryConfig: RetryConfig;
  private authRefreshFn?: () => Promise<boolean>;
  /** A call has succeeded, so the provider accepts the login. */
  protected hasAnswered = false;

  constructor(retryConfig?: Partial<RetryConfig>) {
    this.retryConfig = { ...DEFAULT_RETRY_CONFIG, ...retryConfig };
  }

  /**
   * Register a callback that refreshes credentials when an API returns 401/403.
   * The callback should update internal state (e.g., apiKey) and return true
   * if refresh succeeded (so the request can be retried), or false to give up.
   */
  setAuthRefresh(fn: () => Promise<boolean>): void {
    this.authRefreshFn = fn;
  }

  /** The headers with the login as it is now, for a client that can renew it. */
  protected loginHeaders(): Record<string, string> {
    return {};
  }

  /**
   * Delay for specified milliseconds
   */
  protected async delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Calculate delay with exponential backoff and jitter
   */
  protected calculateDelay(attempt: number): number {
    const exponentialDelay = this.retryConfig.baseDelay * 2 ** (attempt - 1);
    const jitter = Math.random() * 0.3 * exponentialDelay; // 0-30% jitter
    return Math.min(exponentialDelay + jitter, this.retryConfig.maxDelay);
  }

  /** The call only reads, so there is nothing it can have changed. */
  private isRead(options: RequestInit): boolean {
    return /^(GET|HEAD)$/i.test(options.method || "GET");
  }

  /**
   * Check if an error is retryable
   */
  protected isRetryable(statusCode: number): boolean {
    return this.retryConfig.retryableStatusCodes.includes(statusCode);
  }

  /**
   * Efter en 5xx, timeout eller netværksfejl ved vi ikke, om serveren nåede at
   * behandle kaldet. Kun idempotente metoder må gentages; et POST ville kunne
   * oprette fakturaer eller kontakter to gange. Det gælder også rene læse-POST'er
   * (fx token-udveksling); en kalder, der ved at kaldet er sikkert, må gentage selv.
   * Et POST gentages kun, når udbyderen selv har afvist det (isRefusedWrite).
   */
  protected isIdempotent(options: RequestInit): boolean {
    const method = (options.method || "GET").toUpperCase();
    return (
      method === "GET" ||
      method === "HEAD" ||
      method === "PUT" ||
      method === "DELETE"
    );
  }

  /**
   * Parse rate limit headers and return wait time in ms. Never more than
   * `maxDelay`: a request or a cron run must not be held for as long as the
   * provider likes.
   */
  protected parseRateLimitHeaders(response: Response): number | null {
    // Retry-After is either seconds or an HTTP date
    const retryAfter = response.headers.get("Retry-After")?.trim();
    if (retryAfter) {
      const waitTime = /^\d+$/.test(retryAfter)
        ? Number(retryAfter) * 1000
        : new Date(retryAfter).getTime() - Date.now();
      if (!Number.isNaN(waitTime)) {
        return Math.min(Math.max(waitTime, 0), this.retryConfig.maxDelay);
      }
    }

    // Check for X-RateLimit-Reset (Unix timestamp)
    const resetTime = response.headers.get("X-RateLimit-Reset");
    if (resetTime) {
      const resetTimestamp = Number.parseInt(resetTime, 10) * 1000;
      const waitTime = resetTimestamp - Date.now();
      if (waitTime > 0) {
        return Math.min(waitTime, this.retryConfig.maxDelay);
      }
    }

    return null;
  }

  /**
   * Execute a fetch request with retry logic
   */
  protected async fetchWithRetry<T>(
    url: string,
    options: RequestInit,
    parseResponse: (response: Response) => Promise<T>,
  ): Promise<T> {
    let lastError: IntegrationError | null = null;
    /** No earlier attempt can have been carried out. */
    let isUntouched = true;
    let headers = options.headers;

    for (let attempt = 1; attempt <= this.retryConfig.maxRetries; attempt++) {
      const wasUntouched: boolean = isUntouched;
      isUntouched = false;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30_000);
      try {
        this.logRequest(url, options, attempt);

        const response = await fetch(url, {
          ...options,
          headers,
          signal: controller.signal,
        }).catch((error: unknown) => {
          throw this.unanswered(error);
        });

        // Something in between can replace the answer after a write was made,
        // so a POST is only sent again when the provider itself refused it.
        const isRefusedWrite: boolean =
          wasUntouched &&
          response.status >= 400 &&
          response.status < 500 &&
          response.status !== 408 &&
          !this.isRead(options) &&
          isProviderRefusal(
            await response
              .clone()
              .json()
              .catch(() => null),
          );
        isUntouched = isRefusedWrite;
        const canRepeat = this.isIdempotent(options) || isRefusedWrite;

        // Handle rate limiting
        if (response.status === 429) {
          const waitTime =
            this.parseRateLimitHeaders(response) ||
            this.calculateDelay(attempt);
          this.logRateLimit(waitTime);

          if (canRepeat && attempt < this.retryConfig.maxRetries) {
            clearTimeout(timeoutId);
            await this.delay(waitTime);
            continue;
          }
        }

        // Handle retryable errors
        if (!response.ok) {
          console.error(
            `[${this.integrationName}] Failed ${options.method || "GET"} ${withoutQuery(url)} → ${response.status}`,
          );

          if (response.status === 401 || response.status === 403) {
            if (await isBlockedBeforeApi(response)) {
              // Never repeated here, so no write is. Without a status code,
              // since callers read 403 as a refused login.
              throw this.unavailable();
            }
            if (this.authRefreshFn) {
              const refreshed = await this.authRefreshFn();
              if (refreshed) {
                this.authRefreshFn = undefined;
                if (!canRepeat) throw this.unavailable();
                // The caller built its headers with the refused login.
                const renewed: Headers = new Headers(headers);
                const login = Object.entries(this.loginHeaders());
                for (const [name, value] of login) {
                  renewed.set(name, value);
                }
                headers = renewed;
                clearTimeout(timeoutId);
                continue;
              }
            }
            throw new IntegrationAuthError(
              this.integrationName,
              response.status,
              isRefusedWrite,
            );
          }

          const error = await this.parseErrorResponse(response, headers);
          error.isRefusedWrite = isRefusedWrite;
          this.logError(error, attempt);

          if (
            this.isRetryable(response.status) &&
            this.isIdempotent(options) &&
            attempt < this.retryConfig.maxRetries
          ) {
            clearTimeout(timeoutId);
            await this.delay(this.calculateDelay(attempt));
            continue;
          }

          throw error;
        }

        // Success. The deadline also covers reading the body, which is read
        // here too, since some calls do not use it: a web page confirms nothing.
        await this.assertAnswer(response.clone(), options);
        const result = await parseResponse(response);
        clearTimeout(timeoutId);
        this.hasAnswered = true;
        this.logSuccess(url, attempt);
        return result;
      } catch (error) {
        clearTimeout(timeoutId);

        if (
          error instanceof IntegrationAuthError ||
          (error instanceof Error && error.name === "IntegrationAuthError")
        ) {
          throw error;
        }

        lastError = this.normalizeError(error);
        this.logError(lastError, attempt);

        // Network errors and aborted requests are retryable
        if (
          lastError.retryable &&
          this.isIdempotent(options) &&
          attempt < this.retryConfig.maxRetries
        ) {
          await this.delay(this.calculateDelay(attempt));
          continue;
        }

        throw lastError;
      }
    }

    // Should never reach here, but just in case
    throw (
      lastError ||
      new IntegrationError({
        code: "MAX_RETRIES",
        message: "Maximum retries exceeded",
        retryable: false,
      })
    );
  }

  /** Something in front of the provider's API answered instead of it. */
  private unavailable(): IntegrationError {
    return new IntegrationError({
      code: "UNAVAILABLE",
      message: this.unavailableText(),
      retryable: false,
    });
  }

  private unavailableText(): string {
    return syncT("integrations.errors.unavailable", {
      name: this.integrationName,
    });
  }

  /**
   * No answer, or none that can be read. The code stays NETWORK_ERROR, since
   * the provider may have carried out a write (mayHaveSucceeded).
   */
  private unanswered(error: unknown, canRepeat = true): IntegrationError {
    return new IntegrationError({
      code: "NETWORK_ERROR",
      message: this.unavailableText(),
      retryable: canRepeat && this.normalizeError(error).retryable,
      originalError: error,
    });
  }

  /**
   * Throws unless a 2xx was received in full and is not a web page. An empty
   * one is left to the caller. A write with such an answer is not repeated.
   */
  private async assertAnswer(
    response: Response,
    options: RequestInit,
  ): Promise<void> {
    const body = await response.text().catch((error: unknown) => {
      throw this.unanswered(error, this.isRead(options));
    });
    if (isWebPage(body, response)) {
      throw this.unanswered(new Error("web page"), false);
    }
  }

  /** Our own text for an error of this provider that the user can act on. */
  protected knownErrorText(_error: ProviderError): string | undefined {
    return undefined;
  }

  /**
   * Whether the provider's API wrote this 404. They all explain their own;
   * anything else may be an outage.
   */
  protected isOwnNotFound({ texts, codes }: ProviderError): boolean {
    return texts.length > 0 || codes.length > 0;
  }

  /**
   * The error to show the user: our own text when we know the error, else the
   * provider's innermost message. Never the answer itself: it can hold
   * personal data.
   */
  protected async parseErrorResponse(
    response: Response,
    headers?: HeadersInit,
  ): Promise<IntegrationError> {
    const name = this.integrationName;
    const error = readProviderError(await response.json().catch(() => null));
    // Callers read a 404 as "it does not exist" and may release a link.
    if (response.status === 404 && !this.isOwnNotFound(error)) {
      return this.unavailable();
    }
    const message =
      response.status === 429
        ? syncT("integrations.errors.tooManyRequests", { name })
        : this.knownErrorText(error) ||
          providerErrorText(error, headers) ||
          syncT("integrations.errors.unknown", {
            name,
            status: response.status,
          });

    return new IntegrationError({
      code: `HTTP_${response.status}`,
      message,
      statusCode: response.status,
      retryable: this.isRetryable(response.status),
    });
  }

  /**
   * Normalize any error to IntegrationError
   */
  protected normalizeError(error: unknown): IntegrationError {
    if (error instanceof IntegrationError) {
      return error;
    }

    if (error instanceof Error) {
      // Network errors and timeouts
      const isNetworkError =
        error.name === "AbortError" ||
        error.message.includes("fetch") ||
        error.message.includes("network") ||
        error.message.includes("ECONNREFUSED") ||
        error.message.includes("ETIMEDOUT");

      return new IntegrationError({
        code: "NETWORK_ERROR",
        // A SyntaxError is an answer that is not JSON.
        message:
          isNetworkError || error.name === "SyntaxError"
            ? this.unavailableText()
            : error.message,
        retryable: isNetworkError,
        originalError: error,
      });
    }

    return new IntegrationError({
      code: "UNKNOWN_ERROR",
      message: String(error),
      retryable: false,
      originalError: error,
    });
  }

  /**
   * Log a request (for debugging)
   */
  protected logRequest(
    url: string,
    options: RequestInit,
    attempt: number,
  ): void {
    if (process.env.NODE_ENV === "development") {
      console.log(
        `[${this.integrationName}] Request attempt ${attempt}: ${options.method || "GET"} ${url}`,
      );
      if (
        options.body &&
        (options.method === "POST" || options.method === "PUT")
      ) {
        console.log(`[${this.integrationName}] Request body:`, options.body);
      }
    }
  }

  /**
   * Log success
   */
  protected logSuccess(url: string, attempt: number): void {
    if (process.env.NODE_ENV === "development") {
      console.log(
        `[${this.integrationName}] Success after ${attempt} attempt(s): ${url}`,
      );
    }
  }

  /**
   * Log error. The provider's message can quote names and addresses, so it is
   * only on the error itself; network errors carry our own text.
   */
  protected logError(error: IntegrationError, attempt: number): void {
    console.error(
      `[${this.integrationName}] Error on attempt ${attempt}:`,
      error.code,
      ...(error.statusCode === undefined ? [error.message] : []),
      ...(error.originalError instanceof Error
        ? [error.originalError.name]
        : []),
    );
  }

  /** Log a write: operation and the provider's id, never the response. */
  protected logWrite(operation: string, id: unknown): void {
    console.log(`[${this.integrationName}] ${operation}: ${id ?? "no id"}`);
  }

  /**
   * Log rate limiting
   */
  protected logRateLimit(waitTime: number): void {
    console.warn(
      `[${this.integrationName}] Rate limited. Waiting ${waitTime}ms before retry...`,
    );
  }

  /**
   * Helper to create standard JSON headers
   */
  protected createJsonHeaders(
    authHeaders: Record<string, string>,
  ): HeadersInit {
    return {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...authHeaders,
    };
  }

  /**
   * Test connection to the API
   */
  abstract testConnection(): Promise<ConnectionResult>;

  /**
   * One call without repeats, for testConnection. `request` is called again
   * after a token refresh, so it must build its headers itself.
   */
  protected async probe(
    request: () => Promise<Response>,
  ): Promise<ConnectionResult> {
    const attempt = async (): Promise<ConnectionResult> => {
      try {
        const response = await request();
        if (response.ok) {
          // Throws for a web page or half an answer: that is not the API.
          await response.json();
          return "active";
        }
        const { status } = response;
        if (
          status >= 500 ||
          this.isRetryable(status) ||
          (await isBlockedBeforeApi(response))
        ) {
          return "unavailable";
        }
        return status === 401 || status === 403 ? "refused" : "failed";
      } catch (error) {
        console.error(
          `[${this.integrationName}] Connection test failed:`,
          error,
        );
        return "unavailable";
      }
    };
    const result = await attempt();
    return result === "refused" && (await this.authRefreshFn?.())
      ? attempt()
      : result;
  }
}
