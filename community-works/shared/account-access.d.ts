export function unifiedAccountsRequired(value: string | undefined): boolean
export function legacyAccountAccess(config: { base: URL; secret: string }, authorization: string | null, user: unknown, fetcher?: typeof fetch): Promise<boolean>
