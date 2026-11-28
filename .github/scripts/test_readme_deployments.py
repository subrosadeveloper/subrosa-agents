#!/usr/bin/env python3
"""Proves .github/scripts/readme-deployments.py on scratch READMEs (fixtures, not the repo README): pre-deploy pass, stray address fail, --write then pass,
a changed address fail, an extra README row fail.   python3 -I .github/scripts/test_readme_deployments.py"""
import json
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "readme-deployments.py")
FIXTURE = """# Project

## Contracts

<!-- contracts:99901:start -->
| Chain | Contract | Address | Explorer | Sourcify |
|---|---|---|---|---|
| Elysium (99901) | Not deployed yet | | | |
<!-- contracts:99901:end -->

## License
"""
A1, A2, A3 = "0x" + "11" * 20, "0x" + "22" * 20, "0x" + "33" * 20
fails = 0


def run(root, *args):
    r = subprocess.run([sys.executable, "-I", SCRIPT, "--root", root, *args], capture_output=True, text=True)
    return r.returncode, r.stdout + r.stderr


def expect(name, got, want, out):
    global fails
    ok = got == want
    fails += 0 if ok else 1
    print(f"{'ok  ' if ok else 'FAIL'}  {name} (exit {got}){'' if ok else ': ' + out.strip()}")


def put_readme(tmp, text=FIXTURE):
    with open(os.path.join(tmp, "README.md"), "w") as f:
        f.write(text)


tmp = tempfile.mkdtemp(prefix="readme-deployments-")
try:
    put_readme(tmp, "# Project\n\nNo contracts block yet.\n")
    rc, out = run(tmp)
    expect("pre-deploy, README without the block passes", rc, 0, out)
    put_readme(tmp)
    rc, out = run(tmp)
    expect("pre-deploy: no record passes and says so", rc, 0, out)
    if "pre-deploy" not in out:
        fails += 1
        print("FAIL  pre-deploy message missing")
    text = open(os.path.join(tmp, "README.md")).read()
    with open(os.path.join(tmp, "README.md"), "w") as f:
        f.write(text.replace("| Not deployed yet | | | |", f"| `AgentRegistry` | `{A1}` | | |"))
    expect("pre-deploy: an address with no record fails", run(tmp)[0], 1, "")
    put_readme(tmp)
    os.makedirs(os.path.join(tmp, "app", "deployments"))
    rec = os.path.join(tmp, "app", "deployments", "99901.json")
    json.dump({"chainId": 99901, "addresses": {"AgentRegistry": A1, "AgentVaultFactory": A2}}, open(rec, "w"))
    expect("record but README still pre-deploy fails", run(tmp)[0], 1, "")
    rc, out = run(tmp, "--write")
    expect("--write fills the table", rc, 0, out)
    rc, out = run(tmp)
    expect("filled table matches the record", rc, 0, out)
    body = open(os.path.join(tmp, "README.md")).read()
    if f"https://repo.sourcify.dev/99901/{A1}" not in body or f"/explorer/address/{A2}" not in body:
        fails += 1
        print("FAIL  explorer or Sourcify link missing")
    json.dump({"chainId": 99901, "addresses": {"AgentRegistry": A3, "AgentVaultFactory": A2}}, open(rec, "w"))
    expect("a changed address fails", run(tmp)[0], 1, "")
    json.dump({"chainId": 99901, "addresses": {"AgentRegistry": A1}}, open(rec, "w"))
    expect("an address not in the record fails", run(tmp)[0], 1, "")
    put_readme(tmp, "# Project\n")
    json.dump({"chainId": 99901, "addresses": {"AgentRegistry": A1}}, open(rec, "w"))
    expect("a record with no README block fails", run(tmp)[0], 1, "")
    json.dump({"chainId": 1, "addresses": {}}, open(rec, "w"))
    expect("a record naming another chain fails", run(tmp)[0], 1, "")
finally:
    shutil.rmtree(tmp, ignore_errors=True)
print(f"readme-deployments: {'all passed' if not fails else str(fails) + ' failed'}")
sys.exit(1 if fails else 0)
