"""Sandboxed LibreOffice conversion for legacy .doc (and anything else Writer can open). Each call gets a throw-away working directory and
profile, a cleared environment, CPU / memory / file limits and a hard timeout; the whole process group is killed on timeout. The container
has no network (compose internal network), so macros cannot phone home, and macros are disabled in the profile."""

from __future__ import annotations

import os
import resource
import shutil
import signal
import subprocess
import tempfile
from pathlib import Path

TIMEOUT_S = int(os.environ.get("MAGNET_ML_SOFFICE_TIMEOUT", "40"))
MEM_BYTES = int(os.environ.get("MAGNET_ML_SOFFICE_MEM_MB", "1536")) * 1024 * 1024


class ConvertError(Exception):
    pass


def available() -> str | None:
    return shutil.which("soffice") or shutil.which("libreoffice")


def _limits() -> None:
    os.setsid()
    resource.setrlimit(resource.RLIMIT_CPU, (TIMEOUT_S, TIMEOUT_S + 5))
    resource.setrlimit(resource.RLIMIT_AS, (MEM_BYTES, MEM_BYTES))
    resource.setrlimit(resource.RLIMIT_NOFILE, (256, 256))
    resource.setrlimit(resource.RLIMIT_FSIZE, (64 * 1024 * 1024, 64 * 1024 * 1024))


def convert_to_text(data: bytes, suffix: str = ".doc") -> str:
    exe = available()
    if not exe:
        raise ConvertError("LibreOffice is not installed in this image")
    work = Path(tempfile.mkdtemp(prefix="mlconv_"))
    try:
        src = work / f"in{suffix}"
        src.write_bytes(data)
        out = work / "out"
        out.mkdir()
        profile = work / "profile"
        env = {"HOME": str(work), "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", "TMPDIR": str(work)}
        cmd = [exe, f"-env:UserInstallation=file://{profile}", "--headless", "--norestore", "--nolockcheck", "--convert-to", "txt:Text (encoded):UTF8", "--outdir", str(out), str(src)]
        p = subprocess.Popen(cmd, cwd=work, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, preexec_fn=_limits)
        try:
            p.wait(timeout=TIMEOUT_S)
        except subprocess.TimeoutExpired:
            os.killpg(p.pid, signal.SIGKILL)
            p.wait()
            raise ConvertError(f"conversion took longer than {TIMEOUT_S} seconds")
        res = out / "in.txt"
        if p.returncode != 0 or not res.exists():
            raise ConvertError("LibreOffice could not read this file")
        return res.read_text("utf-8", "replace").lstrip("\ufeff")
    finally:
        shutil.rmtree(work, ignore_errors=True)
