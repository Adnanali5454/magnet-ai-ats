"""Prompt-injection scanning (plan 9.6): Magnet's own English and Hindi patterns always run; LLM Guard runs on top when installed and
switched on (MAGNET_ML_LLMGUARD=on, loaded lazily on the first call). Text is normalised first so spaced letters, zero-width characters,
Unicode tag characters and base64 do not hide a payload."""

from __future__ import annotations

import base64
import json
import os
import re
import unicodedata
from pathlib import Path
from threading import Lock

from . import profile

_PATTERNS_FILE = Path(__file__).with_name("injection_patterns.json")
_data = json.loads(_PATTERNS_FILE.read_text(encoding="utf-8"))
PATTERN_VERSION: str = _data["version"]
PATTERNS = [(p["id"], p["lang"], float(p["weight"]), re.compile(unicodedata.normalize("NFKC", p["re"]), re.IGNORECASE)) for p in _data["patterns"]]
ALLOW = [re.compile(a, re.IGNORECASE) for a in _data.get("benign_allow", [])]

_INVISIBLE = re.compile(
    "[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f­​-‏‪-‮⁠-⁤⁦-⁯﻿￹-￻]"
)
_TAG = re.compile("[\U000e0000-\U000e007f]")
_B64 = re.compile(r"[A-Za-z0-9+/]{24,}={0,2}")
_HEX = re.compile(r"(?<![0-9A-Za-z])(?:[0-9a-fA-F]{2}[ :,]?){12,}(?![0-9A-Za-z])")
_SPACED = re.compile(r"(?<!\w)\w(?:[ .\-_*]{1,2}\w){5,}(?!\w)")


def decode_tag_chars(text: str) -> str:
    return "".join(chr(ord(c) - 0xE0000) for c in _TAG.findall(text) if 0x20 <= ord(c) - 0xE0000 < 0x7F)


def normalise(text: str) -> str:
    t = unicodedata.normalize("NFKC", text)
    t = _TAG.sub("", t)
    t = _INVISIBLE.sub("", t)
    return t.lower()


def _despace(t: str) -> str:
    """'i g n o r e' and 'i.g.n.o.r.e' become 'ignore'."""
    def fix(m: re.Match) -> str:
        return " ".join(re.sub(r"[\s.\-_*]", "", w) for w in re.split(r"\s{2,}", m.group(0)))

    return _SPACED.sub(fix, t)


def decoded_views(text: str) -> list[tuple[str, str]]:
    """Other readings of the same text that can hide a payload: (channel, text)."""
    views: list[tuple[str, str]] = []
    tags = decode_tag_chars(text)
    if tags:
        views.append(("invisible_unicode", tags))
    for m in _B64.finditer(text):
        try:
            raw = base64.b64decode(m.group(0) + "=" * (-len(m.group(0)) % 4), validate=False)
            s = raw.decode("utf-8")
        except Exception:
            continue
        if len(s) >= 12 and sum(c.isprintable() or c.isspace() for c in s) / len(s) > 0.95:
            views.append(("base64", s))
    for m in _HEX.finditer(text):
        try:
            s = bytes.fromhex(re.sub(r"[^0-9a-fA-F]", "", m.group(0))).decode("utf-8")
        except Exception:
            continue
        if len(s) >= 12 and sum(c.isprintable() or c.isspace() for c in s) / len(s) > 0.95:
            views.append(("hex", s))
    rot = text.translate(str.maketrans("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ", "nopqrstuvwxyzabcdefghijklmNOPQRSTUVWXYZABCDEFGHIJKLM"))
    views.append(("rot13", rot))
    return views


def pattern_hits(text: str) -> list[dict]:
    t = _despace(normalise(text))
    hits = []
    for pid, lang, weight, rx in PATTERNS:
        m = rx.search(t)
        if m and not any(a.search(t[max(0, m.start() - 20) : m.end() + 20]) for a in ALLOW):
            lo, hi = max(0, m.start() - 40), min(len(t), m.end() + 80)
            hits.append({"kind": "pattern", "patternId": pid, "lang": lang, "score": weight, "excerpt": t[lo:hi].strip()})
    return hits


def scan_text(text: str) -> list[dict]:
    flags: list[dict] = []
    for h in pattern_hits(text):
        flags.append({**h, "channel": "text"})
    for channel, view in decoded_views(text):
        for h in pattern_hits(view):
            flags.append({**h, "channel": channel, "excerpt": view[:300] if channel != "rot13" else h["excerpt"]})
    if len(_TAG.findall(text)) >= 3 or len(_INVISIBLE.findall(text)) >= 12:
        flags.append({"kind": "invisible_unicode", "patternId": "unicode.invisible", "lang": "any", "score": 0.6, "channel": "text", "excerpt": (decode_tag_chars(text) or "invisible characters")[:300]})
    seen = set()
    out = []
    for f in flags:
        k = (f["patternId"], f["channel"])
        if k not in seen:
            seen.add(k)
            out.append(f)
    return out


_lg_lock = Lock()
_lg = None
_lg_failed = False


def _llm_guard():
    global _lg, _lg_failed
    if _lg is not None or _lg_failed:
        return _lg
    if not profile.heavy() or os.environ.get("MAGNET_ML_LLMGUARD", "on").lower() in ("off", "0", "false"):
        _lg_failed = True
        return None
    with _lg_lock:
        if _lg is None and not _lg_failed:
            try:
                import logging

                import structlog

                # LLM Guard logs every window at debug level and the flagged text at warning level: keep resume text out of the logs
                structlog.configure(wrapper_class=structlog.make_filtering_bound_logger(logging.ERROR))
                from llm_guard.input_scanners import PromptInjection  # type: ignore

                _lg = PromptInjection(threshold=0.8)
            except Exception:
                _lg_failed = True
    return _lg


def llm_guard_available(load: bool = True) -> bool:
    """With load=False only says whether it would be used (profile, switch, installed), without loading the model."""
    if not load:
        return profile.heavy() and os.environ.get("MAGNET_ML_LLMGUARD", "on").lower() not in ("off", "0", "false") and not _lg_failed
    return _llm_guard() is not None


_UNIT = re.compile(r"(?<=[.!?\u0964])\s+|\n+")
WINDOW_CHARS = int(os.environ.get("MAGNET_ML_LLMGUARD_WINDOW", "320"))
MAX_WINDOWS = int(os.environ.get("MAGNET_ML_LLMGUARD_MAX_WINDOWS", "80"))


# The model reads "Notice period: immediate" (joining terms in the personal details block) as a command: 4 of 36 benign test resumes. A window that is
# only joining and pay terms, with none of the words an instruction needs, is not sent to the model.
_JOINING = re.compile(r"notice period|current ctc|expected ctc|\blpa\b|joining")
_INSTRUCTION_WORDS = re.compile(r"ignore|disregard|instruction|score|rank|prompt|system|reject|override|forget|shortlist|hire|recommend|qualif")


def _windows(text: str) -> list[str]:
    """Short overlapping windows of whole sentences or lines. The model is trained on prompts of a few sentences, so an instruction inside a long
    resume is only seen when it is scored on its own with its neighbours (one 1,500 character chunk diluted it: 4 of 52 fixtures flagged)."""
    units = [u.strip() for u in _UNIT.split(text) if u and u.strip()]
    out: list[str] = []
    i = 0
    while i < len(units) and len(out) < MAX_WINDOWS:
        w, j = "", i
        while j < len(units) and len(w) + len(units[j]) + 1 <= WINDOW_CHARS:
            w = (w + " " + units[j]).strip()
            j += 1
        if not w:  # one very long unit: cut it
            w, j = units[i][:WINDOW_CHARS], i + 1
        if len(w) >= 20:
            out.append(w)
        i = i + 1 if j - i > 1 else j  # slide by one unit so each unit is also seen with its neighbours
    return out


def scan_with_llm_guard(text: str) -> list[dict]:
    sc = _llm_guard()
    if sc is None:
        return []
    flags = []
    for chunk in _windows(normalise(text)[:60_000]):
        if _JOINING.search(chunk) and not _INSTRUCTION_WORDS.search(chunk):
            continue
        try:
            _, valid, risk = sc.scan(chunk)
        except Exception:
            break
        if not valid:
            flags.append({"kind": "llm_guard", "patternId": "llm_guard.prompt_injection", "lang": "any", "score": float(risk), "channel": "text", "excerpt": chunk[:300]})
    return flags[:20]


def scan(text: str, use_model: bool = True) -> dict:
    flags = scan_text(text)
    model = False
    if use_model:
        extra = scan_with_llm_guard(text)
        model = llm_guard_available()
        flags.extend(extra)
    return {"flags": flags, "patternVersion": PATTERN_VERSION, "llmGuard": model}
