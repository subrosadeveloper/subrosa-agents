// Funding suggestions (D23): split a target into 2-5 irregular pieces with irregular delays. The sum is exact to the
// cent, no piece is a multiple of 10 or 25 whole dollars, no two pieces are within 3% of each other.
export function suggestAmounts(targetUsd: number, rand: () => number): { amounts: number[]; delaysHours: number[] } {
  const target = Math.round(targetUsd * 100); // cents
  if (!Number.isFinite(target) || target < 5000) throw new Error("target too small to split");
  const isRound = (c: number) => c % 1000 === 0 || c % 2500 === 0 || c % 100 === 0; // whole 10s/25s; also any whole dollar
  const ok = (cents: number[]) => {
    if (cents.some((c) => c <= 0 || isRound(c))) return false;
    const s = [...cents].sort((a, b) => a - b);
    for (let i = 1; i < s.length; i++) if (s[i] - s[i - 1] <= s[i - 1] * 0.03) return false;
    return true;
  };
  for (let attempt = 0; attempt < 2000; attempt++) {
    const n = 2 + Math.floor(rand() * 4); // 2..5
    const weights = Array.from({ length: n }, () => 0.5 + rand());
    const wsum = weights.reduce((a, b) => a + b, 0);
    const cents = weights.map((w) => Math.floor((w / wsum) * target));
    // fix rounding on the last piece so the sum is exact
    cents[n - 1] += target - cents.reduce((a, b) => a + b, 0);
    if (!ok(cents)) continue;
    const delaysHours = Array.from({ length: n }, () => Math.round((3 + rand() * 37) * 10) / 10);
    return { amounts: cents.map((c) => c / 100), delaysHours };
  }
  throw new Error("could not find an irregular split");
}
