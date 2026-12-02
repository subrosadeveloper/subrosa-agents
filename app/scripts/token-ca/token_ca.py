#!/usr/bin/env python3
"""Launch day token address: a team-group admin sends the token's contract address to the release bot and every
off-chain step runs once. The team deploys the token itself; nothing here deploys, sends or signs on chain.

Two halves, two users (privilege separation):
  token_ca.py listen    the LISTENER (system user subrosa-tokenbot, subrosa-token-listen.service). Long-polls
                        getUpdates for the team group only. Accepts "/token 0x...", "/token@bot 0x..." or a bare 0x
                        address (also as a reply to the bot; "/token" alone gets a force_reply prompt) from a CURRENT
                        admin of the group (getChatAdministrators, read live). Everyone else, other chats, DMs and bots
                        are ignored silently. Runs the read-only chain checks, replies with the plain reason on a
                        failure, and on a pass writes ONE request to its spool file.
                        The same listener (Telegram allows one getUpdates consumer per token) answers anyone in the team
                        group: /help, /status (the release runner running, paused or not armed, released N of M, next,
                        held) and /roadmap (the roadmap link and the next 3 updates in UTC, Moscow and New York). It
                        reads the runner's own files read-only (settings releaseHomeDir, releaseArmedFlag) and sets the
                        bot's command menu for the team group (setMyCommands) when it starts.
  token_ca.py run       the PIPELINE (root, subrosa-token-ca.service, started by subrosa-token-ca.path when the spool
                        file appears, through /usr/local/sbin/subrosa-token-ca). Treats the spool as untrusted: checks
                        the chat, the sender (admins read again), the address and every chain check itself, records the
                        accepted address (runs once), then the steps below.
  token_ca.py resume    root: continue after a failed step (finished steps are not repeated)
  token_ca.py status    what was accepted and which steps are done
  token_ca.py reset     root only: archive the state so a new address can be accepted
  token_ca.py check <0x address>   the read-only chain checks alone
  token_ca.py check-settings       exit 0 only when the settings file is complete

Settings (/etc/subrosa/token-ca.json, root-owned, no secrets; example next to this file): chain id, RPC, the expected
symbol, decimals and total supply. decimals and totalSupply are REQUIRED and start empty: every command except status
and reset refuses to run until the team fills them in.

Pipeline steps (each posted to the team group in plain words; state in $TL_HOME/state.json):
  pause      the release queue's pause wrapper, only when one is installed (remembers whether it was paused already)
  commit     in a scratch worktree of the runner's backend checkout, as the release user, ONE signed commit with the
             address in: the deployment record (top-level "token" in app/deployments/<chain>.json), the deploy
             config (contracts/script/config/<chain>.json), the generated address tables of the app and the web app
             (what app/scripts/deploy/gen-contracts.ts writes; the SDK reads the record itself), the landing site's token
             line (site/src/data/token.ts), README top line, SECURITY.md, the gitleaks allowlist and CHANGELOG.md
  push       git push origin <commit>:refs/heads/main (plain fast-forward)
  armed (the release runner's ALLOW file and its publish-fix wrapper exist): publish-fix, queue-rebased, preflight
  not armed: local main follows (fast-forward), public copy (.github/scripts/sync/sync-public.py, then the copied tree's
             own .github/scripts/ci-local.sh runs on that exact commit; only when every step passed is the mirror pushed)
  apienv     <key>=<address> in the API's env file (that key only, .bak-<ts> first, never printed; refused when a file
             read after it also sets the key), restart that one service, then its health route must answer 200
  resume     the release queue's resume wrapper, only when this pipeline paused the queue
  live       the live site shows the address (skipped with a note when no siteUrl is set)
  about      the public repo About box and any on-chain step: NOT automatic, posted as text for the owner
The bot token is read from a file and handed to curl in a config on stdin: never argv, never printed, never logged.
The committed text never names the ticker (it is on the public guard's denylist): it says "the Subrosa token"."""
import fcntl, json, os, re, shutil, subprocess, sys, time

E = os.environ.get
ADDR_RE = re.compile(r"0x[0-9a-fA-F]{40}")
CMD_RE = re.compile(r"^\s*(?:/token(?:@[A-Za-z0-9_]{1,64})?\s+)?(0x[0-9a-fA-F]{40})\s*$")
ASK_RE = re.compile(r"^\s*/token(?:@[A-Za-z0-9_]{1,64})?(?:\s.*)?$", re.S)
ANON_ADMIN_BOT = 1087968824  # GroupAnonymousBot: "from" of a message an admin sends as the group itself
TOKEN_RE = re.compile(r"bot[0-9]{3,}:[A-Za-z0-9_-]{20,}")
STEPS_ARMED = ["pause", "commit", "push", "publishfix", "rebase", "preflight", "apienv", "resume", "live", "about"]
STEPS_UNARMED = ["pause", "commit", "push", "follow", "public", "apienv", "resume", "live", "about"]
OLD_CARD = "export const tokenAddress: string | null = null;"
SECURITY_ANCHOR = "## What each key can and cannot do"


def cfg():
    return {
        "settings": E("TL_SETTINGS", "/etc/subrosa/token-ca.json"),
        "home": E("TL_HOME", "/var/lib/subrosa-token-ca"),
        "spool": E("TL_SPOOL", "/var/lib/subrosa/token-listen/spool/request.json"),
        "listen_state": E("TL_LISTEN_STATE", "/var/lib/subrosa/token-listen/listen.json"),
        "sbin": E("TL_SBIN", "/usr/local/sbin"),
        "tg_api": E("TG_API", "https://api.telegram.org").rstrip("/"),
        "secrets": E("SECRETS_ENV", "/etc/subrosa/release.env"),
        "systemctl": E("TL_SYSTEMCTL", "systemctl"),
        "wait_s": float(E("TL_WAIT_SCALE", "1")),
    }


C = cfg()
_S = None
# the listener's exits, read by subrosa-token-listen.service: a refused configuration (settings or credential) exits
# EX_CONFIG and stays stopped (RestartPreventExitStatus=78); a crash exits 1 and systemd restarts it (Restart=on-failure)
EX_CONFIG = 78


# ---------------------------------------------------------------- settings
def settings_problem(s):
    """None when the settings are complete, else one plain reason."""
    if not isinstance(s, dict):
        return f"{C['settings']} is missing or not a JSON object"
    if not isinstance(s.get("chainId"), int) or s["chainId"] <= 0:
        return "settings: chainId must be a whole number"
    if not isinstance(s.get("rpcUrl"), str) or not s["rpcUrl"].startswith(("https://", "http://127.0.0.1", "http://localhost")):
        return "settings: rpcUrl must be an https URL"
    if not isinstance(s.get("symbol"), str) or not re.fullmatch(r"[A-Za-z0-9]{1,16}", s["symbol"]):
        return "settings: symbol is not set (the expected ticker, without $)"
    if not isinstance(s.get("decimals"), int) or isinstance(s.get("decimals"), bool) or not 0 <= s["decimals"] <= 36:
        return "settings: decimals is not set (REQUIRED: a whole number, e.g. 18)"
    ts = s.get("totalSupply")
    if not isinstance(ts, str) or not re.fullmatch(r"[1-9][0-9]{0,77}", ts):
        return "settings: totalSupply is not set (REQUIRED: the exact supply in base units as a string of digits)"
    if not isinstance(s.get("repoDir"), str) or not s["repoDir"]:
        return "settings: repoDir is not set"
    for k in ("ownAddresses",):
        if not all(isinstance(a, str) and ADDR_RE.fullmatch(a) for a in s.get(k) or []):
            return f"settings: {k} holds something that is not an address"
    return None


def settings():
    global _S
    if _S is None:
        _S = load(C["settings"])
    return _S


def S(key, default=None):
    v = (settings() or {}).get(key)
    return default if v is None else v


def need_settings():
    why = settings_problem(settings())
    if why:
        sys.exit(f"token-ca: {why}. Nothing was done.")


def ticker():
    return "$" + S("symbol", "?")


def human_supply():
    ts, d = int(S("totalSupply", "0")), int(S("decimals", 0))
    whole, frac = divmod(ts, 10 ** d) if d else (ts, 0)
    return f"{whole:,}" + (f".{str(frac).rjust(d, '0').rstrip('0')}" if frac else "")


# ---------------------------------------------------------------- small helpers
def scrub(s):
    return TOKEN_RE.sub("bot<hidden>", str(s))


def log(msg):
    print(f"[token-ca {time.strftime('%H:%M:%S', time.gmtime())}] {scrub(msg)}", flush=True)


def read_env(path, names=None):
    out = {}
    try:
        for line in open(path):
            line = line.strip()
            if "=" in line and not line.startswith("#"):
                k, v = line.split("=", 1)
                if names is None or k in names:
                    out[k] = v.strip().strip("'\"")
    except OSError:
        pass
    return out


def load(path, default=None):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def save(path, obj, mode=0o644):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp.{os.getpid()}"
    with open(tmp, "w") as f:
        json.dump(obj, f, indent=2, sort_keys=True)
        f.write("\n")
    os.chmod(tmp, mode)
    os.replace(tmp, path)


# ---------------------------------------------------------------- Telegram
class Bot:
    def __init__(self, token, chat):
        self.token, self.chat, self.username = token, str(chat), None

    def call(self, method, fields, timeout=30):
        """One Bot API call: the URL with the token goes to curl in a config on stdin; fields as --form-string."""
        cfgtxt = f'url = "{C["tg_api"]}/bot{self.token}/{method}"\n'
        args = []
        for k, v in fields.items():
            args += ["--form-string", f"{k}={v}"]
        try:
            r = subprocess.run(["curl", "-sS", "-m", str(int(timeout)), "-K", "-"] + args, input=cfgtxt,
                               capture_output=True, text=True, timeout=timeout + 15)
        except subprocess.TimeoutExpired:
            return {"ok": False, "description": "timeout"}
        try:
            return json.loads(r.stdout)
        except ValueError:
            return {"ok": False, "description": "no JSON answer (" + scrub(r.stderr.strip())[-120:] + ")"}

    def say(self, text, reply_to=None, markup=None):
        f = {"chat_id": self.chat, "text": text[:3800], "disable_web_page_preview": "true"}
        if markup:
            f["reply_markup"] = json.dumps(markup)
        if reply_to:
            f["reply_parameters"] = json.dumps({"message_id": int(reply_to), "allow_sending_without_reply": True})
        d = self.call("sendMessage", f)
        if not d.get("ok"):
            log(f"sendMessage failed: {str(d.get('description', ''))[:120]}")
        return d.get("ok", False)

    def admins(self):
        """Current human admins of the team group (user ids), read live. None when Telegram did not answer."""
        d = self.call("getChatAdministrators", {"chat_id": self.chat})
        if not d.get("ok"):
            return None
        return {m["user"]["id"] for m in d.get("result", []) if not m.get("user", {}).get("is_bot")}


def sender_is_admin(bot, msg):
    frm = msg.get("from") or {}
    sc = msg.get("sender_chat") or {}
    if frm.get("id") == ANON_ADMIN_BOT and str(sc.get("id")) == bot.chat:
        return True  # an admin posting anonymously as the group: only admins can
    if frm.get("is_bot") or not isinstance(frm.get("id"), int) or isinstance(frm.get("id"), bool):
        return False
    a = bot.admins()
    return bool(a) and frm["id"] in a


# ---------------------------------------------------------------- chain checks (read-only JSON-RPC)
def rpc(method, params):
    import urllib.request
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(S("rpcUrl"), data=body, headers={"Content-Type": "application/json", "User-Agent": "subrosa-release/1"})
    with urllib.request.urlopen(req, timeout=20) as r:
        d = json.load(r)
    if "error" in d:
        raise RuntimeError(str(d["error"].get("message", d["error"]))[:120])
    return d["result"]


def eth_call(addr, sel):
    return rpc("eth_call", [{"to": addr, "data": sel}, "latest"])


def decode_string(h):
    b = bytes.fromhex(h[2:]) if h and h != "0x" else b""
    if len(b) >= 64:
        off = int.from_bytes(b[:32], "big")
        if off + 32 <= len(b):
            n = int.from_bytes(b[off:off + 32], "big")
            if off + 32 + n <= len(b):
                return b[off + 32:off + 32 + n].decode("utf-8", "replace")
    if len(b) == 32:  # old tokens return bytes32
        return b.rstrip(b"\0").decode("utf-8", "replace")
    return None


def _addresses_in(obj, out):
    if isinstance(obj, str):
        for a in ADDR_RE.findall(obj):
            out.add(a.lower())
    elif isinstance(obj, dict):
        for k, v in obj.items():
            _addresses_in(k, out)
            _addresses_in(v, out)
    elif isinstance(obj, list):
        for v in obj:
            _addresses_in(v, out)


def known_addresses():
    """Subrosa's own addresses (the token must not be one of them): every address in the deployment record and the
    deploy config of the chain (Safe, signers, payees, contracts), plus settings ownAddresses (team wallets)."""
    out = set()
    cid = S("chainId")
    for rel in S("ownAddressFiles", [f"app/deployments/{cid}.json", f"contracts/script/config/{cid}.json"]):
        d = load(os.path.join(S("repoDir", "/nonexistent"), rel))
        if d is not None:
            _addresses_in(d, out)
    _addresses_in(S("ownAddresses", []), out)
    out.discard("0x" + "0" * 40)
    return out


def chain_checks(addr):
    """None when the address passes every check, else one plain reason. Read-only."""
    want_cid, want_sym, want_dec, want_ts = S("chainId"), S("symbol"), S("decimals"), int(S("totalSupply"))
    name = S("chainName", "Elysium")
    if not ADDR_RE.fullmatch(addr or ""):
        return "that is not a 0x address with 40 hex characters"
    if int(addr, 16) == 0:
        return "that is the zero address"
    if addr.lower() in known_addresses():
        return f"that is one of Subrosa's own addresses (a contract, the Safe, a signer or a payee), not the {ticker()} token"
    try:
        cid = int(rpc("eth_chainId", []), 16)
        if cid != want_cid:
            return f"the RPC answered chain {cid}, not {name} {want_cid}; nothing was checked"
        if rpc("eth_getCode", [addr, "latest"]) in ("0x", "0x0", ""):
            return f"there is no contract at {addr} on {name} (no code). Check the address and the chain"
        sym = decode_string(eth_call(addr, "0x95d89b41"))
        if sym != want_sym:
            return f"its symbol is {sym!r}, not {want_sym!r}" if sym is not None else f"it has no readable symbol(), so it is not the {ticker()} token"
        dec = eth_call(addr, "0x313ce567")
        if dec in ("0x", "") or int(dec, 16) != want_dec:
            return f"its decimals are {int(dec, 16) if dec not in ('0x', '') else 'unreadable'}, not {want_dec}"
        ts = eth_call(addr, "0x18160ddd")
        if ts in ("0x", "") or int(ts, 16) != want_ts:
            return (f"its total supply is {int(ts, 16)} base units, not {want_ts} ({human_supply()} tokens)"
                    if ts not in ("0x", "") else "its total supply is unreadable")
    except Exception as e:  # noqa: BLE001
        return f"the chain could not be read right now ({str(e)[:100]}); nothing was changed. Send the address again in a minute"
    return None


def facts_line():
    return f"contract on {S('chainName', 'Elysium')} {S('chainId')}, symbol {S('symbol')}, {S('decimals')} decimals, supply {human_supply()}"


# ---------------------------------------------------------------- team commands (same listener, same getUpdates)
# crypto-telegram-ops "Team bot with commands": anyone in the team group may ask /help, /status and /roadmap (only
# /token is admins only). Telegram allows ONE getUpdates consumer per bot token, so this listener answers them too.
# Read-only: the release runner's own files (release.py STATE_DIR: schedule.json, state.json, PAUSE) and its armed flag.
# Every time is UTC first, then the team's zone and the owner's (the same format as the runner's posts). The logs keep
# the message id and one word, never the text.
TEAM_RE = re.compile(r"^\s*/(help|status|roadmap)(?:@([A-Za-z0-9_]{1,64}))?(?:\s.*)?$", re.S)
TEAM_LIMIT, TEAM_WINDOW = 5, 60  # answers per person per minute; more are ignored silently
TEAM_COMMANDS = [("help", "what this bot answers"), ("status", "is the release runner running, paused or not armed"),
                 ("roadmap", "the roadmap link and the next 3 updates"), ("token", "admins only, launch day: the token address")]
_asked = {}


def _now():
    return time.time()


def parse_iso(t):
    import calendar
    return calendar.timegm(time.strptime(t, "%Y-%m-%dT%H:%M:%SZ"))


def zones(t):
    """'15:00 UTC Tue Dec 1 (18:00 MSK, 10:00 AM EST Tue Dec 1)', the same text as release.py zones()."""
    import datetime as dt
    from zoneinfo import ZoneInfo
    u = dt.datetime.fromtimestamp(parse_iso(t) if isinstance(t, str) else t, dt.timezone.utc)
    team = u.astimezone(ZoneInfo(S("teamTz", "Europe/Moscow")))
    own = u.astimezone(ZoneInfo(S("ownerTz", "America/New_York")))

    def day(x):
        return f"{x:%a %b} {x.day}"
    return (f"{u:%H:%M} UTC {day(u)} ({team:%H:%M} {team.tzname()}, "
            f"{own.hour % 12 or 12}:{own:%M %p} {own.tzname()} {day(own)})")


def runner_view():
    """What the team may know about the release runner, from its own files. Never raises."""
    home = S("releaseHomeDir", "/var/lib/subrosa-release/state")
    v = {"armed": os.path.exists(S("releaseArmedFlag", "/etc/subrosa-release/ALLOW_REAL_RELEASE")), "paused": None, "slots": None}
    try:
        with open(os.path.join(home, "PAUSE")) as f:
            why = f.read().strip()
        m = re.match(r"^paused by hand at \S+:\s*(.*)$", why)
        why = (m.group(1) if m else why) or "no reason given"
        v["paused"] = re.sub(r"[^A-Za-z0-9 .,:_/()-]", "", why)[:150].rstrip(". ")
    except OSError:
        pass
    sched, st = load(os.path.join(home, "schedule.json")), load(os.path.join(home, "state.json"))
    try:
        v["slots"] = [{"n": int(u["slot"]), "title": re.sub(r"\s+", " ", str(u.get("title") or ""))[:100], "at": u["at"],
                       "status": str((st.get("slots") or {}).get(str(u["slot"]), {}).get("status") or "pending")}
                      for u in sched["slots"]]
    except (TypeError, KeyError, ValueError, AttributeError):
        v["slots"] = None
    return v


def update_label(u):
    return f"Update {u['n']}" + (f", {u['title']}" if u["title"] else "")


def mode_line(v):
    if v["paused"]:
        return f"Paused: {v['paused']}. No update goes out until it is resumed."
    if not v["armed"]:
        return "Not armed yet: no update goes out until the lead arms the runner."
    return "Running: updates go out on their own at their times."


def team_help():
    return ("Commands for everyone in this group:\n/status: is the release runner running, paused or not armed, how many "
            "updates are out and what comes next\n/roadmap: the roadmap link and the next 3 updates, times in UTC, "
            "Moscow and New York\n/help: this list\nGroup admins only, on launch day: /token followed by the token's "
            "contract address.")


def team_status():
    v = runner_view()
    out = [mode_line(v)]
    sl = v["slots"]
    if sl is None:
        out.append("I cannot read the release runner's schedule on this server right now, so I cannot say what is out "
                   "or next. The lead can check it with subrosa-release-status.")
        return "\n".join(out)
    by = lambda s: [u for u in sl if u["status"] == s]  # noqa: E731
    out.append(f"Released {len(by('released'))} of {len(sl)}.")
    for u in by("in_progress"):
        out.append(f"Going out now: {update_label(u)}.")
    nxt = next(iter(by("pending")), None)
    if nxt:
        late = parse_iso(nxt["at"]) <= _now()
        out.append(f"Next: {update_label(nxt)}, " + (f"due since {zones(nxt['at'])}." if late else f"at {zones(nxt['at'])}."))
    else:
        out.append("Next: no update is waiting.")
    held = by("held")
    out.append(("Held: " + "; ".join(update_label(u) for u in held) + ". A held update is not released; the others continue.")
               if held else "Held: none.")
    rb = [u for u in sl if u["status"] in ("rolled_back", "rollback_failed")]
    if rb:
        out.append("Rolled back: " + "; ".join(update_label(u) for u in rb) + ". The lead is on it.")
    return "\n".join(out)


def team_roadmap():
    v = runner_view()
    out = ["Roadmap: " + S("roadmapUrl", "https://subrosa-agents.com/roadmap/")]
    if v["slots"] is None:
        out.append("I cannot read the update times on this server right now.")
        return "\n".join(out)
    nxt = [u for u in v["slots"] if u["status"] == "pending"][:3]
    if nxt:
        out.append("Next updates:")
        out += [f"{update_label(u)}: {zones(u['at'])}" for u in nxt]
    else:
        out.append("No more updates are waiting right now.")
    if v["paused"]:
        out.append("Updates are paused right now, so these times can move.")
    elif not v["armed"]:
        out.append("The runner is not armed yet, so these are the planned times; nothing goes out until the lead arms it.")
    return "\n".join(out)


def team_command(bot, text):
    """The command name when this text is a team command for this bot, else None."""
    m = TEAM_RE.match(text)
    if not m:
        return None
    if m.group(2) and (not getattr(bot, "username", None) or m.group(2).lower() != bot.username.lower()):
        return None  # addressed to another bot (or this bot's name is unknown)
    return m.group(1)


def team_allowed(uid):
    now, seen = _now(), [t for t in _asked.get(uid, []) if _now() - t < TEAM_WINDOW]
    if len(seen) >= TEAM_LIMIT:
        _asked[uid] = seen
        return False
    _asked[uid] = seen + [now]
    return True


def team_setup(bot):
    """At listener start: learn this bot's username (getMe) and set its command menu in the team group only."""
    d = bot.call("getMe", {})
    bot.username = (d.get("result") or {}).get("username") if d.get("ok") else None
    if not bot.username:
        log(f"getMe failed: {str(d.get('description', ''))[:120]}; only bare commands are answered")
    d = bot.call("setMyCommands", {"commands": json.dumps([{"command": c, "description": t} for c, t in TEAM_COMMANDS]),
                                   "scope": json.dumps({"type": "chat", "chat_id": int(bot.chat)})})
    if not d.get("ok"):
        log(f"setMyCommands failed: {str(d.get('description', ''))[:120]}")


# ---------------------------------------------------------------- the listener (unprivileged)
def accepted_address():
    st = load(os.path.join(C["home"], "state.json"), {}) or {}
    return st.get("address")


def listener_handle(bot, msg, started):
    """One message. Returns a short word for the tests: ignored | answered | asked | refused | failed | spooled."""
    chat = msg.get("chat") or {}
    if str(chat.get("id")) != bot.chat or chat.get("type") not in ("group", "supergroup"):
        return "ignored"
    text = msg.get("text") if isinstance(msg.get("text"), str) else ""
    cmd = team_command(bot, text)
    if cmd:
        frm = msg.get("from") or {}
        if int(msg.get("date", 0) or 0) < started - 600 or frm.get("is_bot") or not team_allowed(frm.get("id")):
            return "ignored"
        bot.say({"help": team_help, "status": team_status, "roadmap": team_roadmap}[cmd](), reply_to=msg.get("message_id"))
        return "answered"
    m = CMD_RE.match(text)
    if not m and not ASK_RE.match(text):
        return "ignored"
    if int(msg.get("date", 0) or 0) < started - 600:
        return "ignored"  # an old message from before the listener started: never acted on
    if not sender_is_admin(bot, msg):
        return "ignored"
    if not m:
        bot.say(f"What is the {ticker()} contract address? Reply to this message with it (0x followed by 40 characters). "
                "Only group admins can set it.", reply_to=msg.get("message_id"),
                markup={"force_reply": True, "selective": True, "input_field_placeholder": f"0x... (the {ticker()} address)"})
        return "asked"
    addr, mid = m.group(1), msg.get("message_id")
    done = accepted_address()
    if done:
        bot.say(f"Refused: the {ticker()} address was already accepted ({done}). The launch steps run once. "
                "To start again the lead runs, as root on the server: subrosa-token-ca reset", reply_to=mid)
        return "refused"
    if os.path.exists(C["spool"]):
        bot.say("Refused: an address is already being handled. Wait for its messages.", reply_to=mid)
        return "refused"
    why = chain_checks(addr)
    if why:
        bot.say(f"Not accepted: {addr}: {why}. Nothing was changed.", reply_to=mid)
        return "failed"
    frm = msg.get("from") or {}
    req = {"address": addr, "chat_id": bot.chat, "message_id": mid, "from_id": frm.get("id"),
           "sender_chat_id": (msg.get("sender_chat") or {}).get("id"), "date": msg.get("date"), "spooledAt": int(time.time())}
    save(C["spool"], req, mode=0o644)
    bot.say(f"Checks passed for {addr}: {facts_line()}. The launch steps start now; each one is posted here.", reply_to=mid)
    return "spooled"


def cmd_listen(once=False):
    cred = os.path.join(E("CREDENTIALS_DIRECTORY", ""), "tg.env") if E("CREDENTIALS_DIRECTORY") else E("TL_LISTEN_ENV", "")
    env = read_env(cred, ("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"))
    if not env.get("TELEGRAM_BOT_TOKEN") or not env.get("TELEGRAM_CHAT_ID"):
        print("token_ca listen: refused: TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID missing in the credential file", file=sys.stderr)
        return EX_CONFIG
    bot = Bot(env["TELEGRAM_BOT_TOKEN"], env["TELEGRAM_CHAT_ID"])
    started = int(time.time())
    st = load(C["listen_state"], {}) or {}
    team_setup(bot)
    log("listening (team group only): /token for admins, /help /status /roadmap for everyone")
    while True:
        poll = 0 if once else 50
        d = bot.call("getUpdates", {"offset": st.get("offset", 0), "timeout": poll, "allowed_updates": '["message"]'}, timeout=poll + 20)
        if not d.get("ok"):
            desc = str(d.get("description", ""))[:120]
            log(f"getUpdates: {desc}" + (" (another getUpdates consumer or a webhook uses this token)" if "onflict" in desc else ""))
            if once:
                return 1
            time.sleep(30)
            continue
        for u in d.get("result", []):
            st["offset"] = int(u["update_id"]) + 1
            save(C["listen_state"], st, mode=0o600)  # before acting: a message is never handled twice
            msg = u.get("message")
            if msg:
                try:
                    word = listener_handle(bot, msg, started)
                except Exception as e:  # noqa: BLE001
                    word = f"error {type(e).__name__}"
                if word != "ignored":
                    log(f"message {msg.get('message_id')}: {word}")
        if once:
            return 0


# ---------------------------------------------------------------- the pipeline (root)
class StepFail(Exception):
    pass


def run(cmd, cwd=None, rel=False, timeout=3600, env=None, inp=None, raw=False):
    """(exit, output). rel=True runs as the release user when we are root. raw=True: stdout only, unchanged."""
    if rel and os.geteuid() == 0:
        cmd = ["runuser", "-u", S("releaseUser", "subrosa-release"), "--"] + cmd
    e = dict(os.environ)
    e.update(env or {})
    try:
        r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout, env=e, input=inp)
        if raw:
            return r.returncode, r.stdout
        return r.returncode, scrub((r.stdout or "") + (r.stderr or ""))
    except subprocess.TimeoutExpired:
        return 124, f"timed out after {timeout} s"
    except OSError as ex:
        return 127, str(ex)


def git(*a, cwd=None, ok=False, env=None):
    code, out = run(["git", "-c", "safe.directory=*"] + list(a), cwd=cwd or S("repoDir"), rel=True, timeout=600, env=env)
    if code and not ok:
        raise StepFail(f"git {a[0]} failed: {out.strip()[-300:]}")
    return out.strip() if not code else None


def wrapper_path(name):
    return os.path.join(C["sbin"], name)


def sbin(name, *args, tries=1, wait=60):
    """A root wrapper of the release runner. Exit 75 (nothing switched) and a busy lock are tried again."""
    code, out = 1, ""
    for i in range(tries):
        code, out = run([wrapper_path(name)] + list(args), timeout=4 * 3600)
        if code == 0:
            return out
        busy = code == 75 or "holds the lock" in out or "is being released" in out
        if not busy or i == tries - 1:
            break
        time.sleep(wait * C["wait_s"])
    raise StepFail(f"{name} {' '.join(args)} exited {code}: {out.strip()[-300:]}")


# ---- the file edits (pure functions; each refuses rather than guess)
def _canon(text, what):
    d = json.loads(text)
    if json.dumps(d, indent=2, ensure_ascii=False) + "\n" != text:
        raise StepFail(f"{what} is not in the expected format (2-space JSON)")
    return d


def _with_token(d, addr, what):
    if "token" in d:
        raise StepFail(f"{what} already names a token address ({d['token']})")
    out = {}
    for k, v in d.items():
        out[k] = v
        if k == "chainId":
            out["token"] = addr
    if "token" not in out:
        raise StepFail(f"{what} has no chainId")
    return out


def edit_record(text, addr, cid):
    d = _canon(text, f"app/deployments/{cid}.json")
    if d.get("chainId") != cid:
        raise StepFail(f"app/deployments/{cid}.json names chain {d.get('chainId')}")
    if addr.lower() in {str(v).lower() for v in (d.get("addresses") or {}).values()}:
        raise StepFail("the token address is one of the recorded contracts")
    return json.dumps(_with_token(d, addr, f"app/deployments/{cid}.json"), indent=2, ensure_ascii=False) + "\n"


def edit_config(text, addr, cid):
    d = _canon(text, f"contracts/script/config/{cid}.json")
    return json.dumps(_with_token(d, addr, f"contracts/script/config/{cid}.json"), indent=2, ensure_ascii=False) + "\n"


def render_generated(dep_dir, override=None):
    """The same text as app/scripts/deploy/gen-contracts.ts render(): { "<chainId>": <record> } over every <digits>.json."""
    out = {}
    files = sorted((f for f in os.listdir(dep_dir) if re.fullmatch(r"\d+\.json", f)), key=lambda f: int(f[:-5]))
    for f in files:
        text = override[f] if override and f in override else open(os.path.join(dep_dir, f)).read()
        d = json.loads(text)
        if str(d.get("chainId")) != f[:-5]:
            raise StepFail(f"{f} names chain {d.get('chainId')}")
        out[f[:-5]] = d
    return json.dumps(out, indent=2, ensure_ascii=False) + "\n"


def edit_generated(text, dep_dir, cid, new_record, what):
    if text != render_generated(dep_dir):
        raise StepFail(f"{what} is not the generated text of app/deployments (stale before the edit)")
    return render_generated(dep_dir, {f"{cid}.json": new_record})


def edit_card(text, addr):
    if text.count(OLD_CARD) != 1:
        raise StepFail("site/src/data/token.ts no longer has the empty tokenAddress line: the address was not placed")
    return text.replace(OLD_CARD, f'export const tokenAddress: string | null = "{addr}";')


def explorer(addr):
    return S("explorerAddressUrl", "https://elysium.kinetiq.xyz/address/") + addr


def edit_readme(text, addr, cid):
    lines = text.split("\n")
    if not lines or not lines[0].startswith("# "):
        raise StepFail("README.md does not start with its title line")
    if addr.lower() in text.lower():
        raise StepFail("README.md already names this address")
    return "\n".join([lines[0], "", f"**Subrosa token contract (Elysium `{cid}`): [`{addr}`]({explorer(addr)})**"] + lines[1:])


def edit_security(text, addr, cid):
    if text.count(SECURITY_ANCHOR) != 1:
        raise StepFail(f"SECURITY.md has no single '{SECURITY_ANCHOR}' heading")
    add = (f"- The Subrosa token (`{addr}` on Elysium `{cid}`) was deployed by the team at launch. It is not one of the "
           "reviewed contracts. No Subrosa contract reads it, and no exit depends on it.\n\n")
    i = text.index(SECURITY_ANCHOR)
    return text[:i] + add + text[i:]


def edit_gitleaks(text, addr, cid):
    m = re.search(r"^regexes = \[\n(.*?)^\]\n", text, re.M | re.S)
    if not m:
        raise StepFail(".github/gitleaks.toml has no 'regexes = [' list in the expected form")
    line = f"  '''^{addr}$''', # app/deployments/{cid}.json (the Subrosa token, a public contract address)\n"
    return text[:m.end(1)] + line + text[m.end(1):]


def edit_changelog(text, addr, cid):
    anchor = "## Unreleased\n\n"
    if text.count(anchor) != 1:
        raise StepFail("CHANGELOG.md has no single '## Unreleased' section")
    add = (f"### Token\n- The Subrosa token's contract address on Elysium (`{cid}`) is `{addr}`. The deployment record, "
           "the deploy config, the generated address tables, the landing site, README and SECURITY.md name it.\n\n")
    return text.replace(anchor, anchor + add, 1)


def files_for(cid):
    return [f"app/deployments/{cid}.json", f"contracts/script/config/{cid}.json", "app/src/generated/contracts.json",
            "web/src/generated/contracts.json", "site/src/data/token.ts", "README.md", "SECURITY.md", ".github/gitleaks.toml", "CHANGELOG.md"]


def make_edits(wt, addr, cid):
    """Every file of the one commit, edited from the worktree wt (as text; written back by the release user)."""
    F = files_for(cid)

    def rd(p):
        try:
            return open(os.path.join(wt, p)).read()
        except OSError:
            raise StepFail(f"{p} does not exist on main (the mainnet record comes from the contract deploy; deploy first, then resume)")
    rec = edit_record(rd(F[0]), addr, cid)
    dep = os.path.join(wt, "app", "deployments")
    return {F[0]: rec, F[1]: edit_config(rd(F[1]), addr, cid),
            F[2]: edit_generated(rd(F[2]), dep, cid, rec, F[2]), F[3]: edit_generated(rd(F[3]), dep, cid, rec, F[3]),
            F[4]: edit_card(rd(F[4]), addr), F[5]: edit_readme(rd(F[5]), addr, cid), F[6]: edit_security(rd(F[6]), addr, cid),
            F[7]: edit_gitleaks(rd(F[7]), addr, cid), F[8]: edit_changelog(rd(F[8]), addr, cid)}


def write_as_rel(path, text):
    code, out = run(["tee", path], rel=True, inp=text, timeout=60)
    if code:
        raise StepFail(f"cannot write {path}: {out[-120:]}")


class Pipeline:
    def __init__(self):
        self.path = os.path.join(C["home"], "state.json")
        self.st = load(self.path, {}) or {}
        env = read_env(C["secrets"], ("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"))
        self.bot = Bot(env.get("TELEGRAM_BOT_TOKEN", ""), env.get("TELEGRAM_CHAT_ID", ""))

    def save(self):
        save(self.path, self.st)

    def post(self, text):
        log(text)
        if self.bot.token and self.bot.chat:
            self.bot.say(text)

    # -- accept a spooled request (untrusted input)
    def take_spool(self):
        p = C["spool"]
        if os.path.islink(p):  # never followed; removed so the path unit does not start again and again
            os.unlink(p)
            return {"_bad": "request file is a symlink"}
        try:
            fd = os.open(p, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        except OSError:
            return None
        with os.fdopen(fd) as f:
            raw = f.read(4097)
        try:
            os.unlink(p)
        except OSError:
            pass
        if len(raw) > 4096:
            return {"_bad": "request file too large"}
        try:
            r = json.loads(raw)
        except ValueError:
            return {"_bad": "request file is not JSON"}
        return r if isinstance(r, dict) else {"_bad": "request file is not an object"}

    def validate(self, r):
        if r.get("_bad"):
            return r["_bad"]
        if not (self.bot.token and self.bot.chat):
            return "TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID are not in the secrets file"
        if str(r.get("chat_id")) != self.bot.chat:
            return "the request is not from the team group"
        addr = r.get("address")
        if not isinstance(addr, str) or not ADDR_RE.fullmatch(addr):
            return "the request has no valid address"
        fid = r.get("from_id")
        anon = fid == ANON_ADMIN_BOT and str(r.get("sender_chat_id")) == self.bot.chat
        if not anon:
            admins = self.bot.admins()
            if admins is None:
                return "Telegram did not answer the admin check"
            if not isinstance(fid, int) or isinstance(fid, bool) or fid not in admins:
                return "the sender is not an admin of the team group (checked again)"
        return chain_checks(addr)

    def accept(self):
        r = self.take_spool()
        if r is None:
            log("no request in the spool")
            return 0
        mid = r.get("message_id") if isinstance(r.get("message_id"), int) else None
        if self.st.get("address"):
            if self.bot.token and str(r.get("chat_id")) == self.bot.chat:
                self.bot.say(f"Refused: the {ticker()} address was already accepted ({self.st['address']}). The launch steps run once.", reply_to=mid)
            log("request refused: an address was already accepted")
            return 1
        why = self.validate(r)
        if why:
            log(f"request refused: {why}")
            if self.bot.token and str(r.get("chat_id")) == self.bot.chat:
                self.bot.say(f"Not accepted on the second check: {why}. Nothing was changed.", reply_to=mid)
            return 1
        armed = os.path.exists(S("allowFile", "/etc/subrosa-release/ALLOW_REAL_RELEASE")) and os.access(wrapper_path("subrosa-publish-fix"), os.X_OK)
        self.st = {"address": r["address"], "chainId": S("chainId"), "acceptedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                   "request": r, "mode": "armed" if armed else "unarmed", "done": []}
        self.save()
        self.post(f"Launch steps started for {ticker()} {r['address']} (release runner "
                  f"{'armed: the fix path' if armed else 'not armed: the short path'}).")
        return self.steps()

    # -- the steps
    def steps(self):
        order = STEPS_ARMED if self.st["mode"] == "armed" else STEPS_UNARMED
        for name in order:
            if name in self.st["done"]:
                continue
            try:
                note = getattr(self, "s_" + name)()
            except StepFail as e:
                self.st["failed"] = {"step": name, "why": scrub(str(e))[-400:]}
                self.save()
                self.post(f"Launch step '{name}' FAILED: {e}. Nothing after it ran. Fix the cause, then as root on the server: "
                          "subrosa-token-ca resume")
                return 1
            self.st["done"].append(name)
            self.st.pop("failed", None)
            self.save()
            if note:
                self.post(note)
        self.st["finishedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        self.save()
        self.post(f"Launch steps finished for {ticker()} {self.st['address']}. Left for the owner: the About box (see above).")
        return 0

    def s_pause(self):
        if not os.access(wrapper_path("subrosa-release-pause"), os.X_OK):
            self.st["wasPaused"] = None
            return "No release queue is installed on this server: nothing to pause."
        rh = S("releaseHomeDir", "/var/lib/subrosa-release/state")  # release.py STATE_DIR, where its PAUSE file lives
        self.st["wasPaused"] = os.path.exists(os.path.join(rh, "PAUSE"))
        # the wrapper announces the pause to the team with this reason; a pass holding the runner lock is waited for
        sbin("subrosa-release-pause", "the token address", tries=30)
        deadline = time.time() + 2 * 3600 * C["wait_s"]
        while True:  # a release already running finishes first
            ups = (load(os.path.join(rh, "state.json"), {}) or {}).get("updates", {})
            busy = [k for k, v in ups.items() if isinstance(v, dict) and v.get("status") == "in_progress"]
            if not busy:
                break
            if time.time() > deadline:
                raise StepFail(f"{busy[0]} is still being released after 2 hours")
            time.sleep(30 * C["wait_s"])
        return "Release queue paused" + (" (it was paused already)." if self.st["wasPaused"] else ".")

    def ident(self, origin, wt):
        """The commit identity and signing key, passed explicitly (a server user may have none in its config). The
        repo's own settings win; else settings signingKey and the author of private main's last commit."""
        key = git("config", "--get", "user.signingkey", cwd=wt, ok=True) or S("signingKey", "")
        if not key or not os.path.exists(os.path.expanduser(key)):
            raise StepFail(f"no signing key for the commit: '{key}' does not exist (set signingKey in the settings)")
        name = git("config", "--get", "user.name", cwd=wt, ok=True) or git("log", "-1", "--format=%an", origin, cwd=wt)
        mail = git("config", "--get", "user.email", cwd=wt, ok=True) or git("log", "-1", "--format=%ae", origin, cwd=wt)
        if not name or not mail:
            raise StepFail("no commit name or email: neither the repo config nor private main's last commit has one")
        return ["-c", "gpg.format=ssh", "-c", f"user.signingkey={key}", "-c", f"user.name={name}", "-c", f"user.email={mail}"]

    def s_commit(self):
        addr, cid = self.st["address"], self.st["chainId"]
        wt = S("workDir", "/var/lib/subrosa-release/token-ca-work")
        if git("status", "--porcelain", "--untracked-files=no") != "":
            raise StepFail(f"{S('repoDir')} has uncommitted changes")
        git("fetch", "-q", "origin")
        main, origin = git("rev-parse", "main"), git("rev-parse", "origin/main")
        if main != origin:
            raise StepFail(f"private main {origin[:10]} is not the runner's main {main[:10]}: a fix is half published")
        git("worktree", "remove", "--force", wt, ok=True)
        git("worktree", "prune")
        git("worktree", "add", "-q", "--detach", wt, origin)
        files = files_for(cid)
        for path, text in make_edits(wt, addr, cid).items():
            write_as_rel(os.path.join(wt, path), text)
        git("add", "--", *files, cwd=wt)
        msg = (f"feat(launch): add the token contract address {addr}\n\nThe Subrosa token is deployed on Elysium ({cid}) at {addr} "
               f"({S('decimals')} decimals, checked on chain). The deployment record, the deploy config, the generated "
               "address tables, the landing site, README, SECURITY.md and CHANGELOG.md now name it.")
        # the repo's own hooks run (public guard, commit-msg): never bypassed
        git(*self.ident(origin, wt), "-c", "commit.gpgsign=true", "commit", "-q", "-S", "-m", msg, cwd=wt)
        sha = git("rev-parse", "HEAD", cwd=wt)
        sig = git("log", "-1", "--format=%G?", sha, cwd=wt)
        if sig not in ("G", "U"):
            raise StepFail(f"the commit {sha[:10]} has no good signature ({sig})")
        changed = sorted(git("diff", "--name-only", f"{origin}..{sha}", cwd=wt).split())
        if changed != sorted(files):
            raise StepFail(f"the commit changes other files than planned: {changed}")
        self.st["base"], self.st["commit"] = origin, sha
        return (f"Signed commit {sha[:10]} made: token address in the deployment record, deploy config, generated address "
                "tables, site, README, SECURITY.md, gitleaks allowlist and CHANGELOG.")

    def s_push(self):
        sha = self.st["commit"]
        code, out = run(["git", "-c", "safe.directory=*", "push", "origin", f"{sha}:refs/heads/main"], cwd=S("repoDir"), rel=True, timeout=300)
        git("fetch", "-q", "origin")
        if git("rev-parse", "origin/main") != sha:
            raise StepFail(f"push to private main did not land: {out.strip()[-200:]}")
        git("worktree", "remove", "--force", S("workDir", "/var/lib/subrosa-release/token-ca-work"), ok=True)
        return f"Pushed to private main ({sha[:10]})."

    def s_publishfix(self):
        sbin("subrosa-publish-fix", tries=4)
        return "Fix path: gate passed, site and public copy made."

    def s_rebase(self):
        out = sbin("subrosa-queue-rebased", tries=3)
        last = [l for l in out.strip().splitlines() if l.strip()][-1:] or [""]
        return f"Queue rebased onto the new main. {last[0][:200]}"

    def s_preflight(self):
        out = sbin("subrosa-release-capped", "preflight", tries=2)
        last = [l for l in out.strip().splitlines() if l.strip()][-1:] or [""]
        return f"Preflight: {last[0][:200]}"

    def s_follow(self):
        sha = self.st["commit"]
        if git("rev-parse", "--abbrev-ref", "HEAD") != "main":
            raise StepFail(f"{S('repoDir')} is not on main")
        if git("rev-parse", "main") != sha:
            git("merge", "-q", "--ff-only", sha)
        return None

    def s_public(self):
        """sync-public.py (signed public copy into the local mirror), the public gate on that exact commit, then the
        mirror's branch is pushed (only when every ci-local step passed)."""
        sy = S("sync") or {}
        envf = sy.get("envFile", "/etc/subrosa/public-sync.env")
        senv = read_env(envf)  # SYNC_* only; values never printed
        senv = {k: v for k, v in senv.items() if k.startswith("SYNC_")}
        for k in ("SYNC_MIRROR", "SYNC_STATE", "SYNC_PUBLIC_NAME", "SYNC_PUBLIC_EMAIL"):
            if not senv.get(k):
                raise StepFail(f"{envf} lacks {k}")
        st_path, mirror, remote = senv["SYNC_STATE"], senv["SYNC_MIRROR"], sy.get("pushRemote", "origin")
        before = (load(st_path, {}) or {}).get("publicSha")
        if self.st.get("publicSynced") and before == self.st["publicSynced"]:
            after = before  # resumed after a held push: the copy is already in the mirror, gate it again
        else:
            sync_py = os.path.join(S("repoDir"), ".github", "scripts", "sync", "sync-public.py")
            code, out = run([sys.executable, "-I", sync_py], cwd=S("repoDir"), rel=True, timeout=900, env=senv)
            after = (load(st_path, {}) or {}).get("publicSha")
            if code or not after or after == before:
                raise StepFail(f"sync-public.py: {out.strip()[-200:]}")
            self.st["publicSynced"] = after
            self.save()
        self.public_gate(mirror, after)
        branch = senv.get("SYNC_BRANCH", "main")
        code, out = run(["git", "-c", "safe.directory=*", "-C", mirror, "push", remote, f"{after}:refs/heads/{branch}"], rel=True, timeout=300)
        if code:
            raise StepFail(f"push of the public mirror failed: {out.strip()[-200:]}")
        code, out = run(["git", "-c", "safe.directory=*", "-C", mirror, "ls-remote", remote, f"refs/heads/{branch}"], rel=True, timeout=120)
        if code or not out.startswith(after):
            raise StepFail(f"the public repo's {branch} is not {after[:10]} after the push")
        self.st["publicSha"] = after
        return f"Public copy made and pushed ({after[:10]})."

    def public_gate(self, mirror, sha):
        """crypto-public-ci-green#2: the public CI's steps (the tree's own .github/scripts/ci-local.sh) run on the exact
        commit about to be pushed, in a scratch checkout of it, as the release user; any failure refuses the push."""
        g = S("publicGateDir", "/var/lib/subrosa-release/token-ca-public-gate")
        if not os.path.exists(os.path.join(g, ".git")):
            git("worktree", "prune", cwd=mirror)
            git("worktree", "add", "-f", "--detach", g, sha, cwd=mirror)
        git("checkout", "-q", "-f", "--detach", sha, cwd=g)
        git("clean", "-ffdxq", "-e", "node_modules", cwd=g)  # build output and old logs go; installs are refreshed
        if git("rev-parse", "HEAD", cwd=g) != sha or git("status", "--porcelain", cwd=g) != "":
            raise StepFail(f"the public gate checkout {g} is not exactly {sha[:10]}; nothing was pushed")
        script = os.path.join(g, ".github", "scripts", "ci-local.sh")
        if not os.path.isfile(script):
            raise StepFail(f"the public tree {sha[:10]} has no .github/scripts/ci-local.sh; nothing was pushed")
        env = {"CI": "1", "PATH": S("publicGatePath", "/var/lib/subrosa-release/.bun/bin:/var/lib/subrosa-release/.foundry/bin:"
                                     "/opt/subrosa/bin:/usr/lib/postgresql/18/bin") + ":" + os.environ.get("PATH", "/usr/bin:/bin")}
        if os.geteuid() == 0:  # ci-local finds Foundry and bun under $HOME: the release user's, not root's
            import pwd
            env["HOME"] = pwd.getpwnam(S("releaseUser", "subrosa-release")).pw_dir
        saved = os.environ.pop("CI_LOCAL_SKIP", None)  # never skip a step
        try:
            code, out = run(["/bin/bash", script], cwd=g, rel=True, timeout=int(S("publicGateTimeoutS", 10800)), env=env)
        finally:
            if saved is not None:
                os.environ["CI_LOCAL_SKIP"] = saved
        lines = out.strip().splitlines()
        log(f"public gate on {sha[:10]}: exit {code}, {lines[-1][:200] if lines else 'no output'}")
        if code == 0 and "ci-local: all steps passed" in lines[-3:]:
            return
        failed = next((l for l in reversed(lines) if l.startswith("failed:")), f"exit {code}: " + (lines[-1][:200] if lines else ""))
        raise StepFail(f"the public CI gate (ci-local) {failed} on the public copy {sha[:10]}; nothing was pushed")

    def s_apienv(self):
        """<key>=<address> in the API's env file: only that key, a .bak-<ts> copy first, the file never printed; then
        restart that one service and wait for its health route."""
        ae = S("apiEnv") or {}
        addr, p, key = self.st["address"], ae.get("file"), ae.get("key", "SUBROSA_TOKEN_ADDRESS")
        unit, health = ae.get("unit"), ae.get("healthUrl")
        if not p or not unit or not health or not re.fullmatch(r"[A-Z][A-Z0-9_]{2,63}", key):
            raise StepFail("settings apiEnv needs file, key, unit and healthUrl")
        for later in ae.get("laterFiles") or []:  # EnvironmentFile= order: a later file would win
            try:
                if any(l.startswith(f"{key}=") for l in open(later).read().splitlines()):
                    raise StepFail(f"{later} also sets {key} and is read after {p}; nothing was changed")
            except OSError:
                pass
        try:
            stt, lines = os.stat(p), open(p).read().splitlines()
        except OSError:
            raise StepFail(f"{p} cannot be read")
        bak = f"{p}.bak-{time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())}"
        shutil.copy2(p, bak)
        os.chmod(bak, stt.st_mode & 0o7777)
        if os.geteuid() == 0:
            os.chown(bak, stt.st_uid, stt.st_gid)
        out, done = [], False
        for l in lines:
            if l.startswith(f"{key}="):
                if not done:
                    out.append(f"{key}={addr}")
                    done = True
                continue
            out.append(l)
        if not done:
            out.append(f"{key}={addr}")
        tmp = p + ".token-ca.tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write("\n".join(out) + "\n")
        os.chmod(tmp, stt.st_mode & 0o7777)
        if os.geteuid() == 0:
            os.chown(tmp, stt.st_uid, stt.st_gid)
        os.replace(tmp, p)
        code, o = run([C["systemctl"], "restart", unit], timeout=300)
        if code:
            raise StepFail(f"restart of {unit} failed (exit {code}); the old env file is {bak}")
        import urllib.request
        deadline, last = time.time() + 180 * C["wait_s"], ""
        while True:
            try:
                with urllib.request.urlopen(urllib.request.Request(health, headers={"User-Agent": "subrosa-release/1"}), timeout=15) as r:
                    if r.status == 200:
                        return f"API env: {key} set (backup {os.path.basename(bak)}), {unit} restarted, health answers 200."
                    last = f"HTTP {r.status}"
            except Exception as e:  # noqa: BLE001
                last = str(e)[:100]
            if time.time() > deadline:
                raise StepFail(f"{unit} restarted but its health route does not answer 200 ({last}); the old env file is {bak}")
            time.sleep(5 * C["wait_s"])

    def s_resume(self):
        if self.st.get("wasPaused") is None:
            return None
        if self.st.get("wasPaused"):
            return "The queue stays paused (it was paused before the launch steps)."
        sbin("subrosa-release-resume")
        return "Release queue resumed."

    def s_live(self):
        addr, site = self.st["address"], S("siteUrl")
        if not site:
            return "Live check skipped: no siteUrl in the settings. Open the site and look for the address in the footer."
        import urllib.request
        deadline, last = time.time() + 30 * 60 * C["wait_s"], ""
        while True:
            try:
                req = urllib.request.Request(site, headers={"User-Agent": "subrosa-release/1", "Cache-Control": "no-cache"})
                with urllib.request.urlopen(req, timeout=20) as r:
                    if addr.lower() in r.read(3_000_000).decode("utf-8", "replace").lower():
                        return f"Live site {site} shows {addr}."
                    last = "the page does not show the address yet"
            except Exception as e:  # noqa: BLE001
                last = str(e)[:100]
            if time.time() > deadline:
                raise StepFail(f"the live site does not show the address after 30 minutes ({last})")
            time.sleep(30 * C["wait_s"])

    def s_about(self):
        return ("Left for the owner (not automatic): the public repo About box needs Administration write, which the "
                f"release key does not have. Suggested text: \"Subrosa: private AI agents on Elysium. Token: {self.st['address']}\". "
                "No contract reads the token, so there is no on-chain step and no Safe batch.")


def lock():
    os.makedirs(C["home"], exist_ok=True)
    f = open(os.path.join(C["home"], ".lock"), "a+")
    try:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        sys.exit("token-ca: another run holds the lock")
    return f


def need_root(what):
    if os.geteuid() != 0 and not (E("TL_ALLOW_NONROOT") == "1" and not E("SUDO_UID")):
        sys.exit(f"token-ca {what}: root only")


def main(a):
    if a == ["status"]:
        st = load(os.path.join(C["home"], "state.json"), {}) or {}
        print(json.dumps({k: st.get(k) for k in ("address", "chainId", "acceptedAt", "mode", "done", "failed", "finishedAt", "commit")}, indent=2))
        return 0
    if a == ["reset"]:
        need_root("reset")
        _l = lock()
        p = os.path.join(C["home"], "state.json")
        if os.path.exists(p):
            os.replace(p, p + f".reset-{int(time.time())}")
        try:
            os.unlink(C["spool"])
        except OSError:
            pass
        print("reset: the old state is archived; the next address sent by a group admin is accepted again")
        return 0
    if a == ["check-settings"]:
        why = settings_problem(settings())
        print(why or "settings OK")
        return 1 if why else 0
    if a[:1] == ["listen"]:
        why = settings_problem(settings())
        if why:
            print(f"token_ca listen: refused: {why}", file=sys.stderr)
            return EX_CONFIG
        try:
            return cmd_listen(once="--once" in a)
        except Exception as e:  # noqa: BLE001 - a crash: exit 1 so systemd restarts the listener
            log(f"listen crashed: {type(e).__name__}: {str(e)[:200]}")
            return 1
    need_settings()
    if a[:1] == ["check"] and len(a) == 2:
        why = chain_checks(a[1])
        print(why or "PASS")
        return 1 if why else 0
    if a == ["run"] or a == ["resume"]:
        need_root(a[0])
        _l = lock()
        p = Pipeline()
        if a == ["run"]:
            return p.accept()
        if not p.st.get("address"):
            sys.exit("token-ca resume: nothing was accepted")
        if p.st.get("finishedAt"):
            print("already finished")
            return 0
        return p.steps()
    sys.exit("usage: token_ca.py listen [--once] | check <0x address> | check-settings | run | resume | status | reset")


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
