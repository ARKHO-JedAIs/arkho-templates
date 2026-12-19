"""Blocks, sections and chunks of an extracted document. No model is involved here.

A block is a heading, a paragraph, a list or a table (a run of lines, never cut in the middle). Sections
come from the headings (or the forced marks of PDFs and sheets); the structuring model later groups the
blocks of one section into fragments, and the code cuts each fragment's text from the source.
"""
import math
import re
from dataclasses import dataclass

CHARS_PER_TOKEN = 3.5
HEADING = re.compile(r"^(#{1,6})\s+(\S.*)$")
LIST_ITEM = re.compile(r"^\s*(?:[-*+]|\d{1,3}[.)])\s+")
SECTION_MAX_HEADING_LEVEL = 3
MIN_SECTION_CHARS = 400
MAX_SECTION_CHARS = 9000
MAX_SECTIONS = 400
DEFAULT_CHUNK_TOKENS = 650
RECORDS_PER_SECTION = 100

INPUT_PRICE_PER_MILLION = 0.10
OUTPUT_PRICE_PER_MILLION = 0.50


class OutlineError(Exception):
    pass


@dataclass
class Block:
    index: int  # 1-based, the number the model sees
    start: int
    end: int
    kind: str  # heading | paragraph | list | table
    level: int = 0

    def text(self, source: str) -> str:
        return source[self.start : self.end]


def tokens_of(chars: int) -> int:
    return math.ceil(chars / CHARS_PER_TOKEN)


def split_blocks(source: str, start: int = 0, end: int | None = None) -> list[Block]:
    """The blocks of ``source[start:end]`` with offsets into ``source``."""
    end = len(source) if end is None else end
    blocks: list[Block] = []
    position = start
    last_end = start
    current: Block | None = None

    def close(upto: int) -> None:
        nonlocal current
        if current is not None:
            current.end = upto
            blocks.append(current)
            current = None

    for line in source[start:end].split("\n"):
        line_start, line_end = position, position + len(line)
        position = line_end + 1
        if not line.strip():
            close(last_end)
            continue
        heading = HEADING.match(line)
        is_table = line.lstrip().startswith("|")
        is_list = bool(LIST_ITEM.match(line)) and not is_table
        kind = "heading" if heading else "table" if is_table else "list" if is_list else "paragraph"
        continues = current is not None and (
            (kind == current.kind == "table")
            or (kind == current.kind == "list")
            or (kind == "paragraph" and current.kind == "paragraph")
            or (kind == "paragraph" and current.kind == "list" and line.startswith((" ", "\t")))
        )
        if not continues:
            close(last_end if current is not None else line_start)
            current = Block(index=len(blocks) + 1, start=line_start, end=line_end, kind=kind, level=len(heading.group(1)) if heading else 0)
        last_end = line_end
    if current is not None:
        close(last_end)
    for number, block in enumerate(blocks, start=1):
        block.index = number
    return blocks


def _paragraph_cuts(text: str, start: int, end: int, limit: int) -> list[tuple[int, int]]:
    """Cut ``[start, end)`` into pieces of at most ``limit`` chars, at paragraph, line or sentence ends."""
    pieces = []
    while end - start > limit:
        window = text[start : start + limit]
        cut = max(window.rfind("\n\n"), window.rfind("\n"), -1)
        if cut < limit // 3:
            sentence = max(window.rfind(". "), window.rfind("? "), window.rfind("! "))
            cut = sentence + 1 if sentence >= limit // 3 else window.rfind(" ")
        if cut < limit // 3:
            cut = limit
        pieces.append((start, start + cut))
        start += cut
        while start < end and text[start] in " \n":
            start += 1
    if end > start:
        pieces.append((start, end))
    return pieces


def build_sections(extracted, title: str = "") -> list[dict]:
    """The outline: ``[{index, title, level, start, end}]`` over the extracted text."""
    text = extracted.text
    if not text.strip():
        raise OutlineError("El documento no tiene texto")
    if extracted.kind in ("rows", "faq"):
        sections = _record_sections(extracted, title)
        for number, section in enumerate(sections):
            section["index"] = number
        return sections
    boundaries: list[tuple[int, str, int]] = []
    for mark in extracted.marks:
        boundaries.append((mark["offset"], mark["title"], mark.get("level", 1)))
    for block in split_blocks(text):
        if block.kind == "heading" and block.level <= SECTION_MAX_HEADING_LEVEL:
            heading = HEADING.match(text[block.start : block.end])
            boundaries.append((block.start, heading.group(2).strip(), block.level))
    boundaries.sort(key=lambda item: item[0])
    unique: list[tuple[int, str, int]] = []
    for item in boundaries:
        if unique and unique[-1][0] == item[0]:
            # A heading right at a page start wins over the page label.
            if item[1] and not item[1].startswith("Página "):
                unique[-1] = item
            continue
        unique.append(item)
    if not unique or unique[0][0] > 0:
        unique.insert(0, (0, title or "Inicio", 1))
    sections = []
    for number, (offset, name, level) in enumerate(unique):
        end = unique[number + 1][0] if number + 1 < len(unique) else len(text)
        if text[offset:end].strip():
            sections.append({"title": name[:200], "level": level, "start": offset, "end": end})
    sections = _merge_small(text, sections)
    sections = _split_large(text, sections)
    if len(sections) > MAX_SECTIONS:
        raise OutlineError(f"El documento tiene demasiadas secciones ({len(sections)}, máximo {MAX_SECTIONS})")
    for number, section in enumerate(sections):
        section["index"] = number
    return sections


def _merge_small(text: str, sections: list[dict]) -> list[dict]:
    merged: list[dict] = []
    for section in sections:
        if merged and (len(text[merged[-1]["start"] : merged[-1]["end"]].strip()) < MIN_SECTION_CHARS):
            merged[-1]["end"] = section["end"]
        else:
            merged.append(dict(section))
    if len(merged) > 1 and len(text[merged[-1]["start"] : merged[-1]["end"]].strip()) < MIN_SECTION_CHARS:
        last = merged.pop()
        merged[-1]["end"] = last["end"]
    return merged


def _split_large(text: str, sections: list[dict]) -> list[dict]:
    out = []
    for section in sections:
        if section["end"] - section["start"] <= MAX_SECTION_CHARS:
            out.append(section)
            continue
        cuts = _paragraph_cuts(text, section["start"], section["end"], MAX_SECTION_CHARS)
        for part, (start, end) in enumerate(cuts, start=1):
            title = section["title"] if part == 1 else f"{section['title']} (parte {part})"
            out.append({"title": title[:200], "level": section["level"], "start": start, "end": end})
    return out


def _record_sections(extracted, title: str) -> list[dict]:
    """Rows and question-answer pairs: groups of records, a sheet at a time."""
    records = extracted.records
    marks = extracted.marks or [{"offset": 0, "title": title or "Preguntas y respuestas", "level": 1}]
    sections = []
    for number, mark in enumerate(marks):
        limit = marks[number + 1]["offset"] if number + 1 < len(marks) else len(extracted.text) + 1
        mine = [r for r in records if mark["offset"] <= r["start"] < limit]
        for first in range(0, len(mine), RECORDS_PER_SECTION):
            group = mine[first : first + RECORDS_PER_SECTION]
            label = mark["title"] if len(mine) <= RECORDS_PER_SECTION else f"{mark['title']} ({first + 1}-{first + len(group)})"
            sections.append({"title": label[:200], "level": 1, "start": group[0]["start"], "end": group[-1]["end"]})
    return sections


def chunk_blocks(blocks: list[Block], target_chars: int) -> list[tuple[int, int]]:
    """Group consecutive blocks into fragments of about ``target_chars``: (first, last) block positions.

    A heading stays with what follows it and tables and lists are never split; this is the model-free
    fallback and the way to fill what the model left out.
    """
    groups: list[tuple[int, int]] = []
    first = 0
    size = 0
    for position, block in enumerate(blocks):
        length = block.end - block.start
        starts_new_topic = block.kind == "heading" and position > first
        if position > first and (size + length > target_chars or (starts_new_topic and size >= target_chars // 3)):
            groups.append((first, position - 1))
            first, size = position, 0
        size += length
    if blocks:
        groups.append((first, len(blocks) - 1))
    return groups


def estimate_cost(input_tokens: int, output_tokens: int) -> dict:
    cost = input_tokens / 1_000_000 * INPUT_PRICE_PER_MILLION + output_tokens / 1_000_000 * OUTPUT_PRICE_PER_MILLION
    return {"inputTokens": input_tokens, "outputTokens": output_tokens, "costUsd": round(cost, 4)}


def estimate_section(chars: int, reformat: bool = False) -> tuple[int, int]:
    base = tokens_of(chars)
    input_tokens = base + base // 8 + 450
    output_tokens = int(base * 1.1) + 120 if reformat else max(250, int(base * 0.25))
    return input_tokens, output_tokens


def estimate_sections(char_counts: list[int], reformat: bool = False) -> dict:
    total_in = total_out = 0
    for chars in char_counts:
        tokens_in, tokens_out = estimate_section(chars, reformat)
        total_in += tokens_in
        total_out += tokens_out
    return estimate_cost(total_in, total_out)
