"""Checks, by code and without a model, that a fragment says nothing its source does not say.

``verify(text, source)`` returns the checks and the state they give: ``blocked`` when something is not
in the source (a number, an email, a URL, a code), ``review`` when a softer check fails (a proper name,
a sentence that barely appears in the source, size, duplicate) and ``verified`` when all pass.
"""
import re

MIN_CHARS = 20
MAX_CHARS = 4200
OVERLAP_THRESHOLD = 0.8
OVERLAP_THRESHOLD_STRICT = 0.9

NUMBER = re.compile(r"\d+(?:[.,]\d+)*")
EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
URL = re.compile(r"https?://[^\s<>\")\]]+|www\.[^\s<>\")\]]+", re.IGNORECASE)
CODE = re.compile(r"\b(?=[A-Z0-9-]*\d)(?=[A-Z0-9-]*[A-Z])[A-Z0-9][A-Z0-9-]{2,}\b")
WORD = re.compile(r"[^\W_]+", re.UNICODE)
SENTENCE_END = re.compile(r"(?<=[.!?;:])\s+|\n+")
CAPITALIZED = re.compile(r"^[A-ZÁÉÍÓÚÑÜ][a-záéíóúñü]{2,}$")

# Capitalized words that are not names even in the middle of a sentence.
NOT_NAMES = {"No", "Sí"}


def _digits(token: str) -> str:
    return re.sub(r"[.,]", "", token)


def _strip_trailing(url: str) -> str:
    return url.rstrip(".,;:!?)")


def _words(text: str) -> list[str]:
    return [word.lower() for word in WORD.findall(text)]


def _trigrams(words: list[str]) -> set[tuple]:
    return {tuple(words[i : i + 3]) for i in range(len(words) - 2)}


def check_numbers(text: str, source: str) -> dict:
    source_raw = set(NUMBER.findall(source))
    source_digits = {_digits(token) for token in source_raw}
    missing = []
    for token in dict.fromkeys(NUMBER.findall(text)):
        if token in source_raw or _digits(token) in source_digits:
            continue
        trimmed = token.rstrip(".,")
        if trimmed in source_raw or _digits(trimmed) in source_digits:
            continue
        missing.append(token)
    if missing:
        return {"type": "numbers", "ok": False, "detail": "No están en el original: " + ", ".join(missing[:6])}
    return {"type": "numbers", "ok": True, "detail": "Todos los números aparecen en el original"}


def _hard_entities(text: str, source: str) -> list[str]:
    lowered = source.lower()
    found = [m.group(0) for m in EMAIL.finditer(text)]
    found += [_strip_trailing(m.group(0)) for m in URL.finditer(text)]
    found += [m.group(0) for m in CODE.finditer(text)]
    return [item for item in dict.fromkeys(found) if item.lower() not in lowered]


def _names(text: str) -> list[str]:
    names = []
    for sentence in SENTENCE_END.split(text):
        words = WORD.findall(sentence)
        # The first word of a sentence is capitalized anyway; a name is judged only inside.
        for word in words[1:]:
            if CAPITALIZED.match(word) and word not in NOT_NAMES:
                names.append(word)
    return list(dict.fromkeys(names))


def check_entities(text: str, source: str) -> tuple[dict, bool]:
    """The check and whether what failed is hard (an email, URL or code: not in the source at all)."""
    hard = _hard_entities(text, source)
    if hard:
        return {"type": "entities", "ok": False, "detail": "No están en el original: " + ", ".join(hard[:6])}, True
    source_words = set(_words(source))
    unknown = [name for name in _names(text) if name.lower() not in source_words]
    if unknown:
        return {"type": "entities", "ok": False, "detail": "Nombres que no están en el original: " + ", ".join(unknown[:6])}, False
    return {"type": "entities", "ok": True, "detail": "Correos, enlaces, códigos y nombres aparecen en el original"}, False


def check_overlap(text: str, source: str, threshold: float) -> dict:
    source_words = _words(source)
    source_trigrams = _trigrams(source_words)
    source_set = set(source_words)
    worst, worst_sentence = 1.0, ""
    for sentence in SENTENCE_END.split(text):
        words = _words(sentence)
        if len(words) < 2:
            continue
        if len(words) < 3:
            ratio = sum(1 for word in words if word in source_set) / len(words)
        else:
            grams = _trigrams(words)
            ratio = len(grams & source_trigrams) / len(grams)
        if ratio < worst:
            worst, worst_sentence = ratio, sentence.strip()
    if worst < threshold:
        return {
            "type": "overlap",
            "ok": False,
            "detail": f"Una frase coincide solo en {round(worst * 100)}% con el original: «{worst_sentence[:100]}»",
        }
    return {"type": "overlap", "ok": True, "detail": "Cada frase coincide con el original"}


def check_size(text: str) -> tuple[dict, bool]:
    length = len(text.strip())
    if length == 0:
        return {"type": "size", "ok": False, "detail": "El fragmento está vacío"}, True
    if length < MIN_CHARS:
        return {"type": "size", "ok": False, "detail": f"Muy corto ({length} caracteres)"}, False
    if length > MAX_CHARS:
        return {"type": "size", "ok": False, "detail": f"Muy largo ({length} caracteres, máximo recomendado {MAX_CHARS})"}, False
    return {"type": "size", "ok": True, "detail": f"{length} caracteres"}, False


def normalize(text: str) -> str:
    return " ".join(_words(text))


def check_duplicate(text: str, others: list[str]) -> dict:
    mine = normalize(text)
    if mine and any(normalize(other) == mine for other in others):
        return {"type": "duplicate", "ok": False, "detail": "Hay otro fragmento con el mismo texto"}
    return {"type": "duplicate", "ok": True, "detail": "No se repite"}


def verify(text: str, source: str, *, strict: bool = False, others: list[str] | None = None) -> tuple[list[dict], str]:
    """``(checks, state)`` for ``text`` against ``source``. ``strict`` (rewritten text) also blocks unknown names."""
    numbers = check_numbers(text, source)
    entities, hard = check_entities(text, source)
    overlap = check_overlap(text, source, OVERLAP_THRESHOLD_STRICT if strict else OVERLAP_THRESHOLD)
    size, empty = check_size(text)
    duplicate = check_duplicate(text, others or [])
    checks = [numbers, entities, overlap, size, duplicate]
    if empty or not numbers["ok"] or (not entities["ok"] and (hard or strict)):
        return checks, "blocked"
    if any(not check["ok"] for check in checks):
        return checks, "review"
    return checks, "verified"
