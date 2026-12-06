"""Prints the text of a Word document with all tracked changes accepted: one line per paragraph.

Usage: .venv/bin/python tools/accept-changes.py <file.doc>

LibreOffice converts the file to .docx; in word/document.xml, deletions (w:del, w:moveFrom, w:delText) are dropped,
insertions (w:ins, w:moveTo) are kept as plain text, and the w:t text of each w:p is joined.
"""
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
DELETED = {W + "del", W + "moveFrom", W + "delText"}


def to_docx(doc: Path, out_dir: Path) -> Path:
    # A private profile, so a LibreOffice window the user has open doesn't take over the conversion.
    profile = (out_dir / "profile").as_uri()
    subprocess.run(
        ["soffice", f"-env:UserInstallation={profile}", "--headless", "--convert-to", "docx", "--outdir", str(out_dir), str(doc)],
        check=True,
        capture_output=True,
        timeout=180,
    )
    return out_dir / (doc.stem + ".docx")


def paragraphs(el: ET.Element, out: list[str], buf: list[str] | None = None) -> None:
    """Appends the accepted text of each w:p under el to out, in document order (w:ins / w:moveTo are walked through)."""
    if el.tag in DELETED:
        return
    if el.tag == W + "p":
        own: list[str] = []
        for child in el:
            paragraphs(child, out, own)
        out.append("".join(own))
        return
    if el.tag == W + "t" and buf is not None:
        buf.append(el.text or "")
    for child in el:
        paragraphs(child, out, buf)


def main() -> None:
    doc = Path(sys.argv[1]).resolve()
    with tempfile.TemporaryDirectory() as tmp:
        with zipfile.ZipFile(to_docx(doc, Path(tmp))) as z:
            root = ET.fromstring(z.read("word/document.xml"))
    lines: list[str] = []
    paragraphs(root, lines)
    sys.stdout.buffer.write(("\n".join(lines) + "\n").encode("utf-8"))


main()
