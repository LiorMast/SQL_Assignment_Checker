"""Transpiles one SQL statement from another dialect to T-SQL. stdin: {"sql", "read"}; stdout: {"ok", "sql"?, "error"?}."""
import json
import re
import sys


DIALECTS = {"mysql", "postgres", "oracle", "sqlite"}
ENUM = re.compile(r"(`[^`]+`|\"[^\"]+\"|\w+)\s+ENUM\s*\(((?:\s*'(?:[^']|'')*'\s*,?)+)\)", re.IGNORECASE)
STRING = re.compile(r"'((?:[^']|'')*)'")
SERIAL = re.compile(r"\b(SMALLSERIAL|BIGSERIAL|SERIAL)\b", re.IGNORECASE)
SERIAL_TYPE = {"SMALLSERIAL": "SMALLINT", "BIGSERIAL": "BIGINT", "SERIAL": "INT"}


def enum_to_check(sql: str) -> str:
    def repl(m: re.Match) -> str:
        col, values = m.group(1), m.group(2)
        longest = max((len(v.replace("''", "'")) for v in STRING.findall(values)), default=1)
        items = ", ".join("'" + v + "'" for v in STRING.findall(values))
        return f"{col} VARCHAR({max(longest, 1)}) CHECK ({col} IN ({items}))"

    return ENUM.sub(repl, sql)


def serial_to_identity(sql: str) -> str:
    return SERIAL.sub(lambda m: SERIAL_TYPE[m.group(1).upper()] + " IDENTITY(1,1)", sql)


def main() -> dict:
    import sqlglot  # inside the try below: a missing sqlglot is also an {ok: false}

    req = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    read = req["read"]
    if read not in DIALECTS:
        return {"ok": False, "error": f"unknown dialect {read}"}
    sql = enum_to_check(req["sql"]) if read == "mysql" else req["sql"]
    out = sqlglot.transpile(sql, read=read, write="tsql", unsupported_level=sqlglot.ErrorLevel.RAISE)
    if not out:
        return {"ok": False, "error": "nothing to transpile"}
    # SERIAL is Postgres's type: left alone for other dialects, it stays unknown to SQL Server and the Postgres pass takes it.
    fix = serial_to_identity if read == "postgres" else (lambda s: s)
    return {"ok": True, "sql": ";\n".join(fix(s) for s in out)}


try:
    result = main()
except BaseException as e:  # never a traceback on stdout
    result = {"ok": False, "error": f"{type(e).__name__}: {e}"[:500]}
sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode("utf-8"))
