#!/usr/bin/env python3
"""Check a lead research table before it is scored or saved. Standard library only.

Rows are JSON objects (or CSV rows). A fact column `x` needs a source in `xSource` (or `sources.x`).
Usage: check_research.py TABLE(.json|.csv) [--facts trigger,role,email]
Exit code 1 when there are problems.
"""
import argparse, csv, json, re, sys
from urllib.parse import urlparse

URL = re.compile(r"^https?://[^\s/$.?#].[^\s]*$", re.I)
DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")
IDENTITY = {"companyName", "website", "domain", "firstName", "lastName", "email", "profileUrl", "notes", "origin"}
DEFAULT_FACTS = ["trigger", "decisionMaker", "role", "pain", "employees", "city", "sector"]


def domain(url):
    host = urlparse(url if "://" in url else "https://" + url).hostname or ""
    return host.lower().removeprefix("www.")


def source_of(row, col):
    return (row.get(f"{col}Source") or (row.get("sources") or {}).get(col) or "").strip()


def check(rows, facts=None):
    facts = facts or DEFAULT_FACTS
    if isinstance(rows, dict):
        rows = rows.get('rows', [])
    problems, seen = [], {}
    for i, row in enumerate(rows, 1):
        name = row.get("companyName") or f"row {i}"
        for need in ("companyName", "website"):
            if not str(row.get(need, "")).strip():
                problems.append(f"{name}: '{need}' is missing")
        site = str(row.get("website", "")).strip()
        if site:
            d = domain(site)
            if d in seen:
                problems.append(f"{name}: same domain as {seen[d]} ({d})")
            seen.setdefault(d, name)
        for col in facts:
            if str(row.get(col, "")).strip() and not URL.match(source_of(row, col)):
                problems.append(f"{name}: '{col}' has no source link")
        for col, val in row.items():
            if col.endswith("Date") and str(val).strip() and not DAY.match(str(val).strip()):
                problems.append(f"{name}: '{col}' is not a YYYY-MM-DD date")
        if (row.get("firstName") or row.get("lastName")) and not (row.get("email") or row.get("profileUrl")):
            problems.append(f"{name}: a person needs an email or a profile URL, a name alone is not an identity")
        origins = [str(row.get("origin", ""))] + [str(v) for v in (row.get("origins") or {}).values()]
        if any(o.lower() == "inferred" for o in origins) and "guess" not in str(row.get("notes", "")).lower():
            problems.append(f"{name}: inferred row, say 'guess' in the notes")
    return problems


def read(path):
    if path.endswith(".json"):
        data = json.load(open(path, encoding="utf-8"))
        return data["rows"] if isinstance(data, dict) else data
    return list(csv.DictReader(open(path, newline="", encoding="utf-8")))


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("table"); p.add_argument("--facts")
    a = p.parse_args(argv)
    rows = read(a.table)
    problems = check(rows, a.facts.split(",") if a.facts else None)
    for x in problems:
        print("FIX  " + x)
    print(f"{len(rows)} rows, {len(problems)} problems")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
