"""Build-time model download for the heavy image (run once by the Dockerfile with HEAVY=1; also `python -m app.prefetch` to refresh a volume).
Everything lands under $HF_HOME (docling layout + TableFormer, the LLM Guard prompt-injection model) and $NLTK_DATA (tokenisers used by
LLM Guard and Unstructured). At run time HF_HUB_OFFLINE=1, so no model is ever fetched from the internet by a running container."""

from __future__ import annotations

import inspect
import os
from pathlib import Path


def main() -> None:
    root = Path(os.environ.get("HF_HOME", "/opt/models"))
    root.mkdir(parents=True, exist_ok=True)

    import nltk

    nd = os.environ.get("NLTK_DATA", str(root / "nltk_data"))
    Path(nd).mkdir(parents=True, exist_ok=True)
    for pkg in ("punkt", "punkt_tab", "averaged_perceptron_tagger_eng", "averaged_perceptron_tagger"):
        nltk.download(pkg, download_dir=nd, quiet=True)

    from docling.utils.model_downloader import download_models

    params = inspect.signature(download_models).parameters
    want = {"output_dir": root / "docling", "progress": False, "with_layout": True, "with_tableformer": True}
    for off in ("with_code_formula", "with_picture_classifier", "with_smolvlm", "with_granitedocling", "with_granite_vision", "with_easyocr", "with_rapidocr"):
        if off in params:
            want[off] = False
    download_models(**{k: v for k, v in want.items() if k in params})

    from llm_guard.input_scanners import PromptInjection

    PromptInjection(threshold=0.8)  # downloads the model into the HF cache and proves it loads
    print("prefetch done")


if __name__ == "__main__":
    main()
