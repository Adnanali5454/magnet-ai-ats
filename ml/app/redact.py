"""PII redaction with Microsoft Presidio (lazy). Without Presidio or its spaCy model a regex fallback redacts the structured identifiers."""

from __future__ import annotations

import re
from threading import Lock

from . import profile

_lock = Lock()
_engine = None
_failed = False

ENTITIES = ["PERSON", "EMAIL_ADDRESS", "PHONE_NUMBER", "URL", "LOCATION", "ADDRESS", "IN_PAN", "IN_AADHAAR", "IN_PASSPORT", "IN_VOTER", "CREDIT_CARD"]
# Indian formats Presidio's defaults miss or score low: +91 / 0 prefixed mobiles, spaced Aadhaar-like numbers, and street addresses that end in a PIN code.
_IN_MOBILE = r"(?<![\w.])(?:(?:\+|00)?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)"
_IN_PINADDR = r"(?:(?:flat|house|plot|door|no\.?|#)\s*[\w/-]+[,\s]+)?[\w/.-]+(?:[ ,]+[A-Za-z][\w.'-]*){0,7}[ ,]+(?:road|rd|street|st|lane|nagar|colony|marg|sector|layout|society|apartments?|chowk|cross|main)\b[^\n]{0,60}?\b[1-9]\d{2}\s?\d{3}\b"
# Presidio checks the Aadhaar checksum and the e-mail top level domain, so made-up numbers and addresses on .test / .invalid slip through. Blind mode
# prefers over-masking: any 12 digit group that looks like an Aadhaar number, any address-shaped token.
_IN_AADHAAR_LIKE = r"(?<![\d-])[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}(?![\d-])"
_EMAIL_ANY = r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+"
# upper case names that spaCy misses: after a Name: label, or a first line of two to four capitalised words (not a document title)
_NAME_LABEL = r"(?:(?<=Name: )|(?<=NAME: )|(?<=name: )|(?<=Candidate: )|(?<=Referee: )|(?<=Reference: ))[A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){1,3}"
_NAME_FIRST_LINE = r"\A\s*(?!(?:CURRICULUM|RESUME|CV|VITAE|PROFILE|BIO)\b)[A-Z][A-Z.'-]+(?:[ ]+[A-Z][A-Z.'-]+){1,3}[ ]*$"
_FALLBACK = [
    ("EMAIL_ADDRESS", re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")),
    ("URL", re.compile(r"(?:https?://|www\.)\S+")),
    ("IN_AADHAAR", re.compile(r"\b\d{4}\s?\d{4}\s?\d{4}\b")),
    ("IN_PAN", re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b")),
    ("PHONE_NUMBER", re.compile(_IN_MOBILE + r"|(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{3,5}\)?[\s-]?)?\d{3,5}[\s-]?\d{4,5}")),
]


def _load():
    global _engine, _failed
    if _engine is not None or _failed:
        return _engine
    with _lock:
        if _engine is None and not _failed:
            try:
                from presidio_analyzer import AnalyzerEngine
                from presidio_anonymizer import AnonymizerEngine

                from presidio_analyzer import Pattern, PatternRecognizer
                from presidio_analyzer.nlp_engine import NlpEngineProvider

                nlp = NlpEngineProvider(nlp_configuration={"nlp_engine_name": "spacy", "models": [{"lang_code": "en", "model_name": profile.spacy_model()}]}).create_engine()
                analyzer = AnalyzerEngine(nlp_engine=nlp, supported_languages=["en"])
                analyzer.registry.add_recognizer(PatternRecognizer(supported_entity="PHONE_NUMBER", name="in_mobile", patterns=[Pattern("in_mobile", _IN_MOBILE, 0.75)], supported_language="en"))
                analyzer.registry.add_recognizer(PatternRecognizer(supported_entity="ADDRESS", name="in_address", patterns=[Pattern("in_pin_address", _IN_PINADDR, 0.7)], supported_language="en", global_regex_flags=re.IGNORECASE | re.MULTILINE))
                for ent, name, rx, score in (
                    ("IN_AADHAAR", "in_aadhaar_like", _IN_AADHAAR_LIKE, 0.6),
                    ("EMAIL_ADDRESS", "email_any_tld", _EMAIL_ANY, 0.6),
                    ("PERSON", "name_label", _NAME_LABEL, 0.6),
                    ("PERSON", "name_first_line", _NAME_FIRST_LINE, 0.55),
                ):
                    analyzer.registry.add_recognizer(PatternRecognizer(supported_entity=ent, name=name, patterns=[Pattern(name, rx, score)], supported_language="en", global_regex_flags=re.MULTILINE))
                _engine = (analyzer, AnonymizerEngine())
            except Exception:
                _failed = True
    return _engine


def presidio_available() -> bool:
    return _load() is not None


def redact(text: str, language: str = "en") -> dict:
    eng = _load()
    if eng is not None:
        analyzer, anonymizer = eng
        try:
            results = analyzer.analyze(text=text, language="en", entities=ENTITIES)
            from presidio_anonymizer.entities import OperatorConfig

            ops = {r.entity_type: OperatorConfig("replace", {"new_value": f"<{r.entity_type}>"}) for r in results}
            out = anonymizer.anonymize(text=text, analyzer_results=results, operators=ops)
            return {"text": out.text, "entities": [{"kind": r.entity_type, "start": r.start, "end": r.end} for r in sorted(results, key=lambda r: r.start)], "engine": "presidio"}
        except Exception:
            pass
    spans: list[tuple[int, int, str]] = []
    for kind, rx in _FALLBACK:
        for m in rx.finditer(text):
            if kind == "PHONE_NUMBER" and len(re.sub(r"\D", "", m.group(0))) < 8:
                continue
            spans.append((m.start(), m.end(), kind))
    spans.sort()
    merged: list[tuple[int, int, str]] = []
    for s in spans:
        if merged and s[0] < merged[-1][1]:
            continue
        merged.append(s)
    out, last = [], 0
    for s, e, k in merged:
        out.append(text[last:s])
        out.append(f"<{k}>")
        last = e
    out.append(text[last:])
    return {"text": "".join(out), "entities": [{"kind": k, "start": s, "end": e} for s, e, k in merged], "engine": "regex"}
