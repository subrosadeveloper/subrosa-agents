export function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
export function countdown(expiresAtMs: number | null, nowMs: number): string {
  if (expiresAtMs === null) return "no key";
  const left = expiresAtMs - nowMs;
  if (left <= 0) return "expired";
  const days = Math.floor(left / 86_400_000);
  const hours = Math.floor((left % 86_400_000) / 3_600_000);
  return `expires ${isoDate(expiresAtMs)} (${days} days ${hours} hours left)`;
}
export function timeLeft(expiresAtMs: number, nowMs: number): string {
  const left = expiresAtMs - nowMs;
  if (left <= 0) return "expired";
  return `${Math.floor(left / 86_400_000)} days ${Math.floor((left % 86_400_000) / 3_600_000)} hours left`;
}
