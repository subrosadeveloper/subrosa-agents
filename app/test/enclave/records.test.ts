// records.ts: a record above its byte cap is never sealed.
import { expect, test } from "bun:test";
import { RecordTooLarge, recordWriter, RUNNER_RECORD_MAX_BYTES, SEAL_OVERHEAD_BYTES, SEAT_RECORD_MAX_BYTES, sealedSize } from "../../src/enclave/records";
import { MemorySealer } from "../../src/enclave/sealer";

const blobs = (s: MemorySealer): Map<string, Uint8Array> => (s as unknown as { blobs: Map<string, Uint8Array> }).blobs;
const pad = (n: number) => ({ p: "x".repeat(n) }); // {"p":"..."} is n + 8 bytes

test("a record at the cap is sealed and its sealed size is what the writer said", async () => {
  const s = new MemorySealer(), w = recordWriter<object>(s, "seat/", SEAT_RECORD_MAX_BYTES);
  const v = pad(SEAT_RECORD_MAX_BYTES - SEAL_OVERHEAD_BYTES - 8);
  expect(await w.write("0xabc", v)).toBe(SEAT_RECORD_MAX_BYTES);
  expect(blobs(s).get("seat/0xabc")!.byteLength).toBe(SEAT_RECORD_MAX_BYTES);
  expect(sealedSize(v)).toBe(SEAT_RECORD_MAX_BYTES);
  expect(JSON.parse(new TextDecoder().decode(await s.unseal("seat/0xabc")))).toEqual(v);
});

test("one byte over the cap throws and seals nothing; an earlier record stays as it was", async () => {
  const s = new MemorySealer(), w = recordWriter<object>(s, "seat/", SEAT_RECORD_MAX_BYTES);
  await w.write("m", { a: 1 });
  const before = blobs(s).get("seat/m");
  await expect(w.write("m", pad(SEAT_RECORD_MAX_BYTES - SEAL_OVERHEAD_BYTES - 7))).rejects.toBeInstanceOf(RecordTooLarge);
  await expect(w.write("n", pad(SEAT_RECORD_MAX_BYTES))).rejects.toBeInstanceOf(RecordTooLarge);
  expect(blobs(s).size).toBe(1);
  expect(blobs(s).get("seat/m")).toBe(before);
});

test("8 KB of nested junk in any field cannot be written", async () => {
  const s = new MemorySealer(), seat = recordWriter<object>(s, "seat/", SEAT_RECORD_MAX_BYTES), runner = recordWriter<object>(s, "runner/", RUNNER_RECORD_MAX_BYTES);
  const wide: unknown[] = []; while (JSON.stringify(wide).length < 8 * 1024 - 200) wide.push({});
  const deep = JSON.parse("[".repeat(3_900) + "]".repeat(3_900));
  for (const junk of [wide, deep, "x".repeat(8_000)]) {
    await expect(seat.write("m", { reqKey: "k", venues: { arcus: { t: 1, accountIndex: junk } } })).rejects.toBeInstanceOf(RecordTooLarge);
    await expect(runner.write("m", { mandate: junk })).rejects.toBeInstanceOf(RecordTooLarge);
  }
  expect(blobs(s).size).toBe(0);
});

test("the cap counts bytes, not characters", async () => {
  const s = new MemorySealer(), w = recordWriter<object>(s, "seat/", 100);
  await expect(w.write("m", { p: "é".repeat(40) })).rejects.toBeInstanceOf(RecordTooLarge); // 40 chars, 80 bytes + 8 + 28
  expect(await w.write("m", { p: "e".repeat(40) })).toBe(76);
});

test("the error carries sizes only; a bad cap or an unserialisable record is refused", async () => {
  const s = new MemorySealer(), w = recordWriter<object>(s, "seat/", 64);
  const e = (await w.write("m", { secret: "s".repeat(100) }).catch((x) => x)) as RecordTooLarge;
  expect(e.message).not.toContain("sss");
  expect([e.bytes, e.cap]).toEqual([141, 64]);
  expect(() => recordWriter(s, "seat/", SEAL_OVERHEAD_BYTES)).toThrow(RangeError);
  expect(() => recordWriter(s, "seat/", 1.5)).toThrow(RangeError);
  await expect(recordWriter<unknown>(s, "seat/", 64).write("m", undefined)).rejects.toBeInstanceOf(TypeError);
  expect(await recordWriter<unknown>(s, "seat/", 64).write("m", { n: 5n })).toBe(9 + SEAL_OVERHEAD_BYTES);
});
