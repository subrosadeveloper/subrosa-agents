"""Normalise `forge inspect <C> storageLayout --json` for a stable snapshot.

Drops astId and the source-wide AST ids in type names (t_struct(Policy)1746 -> t_struct(Policy)), which move when any
unrelated file changes. Keeps every slot, offset, label, type, size and struct member: the parts a clone or proxy
depends on. Reads JSON on stdin, writes sorted JSON on stdout.
"""
import json
import re
import sys

AST_ID = re.compile(r"(t_(?:contract|struct|enum|userDefinedValueType)\([^)]*\))\d+")


def norm(s):
    return AST_ID.sub(r"\1", s)


def slot(e):
    return {"label": e["label"], "slot": e["slot"], "offset": e["offset"], "type": norm(e["type"])}


def main():
    d = json.load(sys.stdin)
    types = {}
    for k, t in (d.get("types") or {}).items():
        o = {"label": t["label"], "encoding": t["encoding"], "numberOfBytes": t["numberOfBytes"]}
        for f in ("base", "key", "value"):
            if f in t:
                o[f] = norm(t[f])
        if "members" in t:
            o["members"] = [slot(m) for m in t["members"]]
        types[norm(k)] = o
    out = {"storage": [slot(e) for e in d.get("storage") or []], "types": types}
    json.dump(out, sys.stdout, indent=2, sort_keys=True)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
