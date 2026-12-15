"""Render a persisted assistant message as a downloadable reply."""

import hashlib
import re
import unicodedata
from collections.abc import Mapping, Sequence
from typing import Any, Literal
from urllib.parse import quote

from alcuin_documents import DOCX_MEDIA_TYPE, export_artifact_docx, export_artifact_markdown
from fastapi import Response

Locale = Literal["en", "zh"]


def reply_title(content: str, locale: Locale) -> str:
    fallback = "Alcuin 回复" if locale == "zh" else "Alcuin reply"
    # Only a leading plain ATX heading can become a document name. In particular,
    # Markdown links, private locators and invisible format controls stay out.
    heading = re.fullmatch(r" {0,3}#{1,6}[ \t]+(.+)", content.lstrip("\r\n").partition("\n")[0].rstrip("\r"))
    if heading is None:
        return fallback
    title = re.sub(r"[ \t]+#+[ \t]*$", "", heading[1]).strip()
    if not title or len(title) > 100 or not any(ch.isalnum() for ch in title):
        return fallback
    if any(not (ch.isalnum() or unicodedata.category(ch).startswith("M")
                or ch in " -–—.,!'’()，。！？、（）《》：") for ch in title):
        return fallback
    if len(title.encode("utf-8")) > 240:
        return fallback
    return title


def reply_text(message: Mapping[str, Any]) -> str:
    return "".join(part["text"] for part in message["parts"]
                   if part.get("type") == "text" and isinstance(part.get("text"), str))


def public_reply_sources(citations: Sequence[Mapping[str, Any]]) -> list[Mapping[str, Any]]:
    public_sources = []
    for citation in citations:
        metadata = citation.get("metadata")
        locator = str(citation.get("locator") or citation.get("url") or "")
        if (citation.get("source") == "answer_quote"
                or (isinstance(metadata, Mapping) and metadata.get("kind") in ("conversation_message", "human_answer", "answer_quote"))
                or locator.lower().startswith(("conversation:", "answer:"))) and "snippet" in citation:
            citation = dict(citation)
            excerpt = citation.pop("snippet")
            # Keep conflicting snapshots distinguishable without giving the renderer their text.
            citation["_excerpt_digest"] = hashlib.sha256(str(excerpt).encode("utf-8")).hexdigest()
        public_sources.append(citation)
    return public_sources


def download_reply(
    content: str, output_format: str, locale: Locale, status: str,
    citations: Sequence[Mapping[str, Any]],
) -> Response:
    public_sources = public_reply_sources(citations)
    title = reply_title(content, locale)
    notice = None
    if status in {"cancelled", "failed"}:
        notice = {
            "en": {"cancelled": "Incomplete reply (run cancelled).", "failed": "Incomplete reply (run failed)."},
            "zh": {"cancelled": "回复不完整（运行已取消）。", "failed": "回复不完整（运行失败）。"},
        }[locale][status]
    if output_format == "docx":
        data = export_artifact_docx(title=title, content=content, media_type="text/markdown",
                                    citations=public_sources, locale=locale, incomplete_notice=notice)
    else:
        data = export_artifact_markdown(content, citations=public_sources, locale=locale, incomplete_notice=notice).encode("utf-8")
    return attachment_response(data, title, output_format, "alcuin-reply")


def attachment_response(data: bytes, title: str, output_format: str, fallback: str) -> Response:
    media_type = DOCX_MEDIA_TYPE if output_format == "docx" else "text/markdown; charset=utf-8"
    basename = re.sub(r'[<>:"/\\|?*]', "-", title).strip(" .")
    if not basename or len(basename.encode("utf-8")) > 240:
        basename = fallback
    if re.fullmatch(r"(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?", basename, re.I):
        basename = f"Alcuin {basename}"
    filename = quote(f"{basename}.{output_format}", safe="")
    return Response(data, media_type=media_type, headers={
        "Content-Disposition": f"attachment; filename=\"{fallback}.{output_format}\"; filename*=UTF-8''{filename}",
        "Cache-Control": "private, no-store",
    })
