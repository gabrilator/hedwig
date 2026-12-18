#!/usr/bin/env python3
"""Score cold email leads 1-5 from sourced signals. Standard library only.

Usage: rate_leads.py INPUT(.json|.csv) [--out OUT(.json|.csv)] [--today YYYY-MM-DD] [--min-signals 3]
"""
import argparse, csv, json, math, re, sys
from datetime import date

SIGNALS = {  # key: (weight, label, max age in days or None)
    "trigger": (3, "trigger", 90),
    "icp_fit": (2, "fits the ICP", None),
    "decision_maker": (2, "decision maker", None),
    "pain": (2, "public pain", None),
    "reachable": (1, "verified address", None),
    "recent_activity": (1, "recent activity", 30),
    "connection": (1, "connection", None),
}
MAX_POINTS = sum(w for w, _, _ in SIGNALS.values())  # 12
MIN_SIGNALS = 3
URL = re.compile(r"^https?://[^\s/$.?#].[^\s]*$", re.I)


def _age(d, today):
    try:
        return (today - date.fromisoformat(str(d)[:10])).days
    except ValueError:
        return None


def rate(lead, today=None, min_signals=MIN_SIGNALS):
    today = today or date.today()
    signals = lead.get("signals") or {}
    counted, points, sources, notes, sources_by_key = [], 0.0, [], [], {}
    for key, (weight, label, max_age) in SIGNALS.items():
        s = signals.get(key)
        if not s or not str(s.get("value", "")).strip():
            continue
        src = str(s.get("source", "")).strip()
        if not URL.match(src):
            notes.append(f"{label}: no source link, not counted")
            continue
        if max_age is not None:
            if not s.get("date"):
                notes.append(f"{label}: no date, not counted")
                continue
            age = _age(s["date"], today)
            if age is None or age < 0:
                notes.append(f"{label}: date is not a past YYYY-MM-DD day, not counted")
                continue
            if age > max_age:
                notes.append(f"{label}: older than {max_age} days, not counted")
                continue
        if key == "recent_activity" and src in sources_by_key.get("trigger", ()):
            notes.append(f"{label}: same page as the trigger, counted once")
            continue
        guess = str(s.get("origin", "observed")).lower() == "inferred"
        points += weight * (0.5 if guess else 1)
        counted.append((weight * (0.5 if guess else 1), key, label, str(s["value"]).strip(), guess))
        sources.append(src)
        sources_by_key[key] = (src,)

    counted.sort(key=lambda c: -c[0])
    out = dict(lead)
    out.pop("signals", None)
    out["signalsCounted"] = len(counted)
    out["signalKeys"] = [c[1] for c in sorted(counted, key=lambda c: list(SIGNALS).index(c[1]))]
    out["sources"] = sources
    if notes:
        out["notes"] = notes
    if lead.get("exclude"):
        out.update(fitScore=1, tier="C", fitReason=f"Excluded: {lead['exclude']}")
        return out
    if len(counted) < min_signals:
        out.update(fitScore=1, tier="C", fitReason=f"Not enough evidence: {len(counted)} of {min_signals} signals have a source")
        return out
    score = 1 + math.floor(4 * points / MAX_POINTS + 0.5)  # half rounds up, not to even
    has_trigger = any(c[1] == "trigger" for c in counted)
    tier = "A" if score >= 4 and has_trigger else "B" if score >= 3 else "C"
    reason = "; ".join(f"{c[3]}{' (guess)' if c[4] else ''}" for c in counted[:2])
    if any(c[4] for c in counted[2:]):
        reason += "; some other signals are guesses"
    out.update(fitScore=score, tier=tier, fitReason=reason)
    return out


def read(path):
    if path.endswith(".json"):
        return json.load(open(path, encoding="utf-8"))
    leads = []
    for row in csv.DictReader(open(path, newline="", encoding="utf-8")):
        lead = {k: v for k, v in row.items() if not k.startswith(("signal_", "source_", "date_", "origin_"))}
        lead["signals"] = {}
        for key in SIGNALS:
            if row.get(f"signal_{key}"):
                lead["signals"][key] = {"value": row[f"signal_{key}"], "source": row.get(f"source_{key}", ""),
                                        "date": row.get(f"date_{key}", ""), "origin": row.get(f"origin_{key}") or "observed"}
        leads.append(lead)
    return leads


def write(rows, path):
    if not path:
        json.dump(rows, sys.stdout, indent=2, ensure_ascii=False); print(); return
    if path.endswith(".json"):
        json.dump(rows, open(path, "w", encoding="utf-8"), indent=2, ensure_ascii=False); return
    keys = list(dict.fromkeys(k for r in rows for k in r))
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=keys)
        w.writeheader()
        for r in rows:
            w.writerow({k: " | ".join(v) if isinstance(v, list) else v for k, v in r.items()})


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("input"); p.add_argument("--out"); p.add_argument("--today"); p.add_argument("--min-signals", type=int, default=MIN_SIGNALS)
    a = p.parse_args(argv)
    if a.min_signals < 3:
        p.error("--min-signals cannot go below 3")
    today = date.fromisoformat(a.today) if a.today else date.today()
    rows = sorted((rate(l, today, a.min_signals) for l in read(a.input)), key=lambda r: ("ABC".index(r["tier"]), -r["fitScore"]))
    write(rows, a.out)
    counts = {t: sum(r["tier"] == t for r in rows) for t in "ABC"}
    print(f"{len(rows)} leads: {counts['A']} A, {counts['B']} B, {counts['C']} C", file=sys.stderr)


if __name__ == "__main__":
    main()
