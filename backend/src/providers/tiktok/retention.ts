export const TIKTOK_RETENTION_DAYS = 30;
export const TIKTOK_RETENTION_MS = TIKTOK_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export function calculateTikTokRetention(fetchedAtInput?: Date): {
  fetchedAt: string;
  expiresAt: string;
} {
  const fetched = fetchedAtInput || new Date();
  const expires = new Date(fetched.getTime() + TIKTOK_RETENTION_MS);
  return {
    fetchedAt: fetched.toISOString(),
    expiresAt: expires.toISOString()
  };
}
