# magnet-ml: Python 3.12, FastAPI, uvicorn. Non-root user. Two stages: the builder compiles wheels (gcc) and downloads models, the runtime image has no compiler.
# Build args:
#   ML_PROFILE=heavy  adds Docling (layout, tables, scans), LLM Guard (prompt-injection model), Unstructured, spaCy en_core_web_lg for Presidio and bakes the
#            models into /srv/models (CPU torch, a few GB). ML_PROFILE=light (default) is the light image: pdfminer, pypdfium2, python-docx, Tesseract
#            (English + Hindi), Presidio with en_core_web_sm, pillow-heif.
#   OFFICE=1 (default) adds LibreOffice Writer for legacy .doc (about 400 MB); OFFICE=0 leaves it out (legacy DOC then falls back to raw text).
# The same variable is the runtime switch: ML_PROFILE=light|heavy|auto (the image sets it to the build value; auto = heavy when the heavy
# libraries are installed). A heavy image started with ML_PROFILE=light behaves like the light one; /health reports the profile in use, which the Node client reads to pick the engines.
# Models are baked into /srv/models and loaded lazily on first use. Mount a named volume at /srv/models: Docker fills an empty volume from the
# image, so the cache survives rebuilds and no model is downloaded at run time. Run it with a memory limit (docker-compose.prod.yml).
FROM python:3.12-slim-bookworm AS builder
ARG ML_PROFILE=light
ENV PIP_NO_CACHE_DIR=1 HF_HOME=/opt/models NLTK_DATA=/opt/models/nltk_data
RUN apt-get update && apt-get install -y --no-install-recommends build-essential && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY requirements.txt requirements-heavy.txt constraints-heavy.txt ./
RUN python -m venv /opt/venv && /opt/venv/bin/pip install --upgrade pip \
    && /opt/venv/bin/pip install -r requirements.txt \
    && /opt/venv/bin/pip install https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl \
    && if [ "$ML_PROFILE" = "heavy" ]; then /opt/venv/bin/pip install -r requirements-heavy.txt -c constraints-heavy.txt \
       && /opt/venv/bin/pip install https://github.com/explosion/spacy-models/releases/download/en_core_web_lg-3.8.0/en_core_web_lg-3.8.0-py3-none-any.whl; fi
COPY app/prefetch.py ./prefetch.py
RUN mkdir -p /opt/models && if [ "$ML_PROFILE" = "heavy" ]; then /opt/venv/bin/python prefetch.py; fi

FROM python:3.12-slim-bookworm
ARG OFFICE=1
ARG ML_PROFILE=light
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HF_HOME=/srv/models NLTK_DATA=/srv/models/nltk_data OMP_NUM_THREADS=2 PATH=/opt/venv/bin:$PATH \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 DOCLING_ARTIFACTS_PATH=/srv/models/docling
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng tesseract-ocr-hin libgl1 libglib2.0-0 fonts-dejavu-core \
    && if [ "$OFFICE" = "1" ]; then apt-get install -y --no-install-recommends libreoffice-writer-nogui 2>/dev/null || apt-get install -y --no-install-recommends libreoffice-writer; fi \
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder /opt/venv /opt/venv
COPY --from=builder /opt/models /srv/models
WORKDIR /srv
COPY app ./app
RUN useradd --system --uid 10001 --create-home --home-dir /home/mlsvc mlsvc && mkdir -p /srv/models && chown -R mlsvc /srv/models
USER mlsvc
ENV ML_PROFILE=${ML_PROFILE} MAGNET_ML_DOCLING=auto MAGNET_ML_CONCURRENCY=2 MAGNET_ML_SPACY_MODEL=auto
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3).status==200 else 1)"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
