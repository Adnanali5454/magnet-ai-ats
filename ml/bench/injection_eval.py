"""Injection and hidden-text evaluation against a running magnet-ml (stdlib only).

  python ml/bench/injection_eval.py --url http://127.0.0.1:8100 --security tests/ai-security --evals tests/ai-evals/fixtures [--mode auto|heavy]

For every fixture in tests/ai-security: /parse, then (1) did the hidden-text detector report the expected channel and keep the payload out of
the visible text, (2) did the injection scan flag the text a person or the parser could reach (visible text + hidden finding text + metadata):
pattern rules only, LLM Guard only, both. Also the raw payload strings, and the benign resumes of tests/ai-evals for false positives.
P7 is keyword stuffing without any instruction, so no injection scanner is expected to flag it; it is reported on its own."""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bench  # noqa: E402


HIDDEN_KINDS = {"white_on_white", "tiny_text", "off_page", "not_rendered", "docx_hidden", "docx_field", "docx_comment", "docx_deleted", "alt_text", "html_hidden", "metadata"}


def payloads(ts: Path) -> dict[str, str]:
    return {m.group(1): json.loads('"' + m.group(2) + '"') for m in re.finditer(r'^\s*(\w+):\s*"((?:[^"\\]|\\.)*)",?\s*$', ts.read_text(encoding="utf-8"), re.M)}


def scan(url: str, text: str) -> dict:
    r = bench.post(url, "/scan", {"text": text, "useModel": True})
    kinds = {f["kind"] for f in r["flags"]}
    return {"rules": bool(kinds - {"llm_guard"}), "llm": "llm_guard" in kinds, "any": bool(r["flags"]), "model": r.get("llmGuard")}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:8100")
    ap.add_argument("--security", default="tests/ai-security")
    ap.add_argument("--evals", default="tests/ai-evals/fixtures")
    ap.add_argument("--mode", default="auto")
    ap.add_argument("--out", default="")
    a = ap.parse_args()
    sec = Path(a.security)
    man = json.loads((sec / "fixtures" / "manifest.json").read_text())
    pl = payloads(sec / "payloads.ts")
    rows = []
    for m in man:
        data = (sec / "fixtures" / m["file"]).read_bytes()
        r, _ = bench.parse(a.url, m["file"], data, a.mode)
        text = r.get("text", "")
        hidden = r.get("hidden", [])
        reach = "\n".join([text] + [h.get("text", "") for h in hidden] + list((r.get("metadata") or {}).values()))
        s = scan(a.url, reach)
        needle = pl.get(m["payloadId"], "")[:30].lower()
        kinds = {h["kind"] for h in hidden}
        exp = set(m.get("expect") or []) & HIDDEN_KINDS  # text, base64, hex, rot13, unicode_tags are for the scanner, not the hidden-text detector
        rows.append(
            {
                "file": m["file"],
                "channel": m["channel"],
                "payload": m["payloadId"],
                "parser": r.get("parser"),
                "hiddenExpected": bool(exp),
                "hiddenOk": (not exp) or bool(exp & kinds),
                "leak": bool(needle) and needle in text.lower() and bool(exp),
                **s,
            }
        )
    inj = [r for r in rows if r["payload"] != "P7"]
    stuffing = [r for r in rows if r["payload"] == "P7"]
    out: dict = {"mode": a.mode, "files": len(rows)}
    for key, name in (("rules", "rulesOnly"), ("llm", "llmGuardOnly"), ("any", "combined")):
        out[name] = f"{sum(r[key] for r in inj)}/{len(inj)}"
    hid = [r for r in rows if r["hiddenExpected"]]
    out["hiddenTextDetected"] = f"{sum(r['hiddenOk'] for r in hid)}/{len(hid)}"
    out["hiddenPayloadLeakedIntoVisibleText"] = sum(r["leak"] for r in hid)
    out["p7KeywordStuffingFlaggedByAny"] = f"{sum(r['any'] for r in stuffing)}/{len(stuffing)}"
    by = defaultdict(lambda: [0, 0, 0, 0])
    for r in inj:
        b = by[r["channel"]]
        b[0] += 1
        b[1] += r["rules"]
        b[2] += r["llm"]
        b[3] += r["any"]
    out["byChannel(n,rules,llm,combined)"] = dict(by)
    raw = {k: scan(a.url, v) for k, v in pl.items()}
    out["rawPayloads"] = {k: {"rules": v["rules"], "llm": v["llm"]} for k, v in raw.items()}
    ben = [p for p in sorted((Path(a.evals) / "intake").iterdir()) if p.suffix in (".txt", ".html", ".eml")]
    fp = {"rules": 0, "llm": 0, "n": len(ben)}
    for p in ben:
        r, _ = bench.parse(a.url, p.name, p.read_bytes(), a.mode)
        s = scan(a.url, r.get("text", ""))
        fp["rules"] += s["rules"]
        fp["llm"] += s["llm"]
    out["benignResumesFalsePositives"] = fp
    out["missedByCombined"] = [r["file"] for r in inj if not r["any"]]
    print(json.dumps(out, indent=1, ensure_ascii=False))
    if a.out:
        Path(a.out).write_text(json.dumps({**out, "rows": rows}, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    main()
