// The enclave sends typed data as JSON, where bigints became strings. Turn integer fields back into bigint before the
// master signs, so the signed digest is the one the venue computes.
export interface TypedData { domain: Record<string, unknown>; types: Record<string, { name: string; type: string }[]>; primaryType: string; message: Record<string, unknown> }

export function reviveTypedData(td: TypedData): TypedData {
  const fix = (type: string, v: unknown): unknown => {
    if (/^u?int\d*$/.test(type) && (typeof v === "string" || typeof v === "number")) return BigInt(v);
    const fields = td.types[type];
    if (fields && v && typeof v === "object") return Object.fromEntries(fields.map((f) => [f.name, fix(f.type, (v as Record<string, unknown>)[f.name])]));
    return v;
  };
  const domain = { ...td.domain };
  if (typeof domain.chainId === "string") domain.chainId = BigInt(domain.chainId as string);
  return { ...td, domain, message: fix(td.primaryType, td.message) as Record<string, unknown> };
}
