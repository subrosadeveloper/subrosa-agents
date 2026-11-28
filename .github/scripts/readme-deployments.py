#!/usr/bin/env python3
"""Keep the README's Deployment section equal to app/deployments (the one committed deployment record).

    python3 .github/scripts/readme-deployments.py           # rewrite the block between the markers in README.md
    python3 .github/scripts/readme-deployments.py --check   # CI: exit 1 if README.md differs from the files

The block sits between `<!-- deployments:start -->` and `<!-- deployments:end -->`. app/scripts/deploy/deploy.sh
writes app/deployments/<chainId>.json; after a deploy, run this without --check and commit both files together.
Only the public networks are listed (Elysium 99901 and its testnet 99801); 31337 is the local test chain.
"""
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
DEPLOY = ROOT / "app" / "deployments"
README = ROOT / "README.md"
START, END = "<!-- deployments:start -->", "<!-- deployments:end -->"
NETWORKS = [(99901, "Elysium"), (99801, "Elysium testnet")]


def load(chain):
    path = DEPLOY / f"{chain}.json"
    if not path.exists():
        return None
    d = json.loads(path.read_text())
    if d.get("chainId") != chain:
        sys.exit(f"app/deployments/{chain}.json names chain {d.get('chainId')}")
    return d


def render():
    out = [START, ""]
    found = False
    for chain, name in NETWORKS:
        d = load(chain)
        if not d:
            continue
        found = True
        block = f", deployed at block `{d['deployBlock']}`" if d.get("deployBlock") else ""
        out += [f"{name} (chain ID `{chain}`){block}. Every address is in "
                f"[`app/deployments/{chain}.json`](app/deployments/{chain}.json).", "",
                "| Contract | Address |", "| --- | --- |"]
        out += [f"| `{k}` | `{v}` |" for k, v in (d.get("addresses") or {}).items()]
        if d.get("token"):
            out.append(f"| Token | `{d['token']}` |")
        out.append("")
    if not found:
        out += ["Not deployed yet. This section is generated from `app/deployments/<chainId>.json` "
                "(`python3 .github/scripts/readme-deployments.py`) once a public network has a deployment.", ""]
    out.append(END)
    return "\n".join(out)


def main():
    text = README.read_text()
    if START not in text or END not in text:
        sys.exit(f"README.md has no {START} ... {END} block")
    head, rest = text.split(START, 1)
    _, tail = rest.split(END, 1)
    new = head + render() + tail
    if "--check" in sys.argv:
        if new != text:
            sys.exit("README.md deployment section differs from app/deployments: run .github/scripts/readme-deployments.py")
        print("README deployment section matches app/deployments")
        return
    README.write_text(new)
    print("README deployment section rewritten from app/deployments")


if __name__ == "__main__":
    main()
