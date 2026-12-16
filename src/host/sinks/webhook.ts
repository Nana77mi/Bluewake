import { M2_DEFAULTS } from '../../shared/constants.js'
import type { SinkAdapter } from '../../shared/schemas.js'

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

export interface WebhookSinkDeps {
  fetchImpl?: typeof globalThis.fetch
  retryDelaysMs?: number[]
  timeoutMs?: number
}

/** Scrub all occurrences of `secret` from `text` before logging or throwing errors. */
export function scrubSecret(text: string, secret?: string): string {
  if (!secret) return text
  return text.split(secret).join('[REDACTED]')
}

/** Validate a webhook URL, permitting only `http:` and `https:` schemes without embedded userinfo. */
export function validateWebhookUrl(rawUrl: string): URL {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('Webhook URL must be a non-empty string')
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new Error('Invalid webhook URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Unsupported webhook URL protocol; only http and https are allowed')
  }
  if (parsed.username || parsed.password) {
    throw new Error('Webhook URL must not contain embedded credentials')
  }
  return parsed
}

function resolveHeaderName(rawHeaderName: unknown): string {
  if (rawHeaderName === undefined) {
    return 'Authorization'
  }
  if (typeof rawHeaderName !== 'string' || !HEADER_NAME_RE.test(rawHeaderName)) {
    throw new Error('Invalid webhook headerName')
  }
  return rawHeaderName
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599)
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = globalThis.setTimeout(resolve, ms)
    timer.unref?.()
  })
}

class NonRetryableWebhookError extends Error {}

/** Create the built-in `webhook` sink adapter with timeout, bounded retries, and secret scrubbing. */
export function createWebhookSink(deps: WebhookSinkDeps = {}): SinkAdapter {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch
  const retryDelaysMs = deps.retryDelaysMs ?? [500, 1500]
  const timeoutMs = deps.timeoutMs ?? M2_DEFAULTS.webhookTimeoutMs
  const maxRetries = M2_DEFAULTS.webhookRetries

  return {
    id: 'webhook',
    label: 'Webhook',

    async deliver(event, opts) {
      const secret = opts.credential
      const rawUrl = opts.config?.url
      if (typeof rawUrl !== 'string') {
        throw new Error('Webhook sink requires config.url')
      }
      const url = validateWebhookUrl(rawUrl)
      const headerName = resolveHeaderName(opts.config?.headerName)

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      }
      if (secret !== undefined && secret !== '') {
        if (/[\r\n\0]/.test(secret)) {
          throw new Error('Webhook credential contains invalid header characters')
        }
        headers[headerName] = secret
      }

      const body = JSON.stringify(event)

      let lastError: Error | undefined
      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        const controller = new AbortController()
        const timer = globalThis.setTimeout(() => {
          controller.abort()
        }, timeoutMs)
        timer.unref?.()

        try {
          const response = await fetchImpl(url.toString(), {
            method: 'POST',
            headers,
            body,
            signal: controller.signal,
          })

          if (response.ok) {
            return
          }

          const statusError = new Error(`Webhook delivery failed with HTTP ${response.status}`)
          if (!isRetryableStatus(response.status)) {
            throw new NonRetryableWebhookError(statusError.message)
          }
          lastError = statusError
        } catch (err) {
          if (err instanceof NonRetryableWebhookError) {
            throw new Error(scrubSecret(err.message, secret))
          }
          const rawMsg = err instanceof Error ? err.message : String(err)
          lastError = new Error(scrubSecret(rawMsg, secret))
        } finally {
          globalThis.clearTimeout(timer)
        }

        if (attempt < maxRetries) {
          const delay = retryDelaysMs[attempt] ?? retryDelaysMs[retryDelaysMs.length - 1] ?? 0
          await sleep(delay)
        }
      }

      throw new Error(scrubSecret(lastError?.message ?? 'Webhook delivery failed', secret))
    },
  }
}
