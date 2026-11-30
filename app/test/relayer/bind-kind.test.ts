// The relayed HyperCore bind (D47) replaces the retired venue-account action: calldata is the factory's
// bindHyperCoreAccountBySig(vault, hlAccount, registrar, deadline, sig), the owner signs the sdk's BindHyperCore typed
// data. B:80 also relays setVenueAccountBySig (kind "venueAccount", SetVenueAccount typed data).
import { expect, test } from "bun:test";
import { decodeFunctionData, toFunctionSelector } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { FACTORY_ABI, KINDS, encodeCall, parseRequest, recoverSigner, typedDataFor } from "../../src/relayer/calls";
import { bindHyperCoreTypedData, setVenueAccountTypedData } from "../../../sdk/src/vault";

const FACTORY = "0x00000000000000000000000000000000000fac70" as const;
const args = { vault: "0x1111111111111111111111111111111111111111", hlAccount: "0x2222222222222222222222222222222222222222", registrar: "0x3333333333333333333333333333333333333333", deadline: "1800000000" };

test("bind: parsed, encoded as bindHyperCoreAccountBySig, signed over the sdk typed data", async () => {
  expect(KINDS).toEqual(["open", "withdraw", "revoke", "bind", "venueAccount"]);
  const owner = privateKeyToAccount(generatePrivateKey());
  for (const chainId of [99901, 99801]) {
    const td = bindHyperCoreTypedData(FACTORY, chainId, args.vault as `0x${string}`, args.hlAccount as `0x${string}`, args.registrar as `0x${string}`, 7n, 1_800_000_000n);
    const sig = await owner.signTypedData(td);
    const p = parseRequest({ kind: "bind", args, sig });
    if (!p.ok) throw new Error(p.detail);
    expect(typedDataFor("bind", p.value.args, chainId, FACTORY, 7n)).toEqual(td);
    expect(await recoverSigner("bind", p.value.args, sig, chainId, FACTORY, 7n)).toBe(owner.address);
    const data = encodeCall("bind", p.value.args, sig);
    expect(data.slice(0, 10)).toBe(toFunctionSelector("bindHyperCoreAccountBySig(address,address,address,uint256,bytes)"));
    const d = decodeFunctionData({ abi: FACTORY_ABI, data });
    expect(d.functionName).toBe("bindHyperCoreAccountBySig");
    expect(d.args as unknown).toEqual([args.vault, args.hlAccount, args.registrar, 1_800_000_000n, sig]);
  }
});

test("B:80 venueAccount: parsed, encoded as setVenueAccountBySig, signed over the sdk SetVenueAccount typed data", async () => {
  const owner = privateKeyToAccount(generatePrivateKey());
  const va = { vault: args.vault, venue: "0x4444444444444444444444444444444444444444", account: `0x${"5a".repeat(32)}`, deadline: "1800000000" };
  for (const chainId of [99901, 99801]) {
    const td = setVenueAccountTypedData(FACTORY, chainId, va.vault as `0x${string}`, va.venue as `0x${string}`, va.account as `0x${string}`, 3n, 1_800_000_000n);
    expect(td.types.SetVenueAccount.map((f) => `${f.type} ${f.name}`).join(",")).toBe("address vault,address venue,bytes32 account,uint256 nonce,uint256 deadline");
    const sig = await owner.signTypedData(td);
    const p = parseRequest({ kind: "venueAccount", args: va, sig });
    if (!p.ok) throw new Error(p.detail);
    expect(await recoverSigner("venueAccount", p.value.args, sig, chainId, FACTORY, 3n)).toBe(owner.address);
    const data = encodeCall("venueAccount", p.value.args, sig);
    expect(data.slice(0, 10)).toBe(toFunctionSelector("setVenueAccountBySig(address,address,bytes32,uint256,bytes)"));
    expect(decodeFunctionData({ abi: FACTORY_ABI, data }).args as unknown).toEqual([va.vault, va.venue, va.account, 1_800_000_000n, sig]);
  }
  // strict: an extra field is refused
  expect(parseRequest({ kind: "venueAccount", args: { ...va, hlAccount: args.hlAccount }, sig: `0x${"11".repeat(65)}` }).ok).toBe(false);
});
