"""magnet-ml: the small Python service for document parsing, injection scanning and PII redaction. Internal network only.

POST /parse   {filename, contentType, dataBase64} -> {text, pages, layout, hidden, metadata, parser, ocr, kind, ms, ...}
POST /scan    {text} -> {flags:[{kind, patternId, score, channel, excerpt}], patternVersion, llmGuard}
POST /redact  {text, language?} -> {text, entities, engine}
GET  /health  {status, version, engines}
Heavy models (Docling, LLM Guard, Presidio's spaCy model) load on first use. At most MAGNET_ML_CONCURRENCY (default 2) parses run at once;
the rest wait, so memory stays bounded.
"""

from __future__ import annotations

import base64
import binascii
import os
from threading import BoundedSemaphore
from typing import Any, Optional

from fastapi import FastAPI
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from . import parsers, profile, redact as redact_mod, scanner

VERSION = "0.3.0"

app = FastAPI(title="magnet-ml", version=VERSION, docs_url=None, redoc_url=None)
_slots = BoundedSemaphore(int(os.environ.get("MAGNET_ML_CONCURRENCY", "2")))


class ParseRequest(BaseModel):
    filename: str = ""
    contentType: str = ""
    dataBase64: str = Field(min_length=1)
    # auto: the service decides (Docling for columns, tables, scans when the heavy profile is on). fast: light readers only (the Node side
    # retries with this when a heavy parse times out). heavy: Docling for every PDF, DOCX and image.
    mode: str = "auto"


class ScanRequest(BaseModel):
    text: str
    useModel: bool = True


class RedactRequest(BaseModel):
    text: str
    language: Optional[str] = "en"


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "version": VERSION,
        "profile": profile.effective(),
        "profileRequested": profile.requested(),
        "heavy": profile.heavy(),
        "capabilities": {
            "parseModes": ["auto", "fast", "heavy"] if profile.heavy() else ["auto", "fast"],
            "llmGuard": scanner.llm_guard_available(load=False),
            "presidioModel": profile.spacy_model(),
        },
        "engines": parsers.engines(),
        "patternVersion": scanner.PATTERN_VERSION,
    }


def _err(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": message, "code": code})


@app.post("/parse")
async def parse(req: ParseRequest):
    try:
        data = base64.b64decode(req.dataBase64, validate=False)
    except (binascii.Error, ValueError):
        return _err(400, "bad_base64", "The file data is not valid base64")

    def work() -> dict[str, Any]:
        with _slots:
            return parsers.parse(data, req.filename, req.mode)

    try:
        res = await run_in_threadpool(work)
    except parsers.ParseError as e:
        return _err(422, e.code, str(e))
    hid = res.pop("findings", [])
    return {
        "text": res.pop("text"),
        "pages": res.pop("pages", 1),
        "layout": res.pop("blocks", []),
        "hidden": hid,
        **res,
    }


@app.post("/scan")
async def scan(req: ScanRequest):
    return await run_in_threadpool(scanner.scan, req.text[:400_000], req.useModel)


@app.post("/redact")
async def redact(req: RedactRequest):
    return await run_in_threadpool(redact_mod.redact, req.text[:400_000], req.language or "en")
