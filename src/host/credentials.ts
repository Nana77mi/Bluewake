const POSIX_CREDENTIAL_REF_RE = /^[A-Z_][A-Z0-9_]*$/

/** Contract matching DSH `0.3.0-rc.2` `ctx.get('credentials')`. */
export interface DshCredentialsService {
  resolve(ref: string): Promise<{ value: string } | undefined>
  describe(ref: string): Promise<{ configured: boolean }>
  set(ref: string, value: string): Promise<void>
  unset(ref: string): Promise<void>
}

/** Validate that a credential ref is a legal POSIX environment-variable identifier. */
export function assertValidCredentialRef(ref: string): string {
  if (typeof ref !== 'string' || !POSIX_CREDENTIAL_REF_RE.test(ref)) {
    throw new Error(`Invalid POSIX CredentialRef: "${String(ref)}"`)
  }
  return ref
}

/** Convert a sink connection ID into its deterministic POSIX `CredentialRef`. */
export function toSinkCredentialRef(connectionId: string): string {
  if (typeof connectionId !== 'string' || !connectionId.trim()) {
    throw new Error('Sink connectionId must be a non-empty string')
  }
  const normalized = connectionId.replace(/[^a-zA-Z0-9]/g, '_').toUpperCase()
  return `DAFEIYU_SINK_${normalized}`
}

/** Safe wrapper over optional `ctx.get('credentials')` service. */
export class CredentialHelper {
  constructor(private readonly getService: () => DshCredentialsService | undefined) {}

  async resolve(ref: string): Promise<string | undefined> {
    assertValidCredentialRef(ref)
    const svc = this.getService()
    if (!svc) return undefined
    const resolved = await svc.resolve(ref)
    return resolved?.value
  }

  async isConfigured(ref: string): Promise<boolean> {
    assertValidCredentialRef(ref)
    const svc = this.getService()
    if (!svc) return false
    const described = await svc.describe(ref)
    return Boolean(described?.configured)
  }

  async set(ref: string, value: string): Promise<void> {
    assertValidCredentialRef(ref)
    const svc = this.getService()
    if (!svc) {
      throw new Error('Credentials service is unavailable')
    }
    await svc.set(ref, value)
  }

  async unset(ref: string): Promise<void> {
    assertValidCredentialRef(ref)
    const svc = this.getService()
    if (!svc) return
    await svc.unset(ref)
  }
}
