"""Helpers for app/scripts/enclave (run with python3 -I). Standard library only.

fixture: derives the simulator's attestation fixture for THIS app from the upstream fixture, the way a dstack host
         launches an app: MRCONFIGID and the RTMR3 events app-id and compose-hash carry our values and RTMR3 is the
         replay of the event log. The quote signature is not touched: a simulator quote is never validly signed.
verify:  checks a quote and event log fetched from the guest agent against the measurement expected from the repo.
"""
import hashlib
import json
import sys

QUOTE_HEADER = 48          # TDX quote v4: header, then the TD report body (584 bytes)
OFF_MRTD, OFF_MRCONFIGID, OFF_RTMR0, OFF_REPORT_DATA = 136, 184, 328, 520
RUNTIME_EVENT = 0x08000001  # dstack runtime events (RTMR3)


def event_digest(event_type, name, payload):
    return hashlib.sha384(event_type.to_bytes(4, "little") + b":" + name.encode() + b":" + payload).digest()


def replay(digests):
    m = bytes(48)
    for d in digests:
        m = hashlib.sha384(m + d).digest()
    return m


def app_id_for(compose_hash_hex):
    """dstack's default app id when no app contract assigns one: the first 20 bytes of the compose hash."""
    return compose_hash_hex[:40]


def _compact(b, i):
    mode = b[i] & 3
    if mode == 0:
        return b[i] >> 2, i + 1
    if mode == 1:
        return int.from_bytes(b[i:i + 2], "little") >> 2, i + 2
    if mode == 2:
        return int.from_bytes(b[i:i + 4], "little") >> 2, i + 4
    raise ValueError("unsupported length encoding in the fixture")


def _events(b, i):
    """SCALE Vec<{imr u32, event_type u32, digest bytes, event string, payload bytes}> at offset i."""
    n, i = _compact(b, i)
    out = []
    for _ in range(n):
        imr = int.from_bytes(b[i:i + 4], "little"); et = int.from_bytes(b[i + 4:i + 8], "little"); i += 8
        ln, i = _compact(b, i); digest = b[i:i + ln]; i += ln
        ln, i = _compact(b, i); name = b[i:i + ln].decode(); i += ln
        ln, i = _compact(b, i); payload = b[i:i + ln]; i += ln
        out.append((imr, et, digest, name, payload))
    return out


def fixture(src, dst, compose_hash_hex):
    b = open(src, "rb").read()
    qlen, q0 = _compact(b, 2)
    quote = b[q0:q0 + qlen]
    if quote[0:2] != b"\x04\x00" or quote[4:8] != b"\x81\x00\x00\x00":
        raise SystemExit("upstream fixture: not a TDX v4 quote where expected")
    body = quote[QUOTE_HEADER:]
    cfg = body[OFF_MRCONFIGID:OFF_MRCONFIGID + 48]
    if cfg[0] != 1:
        raise SystemExit("upstream fixture: unexpected MRCONFIGID layout")
    old_hash, old_rtmr3 = cfg[1:33], body[OFF_RTMR0 + 144:OFF_RTMR0 + 192]
    events = _events(b, q0 + qlen)
    imr3 = [e for e in events if e[0] == 3]
    if replay([e[2] for e in imr3]) != old_rtmr3:
        raise SystemExit("upstream fixture: RTMR3 is not the replay of its own event log")
    new_hash = bytes.fromhex(compose_hash_hex); new_app = bytes.fromhex(app_id_for(compose_hash_hex))
    swaps, digests = [], []
    for imr, et, digest, name, payload in imr3:
        if event_digest(et, name, payload) != digest:
            raise SystemExit("upstream fixture: event %s digest does not follow the runtime event rule" % name)
        if name == "compose-hash":
            if payload != old_hash:
                raise SystemExit("upstream fixture: compose-hash event differs from MRCONFIGID")
            nd = event_digest(et, name, new_hash); swaps += [(payload, new_hash), (digest, nd)]; digest = nd
        elif name == "app-id":
            nd = event_digest(et, name, new_app); swaps += [(payload, new_app), (digest, nd)]; digest = nd
        digests.append(digest)
    if len(swaps) != 4:
        raise SystemExit("upstream fixture: app-id / compose-hash events not found")
    swaps.append((old_rtmr3, replay(digests)))
    out = b
    for old, new in swaps:
        if len(old) != len(new) or out.count(old) < 1:
            raise SystemExit("upstream fixture: a value to replace was not found")
        out = out.replace(old, new)
    if len(out) != len(b):
        raise SystemExit("fixture length changed")
    open(dst, "wb").write(out)


def verify(dump_path, want_hash, want_report_data, health_hash):
    d = json.load(open(dump_path))
    info, q = d["info"], d["quote"]
    want_app = app_id_for(want_hash)
    fails = []

    def check(ok, what):
        print(("PASS  " if ok else "FAIL  ") + what)
        if not ok:
            fails.append(what)

    quote = bytes.fromhex(q["quote"])
    check(quote[0:2] == b"\x04\x00" and quote[4:8] == b"\x81\x00\x00\x00", "quote parses as a TDX v4 quote")
    body = quote[QUOTE_HEADER:QUOTE_HEADER + 584]
    check(body[OFF_REPORT_DATA:OFF_REPORT_DATA + 64].hex() == want_report_data,
          "report data in the quote is the fresh value this run asked for (sha256 of tag, compose hash, nonce)")
    cfg = body[OFF_MRCONFIGID:OFF_MRCONFIGID + 48]
    check(cfg[0] == 1 and cfg[1:33].hex() == want_hash and not any(cfg[33:]),
          "MRCONFIGID in the quote = 01 || compose hash from this repo")
    events = json.loads(q["event_log"])
    rtmr = [body[OFF_RTMR0 + 48 * i:OFF_RTMR0 + 48 * (i + 1)] for i in range(4)]
    for i in range(4):
        got = replay([bytes.fromhex(e["digest"]) for e in events if e["imr"] == i])
        check(got == rtmr[i], "RTMR%d in the quote = replay of the event log (%d events)" % (i, len([e for e in events if e["imr"] == i])))
    rt = [e for e in events if e["imr"] == 3]
    check(all(event_digest(e["event_type"], e["event"], bytes.fromhex(e["event_payload"])).hex() == e["digest"] for e in rt),
          "every RTMR3 event digest = sha384(type:name:payload), so the payloads are what was measured")
    by = {}
    for e in rt:
        by.setdefault(e["event"], []).append(e["event_payload"])
    check(by.get("compose-hash") == [want_hash], "RTMR3 event compose-hash = %s (sha256 of app/app-compose.json)" % want_hash)
    check(by.get("app-id") == [want_app], "RTMR3 event app-id = %s (first 20 bytes of the compose hash)" % want_app)
    names = [e["event"] for e in rt]
    check("boot-mr-done" in names and names.index("compose-hash") < names.index("boot-mr-done") and names.index("app-id") < names.index("boot-mr-done"),
          "app-id and compose-hash are measured before boot-mr-done (the app cannot add them later)")
    check(info.get("compose_hash") == want_hash, "guest agent Info.compose_hash = expected")
    check(info.get("app_id") == want_app, "guest agent Info.app_id = expected")
    check(health_hash == want_hash, "enclave /v1/health composeHash = expected")
    print("      mrtd  %s" % body[OFF_MRTD:OFF_MRTD + 48].hex())
    print("      rtmr3 %s" % rtmr[3].hex())
    return 1 if fails else 0


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "fixture":
        fixture(sys.argv[2], sys.argv[3], sys.argv[4])
    elif cmd == "verify":
        sys.exit(verify(sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]))
    elif cmd == "app-id":
        print(app_id_for(sys.argv[2]))
    else:
        sys.exit("unknown command")
