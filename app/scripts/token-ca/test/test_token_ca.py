#!/usr/bin/env python3
"""Tests of the launch-day token bot (app/scripts/token-ca/token_ca.py, sbin/subrosa-token-ca, install.sh): a fake Bot API
(local HTTP server, which also serves the "live site" and the API health route), a local anvil with chain id 99901 and
mock ERC-20 tokens (no fork, no key: anvil's unlocked dev account), a throwaway backend git repo built from this
checkout's real files (its own hooks on: public guard and commit-msg), a throwaway signing key, the real
sync-public.py into a throwaway mirror, and stub wrappers for the release queue and systemctl. Nothing real is touched.
Ports come from 49500-49599. Skipped when anvil, forge, bun or git is missing.
  python3 -I app/scripts/token-ca/test/test_token_ca.py"""
import email.parser, email.policy, http.server, json, os, shutil, socket, subprocess, sys, tempfile, threading, time, unittest, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
TCA = os.path.dirname(HERE)
BACKEND = os.path.dirname(os.path.dirname(os.path.dirname(TCA)))
TL = os.path.join(TCA, "token_ca.py")
WRAP = os.path.join(TCA, "sbin", "subrosa-token-ca")
FOUNDRY = os.path.join(os.path.expanduser("~"), ".foundry", "bin")
BUN = shutil.which("bun") or "/opt/homebrew/bin/bun"
TOKEN = "123456789:TEST-token-for-the-fake-bot-api-only-x"
CHAT = -1001234567890
ADMIN, MEMBER = 111, 222
SYM = "TKNQ"  # a stand-in ticker: the real one is on the public guard's denylist and lives only in the server settings
SUPPLY = 10 ** 27
CID = 99901
OPS_PAYEE = "0x628C5070Fa2BCe791f0BFB2778981bf4a72A2F0E"  # contracts/script/config/99901.json payees.ops
COPY = ["app/deployments/31337.json", "contracts/script/config/99901.json", "site/src/data/token.ts", "README.md",
        "SECURITY.md", ".github/gitleaks.toml", "CHANGELOG.md", ".githooks/pre-commit", ".githooks/commit-msg",
        ".githooks/public-guard.sh", ".githooks/public-guard.denylist", "app/scripts/deploy/gen-contracts.ts",
        ".github/scripts/sync/sync-public.py", ".github/scripts/sync/public-manifest.json"]
FILES = ["app/deployments/99901.json", "contracts/script/config/99901.json", "app/src/generated/contracts.json",
         "web/src/generated/contracts.json", "site/src/data/token.ts", "README.md", "SECURITY.md", ".github/gitleaks.toml", "CHANGELOG.md"]
# the public tree's own ci-local.sh (the public gate runs the synced tip's copy): counts its runs, fails while $SBX/gate-fail
# exists, and refuses to pass when CI_LOCAL_SKIP reached it
FAKE_CI_LOCAL = """#!/bin/bash
echo run >> "$SBX/gate-runs"
[ -z "${CI_LOCAL_SKIP:-}" ] || { echo "CI_LOCAL_SKIP reached the gate"; exit 3; }
if [ -e "$SBX/gate-fail" ]; then echo "passed: forge"; echo "failed: slither gitleaks"; exit 1; fi
echo "passed: forge slither gitleaks"
echo "ci-local: all steps passed"
"""
MOCK_SOL = """// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;
contract MockToken {
    string public symbol;
    uint8 public decimals;
    uint256 public totalSupply;
    constructor(string memory s, uint8 d, uint256 t) { symbol = s; decimals = d; totalSupply = t; }
}
"""
STUB = """#!/bin/bash
echo "$(basename "$0") $*" >> "$SBX/calls.log"
case "$(basename "$0")" in
  subrosa-release-pause) touch "$SBX/home/PAUSE"; echo paused ;;
  subrosa-release-resume) rm -f "$SBX/home/PAUSE"; echo resumed ;;
  subrosa-publish-fix) git -C "$SBX/backend" merge -q --ff-only origin/main && echo published ;;
  subrosa-queue-rebased) echo "3 of 3 pending update(s) replayed onto private main" ;;
  subrosa-release-capped) echo "preflight 3/3" ;;
  systemctl) echo "restarted $2" ;;
esac
"""


def free_port():
    for p in range(49500, 49600):
        s = socket.socket()
        try:
            s.bind(("127.0.0.1", p))
            return p
        except OSError:
            continue
        finally:
            s.close()
    raise unittest.SkipTest("no free port in 49500-49599")


def sh(cmd, cwd=None, env=None, check=True, inp=None):
    r = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True, input=inp, timeout=600)
    if check and r.returncode:
        raise AssertionError(f"{cmd} -> {r.returncode}: {r.stdout}{r.stderr}")
    return r.returncode, r.stdout + r.stderr


class BotAPI(http.server.BaseHTTPRequestHandler):
    """The Bot API calls the code makes, GET /v1/health (the API) and GET / (the live site)."""
    state = None

    def log_message(self, *a):
        pass

    def reply(self, obj, ctype="application/json", code=200):
        b = obj if isinstance(obj, bytes) else json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        st = BotAPI.state
        if self.path.startswith("/v1/health"):
            st["health_hits"] += 1
            return self.reply({"ok": st["health"] == 200}, code=st["health"])
        try:
            card = open(os.path.join(st["repo"], "site/src/data/token.ts")).read()
        except OSError:
            card = ""
        self.reply(f"<!doctype html><html><body><footer>{card}</footer></body></html>".encode(), "text/html; charset=utf-8")

    def do_POST(self):
        st = BotAPI.state
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        msg = email.parser.BytesParser(policy=email.policy.default).parsebytes(
            b"Content-Type: " + self.headers.get("Content-Type", "").encode() + b"\r\n\r\n" + body)
        fields = {p.get_param("name", header="content-disposition"): p.get_content() for p in msg.iter_parts()} if msg.is_multipart() else {}
        parts = self.path.split("/")
        if len(parts) < 3 or parts[1] != f"bot{TOKEN}":
            return self.reply({"ok": False, "description": "Unauthorized"}, code=401)
        method = parts[2]
        if method == "getUpdates":
            off = int(fields.get("offset", 0) or 0)
            return self.reply({"ok": True, "result": [u for u in st["updates"] if u["update_id"] >= off]})
        if method == "getChatAdministrators":
            if str(fields.get("chat_id")) != str(CHAT):
                return self.reply({"ok": False, "description": "chat not found"})
            return self.reply({"ok": True, "result": [{"status": "creator", "user": {"id": ADMIN, "is_bot": False}},
                                                      {"status": "administrator", "user": {"id": 999, "is_bot": True}}]})
        if method == "sendMessage":
            st["sent"].append(fields)
            return self.reply({"ok": True, "result": {"message_id": 1000 + len(st["sent"])}})
        return self.reply({"ok": False, "description": "unknown method"})


TOOLS = all(os.access(p, os.X_OK) for p in (f"{FOUNDRY}/anvil", f"{FOUNDRY}/forge", f"{FOUNDRY}/cast", BUN)) and shutil.which("git")


@unittest.skipUnless(TOOLS, "needs anvil, forge, cast, bun and git")
class TokenCA(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="tca-")
        cls.port = free_port()
        cls.anvil = subprocess.Popen([f"{FOUNDRY}/anvil", "--chain-id", str(CID), "--port", str(cls.port), "--silent"],
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        cls.rpc_url = f"http://127.0.0.1:{cls.port}"
        for _ in range(120):
            try:
                cls.rpc("eth_chainId", [])
                break
            except Exception:  # noqa: BLE001
                time.sleep(0.25)
        else:
            cls.tearDownClass()
            raise unittest.SkipTest("anvil did not start")
        proj = os.path.join(cls.tmp, "mock")
        os.makedirs(f"{proj}/src")
        open(f"{proj}/src/MockToken.sol", "w").write(MOCK_SOL)
        sh([f"{FOUNDRY}/forge", "build", "--root", proj, "--contracts", "src", "-o", f"{proj}/out", "--offline"])
        cls.code = json.load(open(f"{proj}/out/MockToken.sol/MockToken.json"))["bytecode"]["object"]
        cls.sender = cls.rpc("eth_accounts", [])[0]
        cls.rpc("anvil_setNonce", [cls.sender, hex(500)])  # away from the 31337 record's addresses (nonces 0-11)
        cls.tok = {k: cls.deploy(*v) for k, v in {"good": (SYM, 18, SUPPLY), "good2": (SYM, 18, SUPPLY), "sym": ("TKNX", 18, SUPPLY),
                                                   "dec": (SYM, 6, SUPPLY), "sup": (SYM, 18, SUPPLY // 2)}.items()}
        BotAPI.state = {"updates": [], "sent": [], "repo": "", "health": 200, "health_hits": 0}
        hp = free_port()
        cls.http = http.server.ThreadingHTTPServer(("127.0.0.1", hp), BotAPI)
        threading.Thread(target=cls.http.serve_forever, daemon=True).start()
        cls.api = f"http://127.0.0.1:{hp}"

    @classmethod
    def tearDownClass(cls):
        cls.anvil.kill()
        cls.anvil.wait()
        if hasattr(cls, "http"):
            cls.http.shutdown()
            cls.http.server_close()
        shutil.rmtree(cls.tmp, ignore_errors=True)

    @classmethod
    def rpc(cls, method, params):
        req = urllib.request.Request(cls.rpc_url, data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
                                     headers={"Content-Type": "application/json"})
        d = json.load(urllib.request.urlopen(req, timeout=30))
        if "error" in d:
            raise RuntimeError(d["error"])
        return d["result"]

    @classmethod
    def deploy(cls, sym, dec, supply):
        args = sh([f"{FOUNDRY}/cast", "abi-encode", "f(string,uint8,uint256)", sym, str(dec), str(supply)])[1].strip()
        h = cls.rpc("eth_sendTransaction", [{"from": cls.sender, "data": "0x" + cls.code.removeprefix("0x") + args[2:], "gas": hex(3_000_000)}])
        for _ in range(50):
            r = cls.rpc("eth_getTransactionReceipt", [h])
            if r:
                return r["contractAddress"]
            time.sleep(0.1)
        raise AssertionError("no receipt")

    # ------------------------------------------------------------------ per test sandbox
    def setUp(self):
        self.d = d = tempfile.mkdtemp(prefix="sbx-", dir=self.tmp)
        self.repo, self.origin, self.tlhome = f"{d}/backend", f"{d}/origin.git", f"{d}/tl"
        self.spool, self.sbin = f"{d}/bot/spool/request.json", f"{d}/sbin"
        for p in (f"{d}/home", self.sbin, f"{d}/sync"):
            os.makedirs(p)
        key = f"{d}/key"
        sh(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "tl-test", "-f", key])
        open(f"{d}/allowed_signers", "w").write("tl@test.invalid " + open(key + ".pub").read())
        sh(["git", "init", "-q", "--bare", "-b", "main", self.origin])
        sh(["git", "init", "-q", "-b", "main", self.repo])
        for f in COPY:
            os.makedirs(os.path.dirname(f"{self.repo}/{f}"), exist_ok=True)
            shutil.copy2(f"{BACKEND}/{f}", f"{self.repo}/{f}")
        # the mainnet record exists by launch day (the contract deploy writes it); a stand-in with the same shape
        rec = json.load(open(f"{BACKEND}/app/deployments/31337.json"))
        rec["chainId"] = CID
        open(f"{self.repo}/app/deployments/99901.json", "w").write(json.dumps(rec, indent=2) + "\n")
        sh([BUN, "app/scripts/deploy/gen-contracts.ts"], cwd=self.repo)
        os.makedirs(f"{self.repo}/.github/scripts", exist_ok=True)
        open(f"{self.repo}/.github/scripts/ci-local.sh", "w").write(FAKE_CI_LOCAL)
        os.chmod(f"{self.repo}/.github/scripts/ci-local.sh", 0o755)
        for k, v in {"user.name": "tlauthor", "user.email": "tl@test.invalid", "gpg.format": "ssh", "user.signingkey": key,
                     "gpg.ssh.allowedSignersFile": f"{d}/allowed_signers", "commit.gpgsign": "false", "core.hooksPath": ".githooks"}.items():
            sh(["git", "-C", self.repo, "config", k, v])
        sh(["git", "-C", self.repo, "add", "-A"])
        sh(["git", "-C", self.repo, "commit", "-q", "-m", "base"])
        sh(["git", "-C", self.repo, "remote", "add", "origin", self.origin])
        sh(["git", "-C", self.repo, "push", "-q", "origin", "main"])
        sh(["git", "-C", self.repo, "fetch", "-q", "origin"])
        self.base = self.g("rev-parse", "main")
        # public side: mirror (written by sync-public.py) whose origin is the "public repo"
        self.public, self.mirror = f"{d}/public.git", f"{d}/mirror.git"
        sh(["git", "init", "-q", "--bare", "-b", "main", self.public])
        sh(["git", "init", "-q", "--bare", "-b", "main", self.mirror])
        sh(["git", "-C", self.mirror, "remote", "add", "origin", self.public])
        open(f"{self.public}/hooks/post-receive", "w").write(f'#!/bin/sh\ncat >> "{d}/public-pushes"\n')
        os.chmod(f"{self.public}/hooks/post-receive", 0o755)
        open(f"{d}/sync/forbidden.txt", "w").write("zzqqprivateword\n")
        self.sync_state = f"{d}/sync/public-state.json"
        open(f"{d}/public-sync.env", "w").write("\n".join([
            "SYNC_PUBLIC_NAME=Subrosa Test", "SYNC_PUBLIC_EMAIL=public@test.invalid", f"SYNC_SIGNING_KEY={key}",
            f"SYNC_MIRROR={self.mirror}", f"SYNC_STATE={self.sync_state}", f"SYNC_FORBIDDEN_FILE={d}/sync/forbidden.txt",
            f"SYNC_SCRUB_FILE={d}/sync/none.json", "NOT_A_SYNC_KEY=ignored"]) + "\n")
        self.appenv = f"{d}/relayer.env"
        open(self.appenv, "w").write("RELAYER_PORT=8788\nSECRET_SAMPLE=do-not-print-me\nSUBROSA_TOKEN_ADDRESS=\nCHAIN_ID=99901\n")
        os.chmod(self.appenv, 0o640)
        for n in ("systemctl", "subrosa-release-pause", "subrosa-release-resume", "subrosa-publish-fix", "subrosa-queue-rebased",
                  "subrosa-release-capped"):
            open(f"{d}/stub-{n}", "w").write(STUB)
            os.chmod(f"{d}/stub-{n}", 0o755)
        self.settings = {"chainId": CID, "chainName": "Elysium", "rpcUrl": self.rpc_url, "symbol": SYM, "decimals": 18,
                         "totalSupply": str(SUPPLY), "explorerAddressUrl": "https://elysium.kinetiq.xyz/address/", "ownAddresses": [],
                         "repoDir": self.repo, "releaseUser": os.environ.get("USER", "nobody"), "releaseHomeDir": f"{d}/home",
                         "allowFile": f"{d}/ALLOW_REAL_DEPLOY", "signingKey": None, "workDir": f"{d}/work", "siteUrl": self.api + "/",
                         "sync": {"envFile": f"{d}/public-sync.env", "pushRemote": "origin"}, "publicGateDir": f"{d}/public-gate",
                         "apiEnv": {"file": self.appenv, "key": "SUBROSA_TOKEN_ADDRESS", "laterFiles": [f"{d}/later.env"],
                                    "unit": "subrosa-relayer.service", "healthUrl": self.api + "/v1/health"}}
        self.write_settings()
        self.secrets = f"{d}/release.env"
        open(self.secrets, "w").write(f"TELEGRAM_BOT_TOKEN={TOKEN}\nTELEGRAM_CHAT_ID={CHAT}\nOTHER_SECRET=x\n")
        self.listen_env = f"{d}/listen.env"
        open(self.listen_env, "w").write(f"TELEGRAM_BOT_TOKEN={TOKEN}\nTELEGRAM_CHAT_ID={CHAT}\n")
        os.makedirs(f"{d}/lib")
        shutil.copy(TL, f"{d}/lib/token_ca.py")
        self.env = {"PATH": os.environ["PATH"], "HOME": os.environ.get("HOME", d), "SBX": d, "TL_SETTINGS": f"{d}/settings.json",
                    "TL_HOME": self.tlhome, "TL_SPOOL": self.spool, "TL_LISTEN_STATE": f"{d}/bot/listen.json", "TL_SBIN": self.sbin,
                    "TG_API": self.api, "SECRETS_ENV": self.secrets, "TL_WAIT_SCALE": "0.01", "TL_LISTEN_ENV": self.listen_env,
                    "TL_ALLOW_NONROOT": "1", "SUBROSA_TOKEN_CA_LIB": f"{d}/lib", "TL_SYSTEMCTL": f"{d}/stub-systemctl",
                    "CI_LOCAL_SKIP": "slither"}  # the gate must drop it
        BotAPI.state.update({"updates": [], "sent": [], "repo": self.repo, "health": 200, "health_hits": 0})
        self.uid = 0

    def write_settings(self):
        open(f"{self.d}/settings.json", "w").write(json.dumps(self.settings, indent=2) + "\n")

    def arm_queue(self, allow):
        for n in ("subrosa-release-pause", "subrosa-release-resume", "subrosa-publish-fix", "subrosa-queue-rebased", "subrosa-release-capped"):
            shutil.copy2(f"{self.d}/stub-{n}", f"{self.sbin}/{n}")
        if allow:
            open(f"{self.d}/ALLOW_REAL_DEPLOY", "w").close()

    # ------------------------------------------------------------------ helpers
    def msg(self, text, sender=ADMIN, chat=CHAT, ctype="supergroup", is_bot=False, **extra):
        self.uid += 1
        m = {"message_id": 500 + self.uid, "date": int(time.time()), "chat": {"id": chat, "type": ctype},
             "from": {"id": sender, "is_bot": is_bot, "first_name": "x"}, "text": text}
        m.update(extra)
        BotAPI.state["updates"].append({"update_id": 9000 + self.uid, "message": m})

    def listen(self, expect=0):
        BotAPI.state["sent"].clear()
        code, out = sh([sys.executable, "-I", TL, "listen", "--once"], env=self.env, check=False)
        self.assertEqual(code, expect, out)
        return [s["text"] for s in BotAPI.state["sent"]], out

    def wrapper(self, cmd, env=None):
        BotAPI.state["sent"].clear()
        code, out = sh([WRAP, cmd], env=env or self.env, check=False)
        return code, out, [s["text"] for s in BotAPI.state["sent"]]

    def calls(self):
        try:
            return [l.split()[0].removeprefix("stub-") for l in open(f"{self.d}/calls.log").read().splitlines()]
        except OSError:
            return []

    def g(self, *a, cwd=None):
        return sh(["git", "-C", cwd or self.repo, *a])[1].strip()

    def count(self, name):
        try:
            return len(open(f"{self.d}/{name}").read().splitlines())
        except OSError:
            return 0

    def state(self):
        return json.load(open(f"{self.tlhome}/state.json"))

    def origin_main(self):
        return self.g("rev-parse", "main", cwd=self.origin)

    def assert_no_secret(self, *texts):
        for t in texts:
            self.assertNotIn(TOKEN.split(":")[1], t)
            self.assertNotIn("do-not-print-me", t)

    def spool_good(self, key="good"):
        self.msg(f"/token {self.tok[key]}")
        sent, out = self.listen()
        self.assertTrue(os.path.exists(self.spool), out + "\n".join(sent))
        self.assertIn("Checks passed", sent[0])
        return self.tok[key]

    # ------------------------------------------------------------------ tests
    def test_pass_unarmed(self):
        """H: an admin's /token runs every step once, unarmed: one signed commit with every file, the generated tables
        equal gen-contracts.ts, the public copy pushed, the API env key only, health 200, the live site shows it."""
        shutil.copyfile(self.appenv, self.appenv + ".orig")
        addr = self.spool_good()
        code, out, posts = self.wrapper("run")
        self.assertEqual(code, 0, out + "\n".join(posts))
        all_text = "\n".join(posts)
        self.assert_no_secret(out, all_text, open(f"{self.tlhome}/state.json").read())
        st = self.state()
        self.assertEqual(st["address"], addr)
        self.assertEqual(st["mode"], "unarmed")
        self.assertEqual(st["done"], ["pause", "commit", "push", "follow", "public", "apienv", "resume", "live", "about"])
        self.assertTrue(st.get("finishedAt"))
        self.assertFalse(os.path.exists(self.spool))
        head = self.origin_main()
        self.assertEqual(head, st["commit"])
        self.assertEqual(self.g("rev-list", "--count", f"{self.base}..{head}"), "1", "one commit")
        self.assertEqual(self.g("log", "-1", "--format=%G?", head), "G", "signed by the (throwaway) key")
        self.assertEqual(sorted(self.g("diff", "--name-only", self.base, head).split()), sorted(FILES))
        diff = self.g("diff", self.base, head)
        self.assertNotIn(SYM, diff, "the ticker never reaches the committed text")
        self.assertNotIn(SYM, self.g("log", "-1", "--format=%B", head))
        rec = json.loads(self.g("show", f"{head}:app/deployments/99901.json"))
        self.assertEqual(rec["token"], addr)
        self.assertNotIn(addr, rec["addresses"].values(), "check-deploy's codehash loop never sees the token")
        self.assertEqual(json.loads(self.g("show", f"{head}:contracts/script/config/99901.json"))["token"], addr)
        sh([BUN, "app/scripts/deploy/gen-contracts.ts", "--check"], cwd=self.repo)  # repo main followed: copies == the TS render
        self.assertEqual(json.loads(self.g("show", f"{head}:web/src/generated/contracts.json"))["99901"]["token"], addr)
        self.assertIn(f'tokenAddress: string | null = "{addr}"', self.g("show", f"{head}:site/src/data/token.ts"))
        self.assertIn(f"https://elysium.kinetiq.xyz/address/{addr}", self.g("show", f"{head}:README.md").split("\n")[2])
        import tomllib
        gl = tomllib.loads(self.g("show", f"{head}:.github/gitleaks.toml"))
        self.assertIn(f"^{addr}$", gl["allowlists"][0]["regexes"])
        self.assertIn(addr, self.g("show", f"{head}:SECURITY.md"))
        self.assertIn(addr, self.g("show", f"{head}:CHANGELOG.md"))
        env_now = open(self.appenv).read()
        self.assertEqual(env_now.replace(f"SUBROSA_TOKEN_ADDRESS={addr}", "SUBROSA_TOKEN_ADDRESS="), open(self.appenv + ".orig").read(), "only that key")
        self.assertEqual(len([f for f in os.listdir(self.d) if f.startswith("relayer.env.bak-")]), 1)
        self.assertEqual(self.calls(), ["systemctl"], "no release queue here: only the restart")
        pub = json.load(open(self.sync_state))["publicSha"]
        self.assertEqual(self.g("rev-parse", "main", cwd=self.public), pub, "the public repo got the copy")
        self.assertIn(addr, self.g("show", f"{pub}:README.md", cwd=self.public))
        self.assertEqual((self.count("gate-runs"), self.count("public-pushes")), (1, 1), "the public gate ran once, one push")
        self.assertIn("Live site", all_text)
        self.assertIn("About box", all_text)

    def test_pass_armed(self):
        """H: with the release runner armed the fix path runs (pause, publish-fix, rebase, preflight, resume), no sync."""
        self.arm_queue(allow=True)
        addr = self.spool_good()
        code, out, posts = self.wrapper("run")
        self.assertEqual(code, 0, out + "\n".join(posts))
        st = self.state()
        self.assertEqual(st["mode"], "armed")
        self.assertEqual(self.calls(), ["subrosa-release-pause", "subrosa-publish-fix", "subrosa-queue-rebased",
                                        "subrosa-release-capped", "systemctl", "subrosa-release-resume"])
        self.assertFalse(os.path.exists(self.sync_state), "publish-fix makes the public copy, not this pipeline")
        self.assertFalse(os.path.exists(os.path.join(self.d, "home", "PAUSE")), "resumed: this run paused it")
        self.assertIn(addr, open(f"{self.repo}/site/src/data/token.ts").read())
        # the pause is announced to the team with its reason (crypto-telegram-ops: owner pauses announced first)
        with open(f"{self.d}/calls.log") as f:
            self.assertEqual(f.read().splitlines()[0].split(None, 1)[1:], ["the token address"])

    def test_release_state_dir_matches_the_runner(self):
        """The pause check reads the runner's PAUSE file where release.py keeps it (its STATE_DIR), or a queue the
        owner paused looks running and the pipeline would resume it."""
        import importlib.util
        spec = importlib.util.spec_from_file_location("release", os.path.join(BACKEND, "app/scripts/release/release.py"))
        rel = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(rel)
        with open(os.path.join(TCA, "settings.example.json")) as f:
            self.assertEqual(json.load(f)["releaseHomeDir"], rel.DEFAULTS["STATE_DIR"])
        self.assertIn(f'S("releaseHomeDir", "{rel.DEFAULTS["STATE_DIR"]}")', open(TL).read())

    def test_ignored_senders(self):
        """H: a member, a DM, another chat, a bot, and a fake anonymous admin are ignored silently; a real anonymous admin counts."""
        a = self.tok["good"]
        self.msg(f"/token {a}", sender=MEMBER)
        self.msg(f"/token {a}", ctype="private", chat=ADMIN)
        self.msg(f"/token {a}", chat=-100999)
        self.msg(f"/token {a}", sender=999, is_bot=True)
        self.msg(f"/token {a}", sender=1087968824, sender_chat={"id": -100999})
        self.msg("hello 0x and nothing else")
        sent, out = self.listen()
        self.assertEqual(sent, [])
        self.assertFalse(os.path.exists(self.spool))
        self.msg(a, sender=1087968824, sender_chat={"id": CHAT})  # a bare address, as the group
        sent, out = self.listen()
        self.assertTrue(os.path.exists(self.spool), out)

    def test_refused_addresses(self):
        """H: bad address, zero, no code, wrong symbol, decimals, supply and our own address: a plain reply, nothing spooled."""
        cases = [("/token 0x1234", "Reply to this message"), ("/token 0x" + "0" * 40, "zero address"),
                 ("/token 0x" + "ab" * 20, "no contract"), (f"/token {self.tok['sym']}", "its symbol is 'TKNX'"),
                 (f"/token@subrosa_bot {self.tok['dec']}", "decimals are 6, not 18"), (f"/token {self.tok['sup']}", "total supply"),
                 (f"/token {OPS_PAYEE}", "one of Subrosa's own addresses")]
        for text, want in cases:
            self.msg(text)
            sent, out = self.listen()
            self.assertEqual(len(sent), 1, (text, out))
            self.assertIn(want, sent[0], text)
            self.assertFalse(os.path.exists(self.spool), text)
        self.assertFalse(os.path.exists(f"{self.tlhome}/state.json"))

    def test_second_token_refused(self):
        """H: it runs once: a second /token is refused by the listener and, spooled by hand, by the root run."""
        first = self.spool_good()
        self.assertEqual(self.wrapper("run")[0], 0)
        head = self.origin_main()
        for key in ("good2", "good"):
            self.msg(f"/token {self.tok[key]}")
            sent, _ = self.listen()
            self.assertIn("already accepted", sent[0])
            self.assertFalse(os.path.exists(self.spool))
        os.makedirs(os.path.dirname(self.spool), exist_ok=True)
        json.dump({"address": self.tok["good2"], "chat_id": str(CHAT), "message_id": 1, "from_id": ADMIN}, open(self.spool, "w"))
        code, out, posts = self.wrapper("run")
        self.assertEqual(code, 1)
        self.assertIn("already accepted", posts[0])
        self.assertEqual(self.state()["address"], first)
        self.assertEqual(self.origin_main(), head)

    def test_tampered_spool(self):
        """H: root re-checks everything: a spool with a member, another chat, a wrong token, junk or a symlink does nothing."""
        good = {"address": self.tok["good"], "chat_id": str(CHAT), "message_id": 7, "from_id": ADMIN}
        bad = [dict(good, from_id=MEMBER), dict(good, chat_id="-100999"), dict(good, address=self.tok["sup"]),
               dict(good, address="0xnope"), dict(good, from_id=True), "not json", ["a list"]]
        os.makedirs(os.path.dirname(self.spool), exist_ok=True)
        for b in bad + ["symlink"]:
            if b == "symlink":
                open(f"{self.d}/target.json", "w").write(json.dumps(good))
                os.symlink(f"{self.d}/target.json", self.spool)
            else:
                open(self.spool, "w").write(b if isinstance(b, str) else json.dumps(b))
            code, out, posts = self.wrapper("run")
            self.assertEqual(code, 1, (b, out))
            self.assertFalse(os.path.exists(f"{self.tlhome}/state.json"), b)
            self.assertEqual(self.origin_main(), self.base, b)
            if os.path.lexists(self.spool):
                os.unlink(self.spool)
        self.assertEqual(self.calls(), [])

    def test_reset_root_only_and_archives(self):
        """H: reset is root only (and never through sudo); it archives the state and the next address is accepted."""
        self.spool_good()
        self.assertEqual(self.wrapper("run")[0], 0)
        env = dict(self.env)
        env.pop("TL_ALLOW_NONROOT")
        code, out, _ = self.wrapper("reset", env=env)
        self.assertNotEqual(code, 0)
        self.assertIn("must run as root", out)
        code, out = sh([sys.executable, "-I", TL, "reset"], env=dict(self.env, SUDO_UID="501"), check=False)
        self.assertNotEqual(code, 0)
        self.assertIn("root only", out)
        self.assertTrue(os.path.exists(f"{self.tlhome}/state.json"))
        code, out, _ = self.wrapper("reset")
        self.assertEqual(code, 0, out)
        self.assertFalse(os.path.exists(f"{self.tlhome}/state.json"))
        arch = [f for f in os.listdir(self.tlhome) if f.startswith("state.json.reset-")]
        self.assertEqual(len(arch), 1)
        self.assertEqual(json.load(open(f"{self.tlhome}/{arch[0]}"))["address"], self.tok["good"])
        self.spool_good("good2")

    def test_failed_step_then_resume(self):
        """H: a failed step stops the rest and says so; resume continues without repeating finished steps."""
        BotAPI.state["health"] = 503
        self.spool_good()
        code, out, posts = self.wrapper("run")
        self.assertEqual(code, 1)
        self.assertIn("'apienv' FAILED", "\n".join(posts))
        st = self.state()
        self.assertEqual(st["failed"]["step"], "apienv")
        self.assertNotIn("live", st["done"])
        head = self.origin_main()
        BotAPI.state["health"] = 200
        code, out, posts = self.wrapper("resume")
        self.assertEqual(code, 0, out + "\n".join(posts))
        self.assertEqual(self.origin_main(), head, "the commit is not made again")
        self.assertEqual(self.state()["done"][-3:], ["resume", "live", "about"])
        self.assertEqual(self.wrapper("resume")[1].strip().splitlines()[-1], "already finished")

    def test_public_gate_failure_blocks_the_push(self):
        """H (crypto-public-ci-green#2): the synced tip's ci-local.sh fails -> nothing is pushed to the public repo, the
        group is told which steps failed; after the fix, resume gates the same tip again and pushes it once."""
        open(f"{self.d}/gate-fail", "w").close()
        self.spool_good()
        code, out, posts = self.wrapper("run")
        self.assertEqual(code, 1, out)
        text = "\n".join(posts)
        self.assertIn("'public' FAILED", text)
        self.assertIn("slither gitleaks", text)
        self.assertIn("nothing was pushed", text)
        st = self.state()
        self.assertEqual(st["failed"]["step"], "public")
        self.assertNotIn("apienv", st["done"])
        self.assertEqual((self.count("gate-runs"), self.count("public-pushes")), (1, 0))
        self.assertNotEqual(sh(["git", "-C", self.public, "rev-parse", "-q", "--verify", "refs/heads/main"], check=False)[0], 0,
                            "the public repo has no main")
        os.remove(f"{self.d}/gate-fail")
        code, out, posts = self.wrapper("resume")
        self.assertEqual(code, 0, out + "\n".join(posts))
        pub = json.load(open(self.sync_state))["publicSha"]
        self.assertEqual(self.g("rev-parse", "main", cwd=self.public), pub)
        self.assertEqual((self.count("gate-runs"), self.count("public-pushes")), (2, 1))

    def test_later_env_file_refused(self):
        """H: the API key set again in a file read later: refused, nothing changed."""
        open(f"{self.d}/later.env", "w").write("SUBROSA_TOKEN_ADDRESS=0xdead\n")
        before = open(self.appenv).read()
        self.spool_good()
        code, out, posts = self.wrapper("run")
        self.assertEqual(code, 1)
        self.assertIn("also sets SUBROSA_TOKEN_ADDRESS", "\n".join(posts))
        self.assertEqual(open(self.appenv).read(), before)

    def test_settings_required(self):
        """H: decimals and totalSupply are required: with either unset nothing runs (listener, check, run)."""
        for k in ("decimals", "totalSupply", "symbol"):
            self.settings[k] = None
            self.write_settings()
            code, out = sh([sys.executable, "-I", TL, "check-settings"], env=self.env, check=False)
            self.assertEqual(code, 1)
            self.assertIn(f"{k} is not set", out)
            self.msg(f"/token {self.tok['good']}")
            sent, out = self.listen(expect=78)  # a refused configuration: the unit stays stopped
            self.assertEqual(sent, [])
            code, out, _ = self.wrapper("run")
            self.assertEqual(code, 1)
            self.settings[k] = 18 if k == "decimals" else (str(SUPPLY) if k == "totalSupply" else SYM)
        self.write_settings()
        code, out = sh([sys.executable, "-I", TL, "check-settings"], env=self.env, check=False)
        self.assertEqual(code, 0, out)
        example = json.load(open(os.path.join(TCA, "settings.example.json")))
        self.assertEqual((example["decimals"], example["totalSupply"], example["chainId"]), (None, None, CID))

    def test_listen_exit_codes(self):
        """H: the listener exits 78 on a refused configuration (stays stopped) and 1 on a crash (systemd restarts it)."""
        env = dict(self.env, TL_LISTEN_ENV=f"{self.d}/no-such-credential.env")
        code, out = sh([sys.executable, "-I", TL, "listen", "--once"], env=env, check=False)
        self.assertEqual(code, 78, out)
        self.assertIn("refused", out)
        open(self.listen_env + ".half", "w").write(f"TELEGRAM_BOT_TOKEN={TOKEN}\n")
        code, out = sh([sys.executable, "-I", TL, "listen", "--once"], env=dict(self.env, TL_LISTEN_ENV=self.listen_env + ".half"), check=False)
        self.assertEqual(code, 78, out)
        self.assert_no_secret(out)
        # a crash: the listen state is not an object (st.get raises): exit 1, not 78, and no token in the log
        os.makedirs(os.path.dirname(self.env["TL_LISTEN_STATE"]), exist_ok=True)
        open(self.env["TL_LISTEN_STATE"], "w").write("[1]\n")
        code, out = sh([sys.executable, "-I", TL, "listen", "--once"], env=self.env, check=False)
        self.assertEqual(code, 1, out)
        self.assertIn("listen crashed", out)
        self.assert_no_secret(out)
        os.unlink(self.env["TL_LISTEN_STATE"])
        self.listen(expect=0)
        unit = open(os.path.join(os.path.dirname(TL), "systemd", "subrosa-token-listen.service")).read()
        self.assertRegex(unit, r"(?m)^Restart=on-failure$")
        self.assertRegex(unit, r"(?m)^RestartPreventExitStatus=78$")

    def test_install_into_tree(self):
        """H: install.sh puts the files in place, the listener credential holds only the two Telegram lines (0600), and
        --enable is refused while the settings are incomplete."""
        root = f"{self.d}/root"
        os.makedirs(f"{root}/etc/subrosa")
        shutil.copy(self.secrets, f"{root}/etc/subrosa/release.env")
        env = dict(self.env, TL_ROOT=root, SYSTEMCTL=f"{self.d}/stub-systemctl")
        sh(["bash", os.path.join(TCA, "install.sh")], env=env)
        cred = f"{root}/etc/subrosa/token-listen.env"
        self.assertEqual(oct(os.stat(cred).st_mode & 0o777), "0o600")
        self.assertEqual(open(cred).read(), f"TELEGRAM_BOT_TOKEN={TOKEN}\nTELEGRAM_CHAT_ID={CHAT}\n")
        for f in ("usr/local/lib/subrosa-release/token_ca.py", "usr/local/sbin/subrosa-token-ca", "etc/systemd/system/subrosa-token-ca.path",
                  "etc/systemd/system/subrosa-token-ca.service", "etc/systemd/system/subrosa-token-listen.service", "etc/subrosa/token-ca.json"):
            self.assertTrue(os.path.exists(f"{root}/{f}"), f)
        code, out = sh(["bash", os.path.join(TCA, "install.sh"), "--enable"], env=env, check=False)
        self.assertNotEqual(code, 0)
        self.assertIn("settings incomplete", out)
        self.assertEqual(self.calls(), [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
