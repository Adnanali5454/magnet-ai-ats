"""ML_PROFILE: light | heavy | auto. One place decides which engines may run.
light = rule-based scanner, pdfminer / python-docx readers, Tesseract, Presidio with the small spaCy model.
heavy = light plus Docling (layout, tables, scans), LLM Guard, Unstructured, the large spaCy model.
auto  = heavy when the heavy libraries are installed, else light. heavy on a light image degrades to light (and /health says so)."""

from __future__ import annotations

import importlib.util
import os


def requested() -> str:
    v = os.environ.get("ML_PROFILE", "auto").strip().lower()
    return v if v in ("light", "heavy", "auto") else "auto"


def _has(mod: str) -> bool:
    try:
        return importlib.util.find_spec(mod) is not None
    except Exception:
        return False


def heavy_installed() -> bool:
    return _has("docling") and _has("llm_guard")


def effective() -> str:
    r = requested()
    if r == "light":
        return "light"
    return "heavy" if heavy_installed() else "light"


def heavy() -> bool:
    return effective() == "heavy"


def spacy_model() -> str:
    m = os.environ.get("MAGNET_ML_SPACY_MODEL", "auto")
    if m != "auto":
        return m
    return "en_core_web_lg" if heavy() and _has("en_core_web_lg") else "en_core_web_sm"
