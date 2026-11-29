// Keeper container (W1.5 intent signer, D47): holds only the keeper key (ENCLAVE_KEY_ROLE=keeper). W1 submits no
// intents: it derives the key, prints its public address and idles, so the key exists apart from the trading and
// reporter containers from day one.
import { processEnv } from "../config";
import { bindKeyRole, keyRole } from "../enclave/keyroles";
import { DstackSealer } from "../enclave/sealer";
import { keeperSigner } from "../enclave/vault";

const env = processEnv();
const sealer = bindKeyRole(new DstackSealer(env.ENCLAVE_DATA_DIR ?? "/data"), keyRole(env.ENCLAVE_KEY_ROLE));
keeperSigner(sealer).then((k) => {
  console.log(`keeper up address=${k.address}`);
  setInterval(() => {}, 1 << 30);
}).catch((e) => { console.error(`refusing to start: ${e instanceof Error ? e.message : "startup error"}`); process.exit(1); });
