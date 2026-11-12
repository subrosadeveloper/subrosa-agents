#!/usr/bin/env python3
# Demo videos: raw recordings -> H.264 mp4 (desktop 1920x1080 from Playwright's webm; phone 1080x1920 from the
# device-pixel screencast frames), with the off-camera cuts removed, a 59 s cap, a frame-gap check and a clip list.
#   python3 scripts/videos/convert.py <rawDir> <outDir>
import json, os, subprocess, sys

RAW, OUT = sys.argv[1], sys.argv[2]
marks = json.load(open(os.path.join(RAW, "markers.json")))
CAP = 58.9
X264 = ["-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an"]

def dur(f):
    return float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).decode().strip())

def gaps(f):
    ts = [float(x.strip(",")) for x in subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "frame=pts_time", "-of", "csv=p=0", f]).decode().split() if x]
    return sum(1 for a, b in zip(ts, ts[1:]) if b - a > 0.0334)

def spans(m):
    out, a = [], m["start"]
    for c0, c1 in sorted(m["cuts"]):
        if c1 <= a: continue
        if c0 > a: out.append((a, min(c0, m["end"])))
        a = max(a, c1)
    if m["end"] > a: out.append((a, m["end"]))
    return out

rows = []
for key, m in sorted(marks.items()):
    name, kind = key.rsplit("-", 1)
    dst = os.path.join(OUT, kind, f"{name}-{kind}.mp4")
    if kind == "phone":
        fr = json.load(open(os.path.join(m["frames"], "frames.json")))
        lines, last = [], None
        for a, b in spans(m):
            a, b = a * 1000, b * 1000
            prev = [f for f in fr if f["t"] <= a]
            seq = ([prev[-1]] if prev else []) + [f for f in fr if a < f["t"] < b]
            for i, f in enumerate(seq):
                t0 = max(f["t"], a); t1 = seq[i + 1]["t"] if i + 1 < len(seq) else b
                if t1 > t0:
                    lines.append(f"file '{f['file']}'\nduration {(t1 - t0) / 1000:.4f}"); last = f
        lines.append(f"file '{last['file']}'")
        lst = os.path.join(m["frames"], "concat.txt")
        open(lst, "w").write("\n".join(lines) + "\n")
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-vf", "scale=1080:1920:flags=lanczos,fps=30", "-t", str(CAP)] + X264 + [dst], check=True)
    else:
        keep = "+".join(f"between(t,{a:.3f},{b:.3f})" for a, b in spans(m))
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", m["video"], "-vf", f"fps=30,select='{keep}',setpts=N/30/TB", "-t", str(CAP)] + X264 + [dst], check=True)
    d, g = dur(dst), gaps(dst)
    rows.append((kind, name, d, g, m["title"], m["shows"]))
    print(f"{kind}/{name}-{kind}.mp4\t{d:.1f}s\tframe gaps over 33 ms: {g}")

with open(os.path.join(OUT, "README.md"), "w") as f:
    f.write("# Subrosa demo videos\n\nRecorded by `scripts/videos/record.sh` (backend repo): the real web app, production build, against a local\n"
            "copy of Robinhood Chain (anvil fork, chain id 31337) with the real deployment scripts, the real relayer, region\n"
            "service and enclave API. Test wallet made for the run, no real funds, nothing sent to any real network.\n\n"
            "| Clip | Length | What it shows |\n|---|---|---|\n")
    for kind, name, d, g, title, shows in rows:
        f.write(f"| {kind}/{name}-{kind}.mp4 | {d:.0f} s | {title}: {shows} |\n")
    f.write("\n## Caveats\n\n"
            "- The wallet sheet is a stand-in for the user's wallet app (no WalletConnect project id yet).\n"
            "- The deposit is a plain USDG transfer from the wallet to the vault's fixed address, as the funding guide describes; the\n"
            "  relayer opens only funded vaults. The open is signed by the derived account and sent by the real relayer from the\n"
            "  recording script (cut from the clip): the site has no Open button yet.\n"
            "- After an approval the Agents page shows no expiry: the enclave lists only keys close to expiry.\n"
            "- Agent approvals reach the real enclave API, but its outbound call to the venue is answered locally (no venue saw it).\n"
            "- The statement is real (sealed, Merkle root posted on the fork's ReceiptBoard, proof checked in the browser) but was\n"
            "  built by the recording script, not the statements service; it carries no trades.\n"
            "- Hyperliquid balances are a local stand-in reporting an empty account.\n"
            "- On-screen tag: \"Demo: local copy of Robinhood Chain, test wallet, no real funds\". Do not show explorer links.\n")
