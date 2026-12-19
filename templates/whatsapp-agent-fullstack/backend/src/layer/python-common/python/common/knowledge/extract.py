"""Text out of the files the knowledge base accepts. Standard library only, plus pypdf (vendored with the Lambda).

Every extractor returns an ``Extracted``: the document as plain text or Markdown, the places where a
section is forced to start (PDF pages, spreadsheet sheets) and, for rows and question-answer pairs,
the span of every record, because those are never split.
"""
import csv
import io
import re
import zipfile
from dataclasses import dataclass, field
from html.parser import HTMLParser
from xml.etree import ElementTree

MAX_FILE_BYTES = 20 * 1024 * 1024
MAX_TEXT_CHARS = 1_500_000
MAX_PDF_PAGES = 300
MAX_ROWS = 3000
MAX_VISION_BYTES = 4_500_000
SCANNED_CHARS_PER_PAGE = 25

TEXT_EXTENSIONS = {"txt", "md", "markdown", "text"}
HTML_EXTENSIONS = {"html", "htm"}
IMAGE_FORMATS = {"png": "png", "jpg": "jpeg", "jpeg": "jpeg", "webp": "webp", "gif": "gif"}
SUPPORTED_EXTENSIONS = TEXT_EXTENSIONS | HTML_EXTENSIONS | {"docx", "pdf", "csv", "xlsx"} | set(IMAGE_FORMATS)


class ExtractError(Exception):
    """The file cannot be read; the message is safe to show."""


@dataclass
class Extracted:
    text: str
    kind: str = "prose"  # prose | rows | faq
    marks: list[dict] = field(default_factory=list)  # {"offset", "title", "level"}
    records: list[dict] = field(default_factory=list)  # {"start", "end", "title"}
    method: str = "text"  # text | vision


def extension_of(file_name: str) -> str:
    return file_name.rsplit(".", 1)[-1].lower() if "." in (file_name or "") else ""


def clean_text(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n").replace("\x00", "").replace(" ", " ")
    text = re.sub(r"[ \t]+\n", "\n", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip("\n")


def decode(data: bytes) -> str:
    for encoding in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise ExtractError("El archivo no es texto legible")


def check_size(text: str) -> str:
    if len(text) > MAX_TEXT_CHARS:
        raise ExtractError(f"El documento es demasiado largo ({len(text)} caracteres, máximo {MAX_TEXT_CHARS})")
    return text


class _Markdown(HTMLParser):
    SKIP = {"script", "style", "head", "noscript", "svg"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []
        self.skip = 0
        self.row: list[str] | None = None
        self.cell: list[str] | None = None

    def _text(self, value: str) -> None:
        target = self.cell if self.cell is not None else self.out
        target.append(value)

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.skip += 1
        elif tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
            self.out.append("\n\n" + "#" * int(tag[1]) + " ")
        elif tag in ("p", "div", "section", "article", "ul", "ol", "pre", "blockquote"):
            self.out.append("\n\n")
        elif tag == "br":
            self._text("\n")
        elif tag == "li":
            self.out.append("\n- ")
        elif tag == "tr":
            self.row = []
        elif tag in ("td", "th"):
            self.cell = []

    def handle_endtag(self, tag):
        if tag in self.SKIP:
            self.skip = max(0, self.skip - 1)
        elif tag in ("h1", "h2", "h3", "h4", "h5", "h6", "p", "div", "pre", "blockquote"):
            self.out.append("\n\n")
        elif tag in ("td", "th") and self.cell is not None and self.row is not None:
            self.row.append(re.sub(r"\s+", " ", "".join(self.cell)).strip())
            self.cell = None
        elif tag == "tr" and self.row is not None:
            if any(self.row):
                self.out.append("\n| " + " | ".join(self.row) + " |")
            self.row = None
        elif tag == "table":
            self.out.append("\n\n")

    def handle_data(self, data):
        if not self.skip:
            self._text(re.sub(r"[ \t\r\n]+", " ", data))


def from_html(raw: str) -> str:
    parser = _Markdown()
    parser.feed(raw)
    lines = [re.sub(r"[ \t]+", " ", line).strip() if not line.startswith("|") else line for line in "".join(parser.out).split("\n")]
    return clean_text("\n".join(lines))


W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
HEADING_STYLE = re.compile(r"^(?:heading|ttulo|titulo|título)\s*(\d)$", re.IGNORECASE)


def _style_names(archive: zipfile.ZipFile) -> dict[str, str]:
    try:
        root = ElementTree.fromstring(archive.read("word/styles.xml"))
    except (KeyError, ElementTree.ParseError):
        return {}
    names = {}
    for style in root.iter(f"{W}style"):
        name = style.find(f"{W}name")
        if name is not None:
            names[style.get(f"{W}styleId", "")] = name.get(f"{W}val", "")
    return names


def _paragraph_text(paragraph) -> str:
    parts = []
    for node in paragraph.iter():
        if node.tag == f"{W}t" and node.text:
            parts.append(node.text)
        elif node.tag in (f"{W}tab", f"{W}br"):
            parts.append(" ")
    return re.sub(r"\s+", " ", "".join(parts)).strip()


def _heading_level(paragraph, names: dict[str, str]) -> int:
    props = paragraph.find(f"{W}pPr")
    if props is None:
        return 0
    style = props.find(f"{W}pStyle")
    if style is not None:
        style_id = style.get(f"{W}val", "")
        name = names.get(style_id, style_id)
        match = HEADING_STYLE.match(name.strip()) or HEADING_STYLE.match(style_id.strip())
        if match:
            return min(int(match.group(1)), 6)
        if name.strip().lower() in ("title", "título", "titulo"):
            return 1
    outline = props.find(f"{W}outlineLvl")
    if outline is not None and outline.get(f"{W}val", "").isdigit():
        return min(int(outline.get(f"{W}val")) + 1, 6)
    return 0


def from_docx(data: bytes) -> str:
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
        root = ElementTree.fromstring(archive.read("word/document.xml"))
    except (zipfile.BadZipFile, KeyError, ElementTree.ParseError) as error:
        raise ExtractError("El archivo Word no se puede leer (¿está dañado o protegido?)") from error
    names = _style_names(archive)
    body = root.find(f"{W}body")
    blocks: list[str] = []
    for child in list(body) if body is not None else []:
        if child.tag == f"{W}p":
            text = _paragraph_text(child)
            if not text:
                continue
            level = _heading_level(child, names)
            if level:
                blocks.append("#" * level + " " + text)
            elif child.find(f"{W}pPr/{W}numPr") is not None:
                blocks.append("- " + text)
            else:
                blocks.append(text)
        elif child.tag == f"{W}tbl":
            rows = []
            for row in child.iter(f"{W}tr"):
                cells = [" ".join(filter(None, (_paragraph_text(p) for p in cell.iter(f"{W}p")))) for cell in row.findall(f"{W}tc")]
                if any(cells):
                    rows.append("| " + " | ".join(cells) + " |")
            if rows:
                blocks.append("\n".join(rows))
    # Consecutive list items stay together; everything else is a paragraph of its own.
    out: list[str] = []
    for block in blocks:
        if out and block.startswith("- ") and out[-1].startswith("- "):
            out[-1] += "\n" + block
        else:
            out.append(block)
    return clean_text("\n\n".join(out))


def _row_text(headers: list[str], values: list[str]) -> str:
    pairs = []
    for index, value in enumerate(values):
        value = re.sub(r"\s+", " ", str(value)).strip()
        if not value:
            continue
        header = headers[index] if index < len(headers) and headers[index] else f"Columna {index + 1}"
        pairs.append(f"{header}: {value}")
    return "; ".join(pairs)


def _rows_to_extracted(sheets: list[tuple[str, list[list[str]]]]) -> Extracted:
    text = ""
    marks, records = [], []
    total = 0
    for title, rows in sheets:
        rows = [row for row in rows if any(str(cell).strip() for cell in row)]
        if len(rows) < 2:
            continue
        headers = [re.sub(r"\s+", " ", str(cell)).strip() for cell in rows[0]]
        if text:
            text += "\n"
        marks.append({"offset": len(text), "title": title, "level": 1})
        for values in rows[1:]:
            line = _row_text(headers, values)
            if not line:
                continue
            total += 1
            if total > MAX_ROWS:
                raise ExtractError(f"La hoja tiene demasiadas filas (máximo {MAX_ROWS})")
            first = next((str(v).strip() for v in values if str(v).strip()), "")
            start = len(text)
            text += line + "\n"
            records.append({"start": start, "end": start + len(line), "title": first[:120]})
    if not records:
        raise ExtractError("El archivo no tiene filas con datos (la primera fila debe ser el encabezado)")
    return Extracted(text=text.rstrip("\n"), kind="rows", marks=marks, records=records)


def from_csv(raw: str, name: str) -> Extracted:
    sample = raw[:4096]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    rows = [list(row) for row in csv.reader(io.StringIO(raw), dialect)]
    return _rows_to_extracted([(name or "Datos", rows)])


S = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"


def _column_index(ref: str) -> int:
    letters = re.match(r"[A-Z]+", ref or "")
    index = 0
    for char in letters.group(0) if letters else "A":
        index = index * 26 + ord(char) - 64
    return index - 1


def from_xlsx(data: bytes) -> Extracted:
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
        workbook = ElementTree.fromstring(archive.read("xl/workbook.xml"))
    except (zipfile.BadZipFile, KeyError, ElementTree.ParseError) as error:
        raise ExtractError("El archivo Excel no se puede leer (¿está dañado o protegido?)") from error
    shared: list[str] = []
    if "xl/sharedStrings.xml" in archive.namelist():
        for item in ElementTree.fromstring(archive.read("xl/sharedStrings.xml")).iter(f"{S}si"):
            shared.append("".join(node.text or "" for node in item.iter(f"{S}t")))
    targets = {}
    if "xl/_rels/workbook.xml.rels" in archive.namelist():
        for rel in ElementTree.fromstring(archive.read("xl/_rels/workbook.xml.rels")):
            targets[rel.get("Id")] = rel.get("Target", "")
    sheets = []
    for sheet in workbook.iter(f"{S}sheet"):
        target = targets.get(sheet.get(f"{R}id"), "")
        path = target.lstrip("/") if target.startswith("/") else "xl/" + target
        if path not in archive.namelist():
            continue
        rows = []
        for row in ElementTree.fromstring(archive.read(path)).iter(f"{S}row"):
            values: dict[int, str] = {}
            for cell in row.findall(f"{S}c"):
                kind = cell.get("t")
                if kind == "inlineStr":
                    value = "".join(node.text or "" for node in cell.iter(f"{S}t"))
                else:
                    node = cell.find(f"{S}v")
                    value = node.text if node is not None and node.text is not None else ""
                    if kind == "s" and value.isdigit() and int(value) < len(shared):
                        value = shared[int(value)]
                values[_column_index(cell.get("r", ""))] = value
            if values:
                rows.append([values.get(i, "") for i in range(max(values) + 1)])
        sheets.append((sheet.get("name", "Hoja"), rows))
    return _rows_to_extracted(sheets)


def from_pdf(data: bytes, vision=None, name: str = "documento") -> Extracted:
    """Text of a PDF page by page; a PDF with almost no text is read as images by ``vision`` when there is one."""
    try:
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted:
            raise ExtractError("El PDF está protegido con contraseña")
        pages = reader.pages
        if len(pages) > MAX_PDF_PAGES:
            raise ExtractError(f"El PDF tiene {len(pages)} páginas (máximo {MAX_PDF_PAGES})")
        texts = [clean_text(page.extract_text() or "") for page in pages]
    except ExtractError:
        raise
    except Exception as error:  # noqa: BLE001 - pypdf raises many types for broken files
        raise ExtractError("El PDF no se puede leer (¿está dañado?)") from error
    if sum(len(t) for t in texts) >= SCANNED_CHARS_PER_PAGE * max(len(texts), 1):
        text, marks = "", []
        for number, page_text in enumerate(texts, start=1):
            if not page_text:
                continue
            if text:
                text += "\n\n"
            marks.append({"offset": len(text), "title": f"Página {number}", "level": 1})
            text += page_text
        return Extracted(text=check_size(text), marks=marks)
    if vision is None:
        raise ExtractError("El PDF no tiene texto (parece escaneado) y la lectura de imágenes no está disponible")
    if len(data) > MAX_VISION_BYTES:
        raise ExtractError("El PDF escaneado pesa más de 4,5 MB, que es lo máximo que se puede leer como imagen")
    text = clean_text(vision(data, "pdf", name))
    if not text:
        raise ExtractError("No se pudo leer texto en el PDF")
    return Extracted(text=check_size(text), method="vision")


def from_image(data: bytes, extension: str, vision, name: str) -> Extracted:
    if vision is None:
        raise ExtractError("La lectura de imágenes no está disponible")
    if len(data) > MAX_VISION_BYTES:
        raise ExtractError("La imagen pesa más de 4,5 MB")
    text = clean_text(vision(data, IMAGE_FORMATS[extension], name))
    if not text:
        raise ExtractError("No se pudo leer texto en la imagen")
    return Extracted(text=check_size(text), method="vision")


QUESTION = re.compile(r"^\s*(?:q|p|pregunta|question)\s*:\s*(.*)$", re.IGNORECASE)
ANSWER = re.compile(r"^\s*(?:a|r|respuesta|answer)\s*:\s*(.*)$", re.IGNORECASE)


def parse_faq(raw: str) -> Extracted:
    """``Q: ... / A: ...`` pairs separated by blank lines. A pair is one record and is never split."""
    text = clean_text(raw)
    records = []
    position = 0
    for block in re.split(r"\n\s*\n", text):
        start = text.find(block, position)
        position = start + len(block)
        lines = block.split("\n")
        question = QUESTION.match(lines[0])
        if not question or not any(ANSWER.match(line) for line in lines[1:]):
            raise ExtractError(f"Cada bloque debe empezar con «Q:» y tener una línea «A:». Revisa: «{block[:60]}»")
        records.append({"start": start, "end": start + len(block), "title": question.group(1).strip()[:120]})
    if not records:
        raise ExtractError("No hay preguntas y respuestas")
    return Extracted(text=check_size(text), kind="faq", records=records)


def extract(data: bytes, file_name: str, vision=None) -> Extracted:
    """The document in ``data`` as text. ``vision(bytes, format, name) -> markdown`` reads scans and images."""
    extension = extension_of(file_name)
    if extension not in SUPPORTED_EXTENSIONS:
        raise ExtractError(f"No se pueden leer archivos .{extension or 'sin extensión'}")
    if len(data) > MAX_FILE_BYTES:
        raise ExtractError("El archivo supera el máximo de 20 MB")
    if extension in TEXT_EXTENSIONS:
        return Extracted(text=check_size(clean_text(decode(data))))
    if extension in HTML_EXTENSIONS:
        return Extracted(text=check_size(from_html(decode(data))))
    if extension == "docx":
        return Extracted(text=check_size(from_docx(data)))
    if extension == "pdf":
        return from_pdf(data, vision, file_name)
    if extension == "csv":
        return from_csv(decode(data), file_name.rsplit(".", 1)[0])
    if extension == "xlsx":
        return from_xlsx(data)
    return from_image(data, extension, vision, file_name)

