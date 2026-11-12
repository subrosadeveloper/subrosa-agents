// Re-exported so app code without its own package file uses viem's audited keccak, never a hand-written one.
import { keccak256 as viemKeccak, stringToBytes, type Hex } from "viem";

export const keccak256 = (data: Uint8Array): Hex => viemKeccak(data);
export const keccakUtf8 = (s: string): Hex => viemKeccak(stringToBytes(s));
