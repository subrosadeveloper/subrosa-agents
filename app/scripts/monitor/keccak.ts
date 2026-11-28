// Event topic ids use viem's audited keccak through the sdk re-export, never a hand-written one.
export { keccakUtf8 as keccak256 } from "../../../sdk/src/hash.ts";
