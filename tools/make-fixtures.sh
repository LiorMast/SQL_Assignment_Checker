#!/usr/bin/env bash
# Builds the synthetic submission fixtures under fixtures/submissions/ (invented title and table names, no student data).
# Needs libreoffice, poppler-utils and zip. Run: bash tools/make-fixtures.sh
set -euo pipefail
OUT="$(cd "$(dirname "$0")/.." && pwd)/fixtures/submissions"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$OUT"

cat > "$TMP/ddl.txt" <<'TXT'
מערכת ספרייה לדוגמה
CREATE TABLE Widget (
  WidgetId INT PRIMARY KEY,
  Label VARCHAR(30) NOT NULL
);
CREATE TABLE Gadget (
  GadgetId INT PRIMARY KEY,
  WidgetId INT REFERENCES Widget(WidgetId)
);
TXT

lo() { # lo <format> <file> <outdir>
  soffice "-env:UserInstallation=file://$TMP/profile" --headless --convert-to "$1" --outdir "$3" "$2" >/dev/null
}

# ddl.pdf: a Hebrew title and a 2-table DDL
lo pdf "$TMP/ddl.txt" "$TMP"
cp "$TMP/ddl.pdf" "$OUT/ddl.pdf"

# image-ddl.pdf: the same page rendered to PNG and wrapped in a PDF, so it has no text layer
pdftoppm -r 110 -png -singlefile "$TMP/ddl.pdf" "$TMP/page"
lo pdf "$TMP/page.png" "$TMP"
cp "$TMP/page.pdf" "$OUT/image-ddl.pdf"

# docx-noext: a Word file saved without an extension
lo docx "$TMP/ddl.txt" "$TMP"
cp "$TMP/ddl.docx" "$OUT/docx-noext"

# with-sql.zip: a PDF and a .sql file
mkdir "$TMP/zipsrc"
{ cat "$TMP/ddl.txt"; echo "-- zip variant"; } > "$TMP/report.txt"
lo pdf "$TMP/report.txt" "$TMP"
cp "$TMP/report.pdf" "$TMP/zipsrc/report.pdf"
sed -n '2,$p' "$TMP/ddl.txt" > "$TMP/zipsrc/schema.sql"
(cd "$TMP/zipsrc" && rm -f "$OUT/with-sql.zip" && zip -q -X "$OUT/with-sql.zip" report.pdf schema.sql)

# drawio-only.drawio: a folder with no document
echo '<mxfile><diagram name="ERD"/></mxfile>' > "$OUT/drawio-only.drawio"
echo "fixtures written to $OUT"
