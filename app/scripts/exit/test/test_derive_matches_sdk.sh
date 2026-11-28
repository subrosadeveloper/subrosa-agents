#!/bin/bash
# R1: derive.sh prints the same master addresses as the sdk's deriveMaster(rootFromSignature(sig), i) for 20 fixed
# signatures and indexes 0-2. Also: cast's personal_sign of the account message equals viem's (what MetaMask and Rabby
# use: EIP-191, deterministic RFC 6979), so a Ledger/keystore signature through cast derives the same accounts.
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
SDK="$X_DIR/../../../sdk/src"
k=1
while [ $k -le 20 ]; do
  v=1b; [ $((k % 2)) = 0 ] && v=1c
  sig="$("$CAST" keccak "r1-$k")$("$CAST" keccak "r1-s-$k" | cut -c3-)$v"
  got="$(printf '%s\n' "$sig" | /bin/bash "$DERIVE_SH" --index 0 --count 3 | awk '{print $3}' | tr '\n' ' ')"
  want="$(printf '%s' "$sig" | "$BUN" -e "import { rootFromSignature, deriveMaster } from '$SDK/derive'; const s = (await new Response(Bun.stdin.stream()).text()).trim(); const r = rootFromSignature(s as any); console.log([0,1,2].map(i => deriveMaster(r, i).address).join(' '))")"
  [ "$got" = "$want " ] || fail "signature $k: derive.sh '$got' vs sdk '$want'"
  k=$((k + 1))
done
ok "20 signatures x indexes 0-2: derive.sh == sdk deriveMaster (60 addresses)"
pk="0x$(openssl rand -hex 32)"   # throwaway test key, this test only
msg="$("$BUN" -e "import { DERIVE_MESSAGE } from '$SDK/derive'; import { brand } from '$SDK/brands/active'; process.stdout.write(DERIVE_MESSAGE(brand.name))")"
c="$("$CAST" wallet sign --private-key "$pk" "$msg")"
v="$(printf '%s' "$pk" | "$BUN" -e "import { privateKeyToAccount } from '$X_DIR/../../../sdk/node_modules/viem/accounts/index'; import { DERIVE_MESSAGE } from '$SDK/derive'; import { brand } from '$SDK/brands/active'; const k = (await new Response(Bun.stdin.stream()).text()).trim(); console.log(await privateKeyToAccount(k as any).signMessage({ message: DERIVE_MESSAGE(brand.name) }))")"
[ "$c" = "$v" ] || fail "cast personal_sign differs from viem: $c vs $v"
ok "cast wallet sign == viem signMessage for the account message (same signature, same accounts)"
pass
