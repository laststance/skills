#!/usr/bin/env python3
"""Remember which product ideas the owner liked, and recall those tastes only when asked."""

import argparse
import json
import os
from pathlib import Path
import re
import sqlite3
import sys

VERDICTS = {"like": "liked", "partial": "partial", "dislike": "disliked"}
IDEA_FIELDS = {"id", "title", "tags", "verdict", "liked_parts", "disliked_parts", "note"}
RECENT_LIMIT = 60


def slug(value):
    """Accept one stable lowercase name for a project, run or tag."""
    if not isinstance(value, str) or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,79}", value):
        raise ValueError(f"Use a lowercase slug with letters, numbers and hyphens, not {value!r}.")
    return value


def text(value, name):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"Expected nonempty text in {name}.")
    return value.strip()


def parts(raw, name):
    values = raw.get(name, [])
    if not isinstance(values, list):
        raise ValueError(f"Expected a list in {name}.")
    return [text(value, name) for value in values]


def parse_idea(raw):
    """Check one sorted idea. Unknown fields fail so a misspelled one is not silently lost."""
    if not isinstance(raw, dict):
        raise ValueError("Each idea must be an object.")
    unknown = sorted(set(raw) - IDEA_FIELDS)
    if unknown:
        raise ValueError(f"Unknown idea fields: {', '.join(unknown)}.")
    number = raw["id"]
    if type(number) is not int or number < 1:
        raise ValueError("Each idea needs a positive whole number as its id.")
    if raw["verdict"] not in VERDICTS:
        raise ValueError(f"Idea {number}: verdict must be one of {', '.join(VERDICTS)}.")
    if not isinstance(raw["tags"], list) or not raw["tags"]:
        raise ValueError(f"Idea {number}: supply at least one tag.")
    note = raw.get("note", "")
    if not isinstance(note, str):
        raise ValueError(f"Idea {number}: note must be text.")
    idea = {"id": number, "title": text(raw["title"], "title"),
            "tags": sorted({slug(tag) for tag in raw["tags"]}), "verdict": raw["verdict"],
            "liked_parts": parts(raw, "liked_parts"), "disliked_parts": parts(raw, "disliked_parts"),
            "note": note.strip()}
    if idea["verdict"] == "partial" and not (idea["liked_parts"] or idea["disliked_parts"]):
        raise ValueError(f"Idea {number}: a partial verdict needs the liked or disliked parts.")
    return idea


def parse_result(raw):
    if not isinstance(raw, dict) or set(raw) != {"past_data", "ideas"}:
        raise ValueError("Expected an object with exactly past_data and ideas.")
    if not isinstance(raw["past_data"], bool):
        raise ValueError("past_data must be true or false.")
    if not isinstance(raw["ideas"], list) or not raw["ideas"]:
        raise ValueError("Supply at least one sorted idea.")
    ideas = [parse_idea(item) for item in raw["ideas"]]
    if len({idea["id"] for idea in ideas}) != len(ideas):
        raise ValueError("Idea ids must be unique within a run.")
    return {"past_data": raw["past_data"], "ideas": ideas}


def open_store(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=15)
    db.execute("""CREATE TABLE IF NOT EXISTS runs
                  (sequence INTEGER PRIMARY KEY, project TEXT NOT NULL, run TEXT NOT NULL,
                   recorded TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, result TEXT NOT NULL,
                   UNIQUE(project, run))""")
    return db


def record(db, project, run, result, replace=False):
    """Save one sorting session. Repeating it is harmless; changing it must be deliberate."""
    data = json.dumps(result, ensure_ascii=False, sort_keys=True)
    with db:
        db.execute("BEGIN IMMEDIATE")
        saved = db.execute("SELECT result FROM runs WHERE project=? AND run=?", (project, run)).fetchone()
        if saved is None:
            db.execute("INSERT INTO runs(project,run,result) VALUES (?,?,?)", (project, run, data))
        elif saved[0] != data:
            if not replace:
                raise ValueError(f"{project}/{run} already has a different result. "
                                 "Use --replace to correct it, or a new run slug for another session.")
            db.execute("UPDATE runs SET result=? WHERE project=? AND run=?", (data, project, run))
    return {"recorded": f"{project}/{run}", "ideas": len(result["ideas"])}


def forget(db, project, run):
    with db:
        if not db.execute("DELETE FROM runs WHERE project=? AND run=?", (project, run)).rowcount:
            raise ValueError(f"Unknown run: {project}/{run}")
    return {"forgotten": f"{project}/{run}"}


def summarize(db, project=None):
    """Count verdicts over every idea and list the newest judgments behind those counts."""
    totals = dict.fromkeys(VERDICTS.values(), 0)
    by_tag, ideas, runs = {}, [], 0
    for name, run, recorded, data in db.execute(
            "SELECT project,run,recorded,result FROM runs WHERE ? IS NULL OR project=? ORDER BY sequence DESC",
            (project, project)):
        runs += 1
        for idea in json.loads(data)["ideas"]:
            column = VERDICTS[idea["verdict"]]
            totals[column] += 1
            for tag in idea["tags"]:
                by_tag.setdefault(tag, dict.fromkeys(totals, 0))[column] += 1
            ideas.append(dict(idea, project=name, run=run, recorded=recorded))
    tags = [dict(tag=tag, **counts) for tag, counts in by_tag.items()]
    tags.sort(key=lambda row: (-sum(row[column] for column in totals), row["tag"]))

    def newest_parts(field):
        found = [{"part": part, "title": idea["title"], "project": idea["project"]}
                 for idea in ideas for part in idea[field]]
        return found[:RECENT_LIMIT]

    return {"past_data": True, "project": project, "runs": runs, "ideas": len(ideas), "totals": totals,
            "tags": tags, "liked_parts": newest_parts("liked_parts"),
            "disliked_parts": newest_parts("disliked_parts"), "recent": ideas[:RECENT_LIMIT]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    save = commands.add_parser("record", help="save one sorting session")
    save.add_argument("project")
    save.add_argument("run")
    save.add_argument("result", help="JSON file, or - for standard input")
    save.add_argument("--replace", action="store_true", help="correct a run that is already saved")
    recall = commands.add_parser("recall", help="summarize past tastes, if the owner said yes")
    recall.add_argument("--past", choices=["yes", "no"], required=True, help="the owner's answer")
    recall.add_argument("--project", help="limit the summary to one project")
    remove = commands.add_parser("forget", help="delete one saved session")
    remove.add_argument("project")
    remove.add_argument("run")
    args = parser.parse_args()

    if args.command == "recall" and args.past == "no":
        # Answer before touching the store, so a fresh start cannot see past data.
        return {"past_data": False}
    project = slug(args.project) if args.project is not None else None
    if args.command == "record":
        slug(args.run)
        source = sys.stdin.buffer.read() if args.result == "-" else Path(args.result).read_bytes()
        result = parse_result(json.loads(source.decode("utf-8")))
    home = Path(os.environ.get("PRODUCT_IDEAS_HOME") or "~/.local/share/product-ideas").expanduser()
    db = open_store(home / "taste.sqlite3")
    try:
        if args.command == "record":
            return record(db, project, args.run, result, args.replace)
        if args.command == "forget":
            return forget(db, project, args.run)
        return summarize(db, project)
    finally:
        db.close()


if __name__ == "__main__":
    os.umask(0o077)
    try:
        print(json.dumps(main(), ensure_ascii=False))
    except KeyError as error:
        sys.exit(f"Taste: missing field {error}")
    except (ValueError, TypeError, OSError, sqlite3.Error) as error:
        sys.exit(f"Taste: {error}")
