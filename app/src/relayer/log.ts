// Request logs keep kind, id, tx hash and error code only. No IP, no vault, no owner, no header: the shape makes it
// impossible to pass anything else through.
export interface LogEntry { event: string; kind?: string; id?: string; txHash?: string; code?: string }
export type Sink = (line: string) => void;

const EVENT_RE = /^[a-z_]{1,32}$/;
const KIND_RE = /^(open|withdraw|revoke|venueAccount)$/;
const HASH_RE = /^0x[0-9a-f]{64}$/i;
const CODE_RE = /^[a-z_]{1,32}$/;

export function makeLogger(sink: Sink = (l) => console.log(l)) {
  return (e: LogEntry) => {
    const out: Record<string, string> = { event: EVENT_RE.test(e.event) ? e.event : "other" };
    if (e.kind && KIND_RE.test(e.kind)) out.kind = e.kind;
    if (e.id && HASH_RE.test(e.id)) out.id = e.id;
    if (e.txHash && HASH_RE.test(e.txHash)) out.txHash = e.txHash;
    if (e.code && CODE_RE.test(e.code)) out.code = e.code;
    sink(JSON.stringify(out));
  };
}
export type Logger = ReturnType<typeof makeLogger>;
