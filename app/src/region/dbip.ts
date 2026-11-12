// DB-IP Lite country (CC BY 4.0, no account). CSV lines: start_ip,end_ip,ISO2. IPv4 only here; loaded in memory.
import { readFileSync } from "node:fs";
import { ipv4ToInt } from "./index";

export function loadDbip(path: string): (ip: string) => string | undefined {
  const starts: number[] = [], ends: number[] = [], cc: string[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const [a, b, c] = line.split(",").map((s) => s.replace(/"/g, "").trim());
    const s = ipv4ToInt(a ?? ""), e = ipv4ToInt(b ?? "");
    if (s === undefined || e === undefined || !c) continue;
    starts.push(s); ends.push(e); cc.push(c);
  }
  return (ip) => {
    const n = ipv4ToInt(ip);
    if (n === undefined) return undefined;
    let lo = 0, hi = starts.length - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (n < starts[m]) hi = m - 1; else if (n > ends[m]) lo = m + 1; else return cc[m];
    }
    return undefined;
  };
}
