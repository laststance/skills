#!/usr/bin/env python3
"""Check ideas.json and write the sorting page with the ideas embedded."""

import argparse
import json
from pathlib import Path
import re
import sys

TEMPLATE = Path(__file__).resolve().parent.parent / "assets" / "triage.html"
MARKER = "__IDEAS__"
SLUG = r"[a-z0-9][a-z0-9-]{0,79}"

# Mock part -> how its values look: s text, n number, b true/false, l list of texts, * more lists. "?" is optional.
PARTS = {"heading": "s", "text": "s", "muted": "s", "quote": "s", "input": "s", "button": "s", "option": "s",
         "notice": "ss", "item": "ss", "number": "ss", "card": "ss", "widget": "ss", "message": "ssb?",
         "chips": "ln?", "people": "l", "progress": "ns", "image": "n", "calendar": "s", "audio": "", "photo": "",
         "table": "l*", "board": "l*"}


def need(ok, message):
    if not ok:
        raise ValueError(message)


def is_text(value):
    return isinstance(value, str) and bool(value.strip())


def is_texts(value):
    return isinstance(value, list) and bool(value) and all(is_text(item) for item in value)


def fits(value, kind):
    if kind == "s":
        return is_text(value)
    if kind == "b":
        return isinstance(value, bool)
    if kind == "n":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    return is_texts(value)


def check_part(part, where):
    need(isinstance(part, list) and part and isinstance(part[0], str), f"{where}: each part is a list that starts with its name.")
    name, values = part[0], part[1:]
    need(name in PARTS, f"{where}: unknown part {name!r}. Use one of {', '.join(PARTS)}.")
    shape = PARTS[name]
    if shape == "l*":
        ok = bool(values) and all(is_texts(value) for value in values)
        if name == "table":
            ok = ok and len({len(row) for row in values}) == 1
    else:
        kinds = shape.replace("?", "")
        least = len(kinds) - shape.count("?")
        ok = least <= len(values) <= len(kinds) and all(map(fits, values, kinds))
    need(ok, f"{where}: wrong values for {name!r}. See the part list in references/handoff.md.")


def check_mock(mock, where):
    need(isinstance(mock, dict), f"{where}: mock must be an object.")
    need(mock.get("layout") in ("phone", "desktop"), f"{where}: mock.layout must be phone or desktop.")
    need(mock.get("accent") is None or re.fullmatch(r"#[0-9a-fA-F]{6}", str(mock["accent"])),
         f"{where}: mock.accent must look like #1a73e8.")
    need(not mock.get("nav") or is_texts(mock["nav"]), f"{where}: mock.nav must be a list of texts.")
    screens = mock.get("screens")
    need(isinstance(screens, list) and 2 <= len(screens) <= 4, f"{where}: a mock needs three screens (two to four are accepted).")
    for number, screen in enumerate(screens, 1):
        place = f"{where}, screen {number}"
        need(isinstance(screen, dict) and is_text(screen.get("step")), f"{place}: step is missing.")
        need(isinstance(screen.get("body"), list) and screen["body"], f"{place}: body is empty.")
        for part in screen["body"]:
            check_part(part, place)


def check(data):
    """Stop on the first problem, so that the page never opens half broken."""
    need(isinstance(data, dict), "ideas.json must be an object.")
    need(data.get("schema") == 2, "ideas.json must use schema 2.")
    for field in ("project", "run"):
        need(re.fullmatch(SLUG, str(data.get(field))), f"{field} must be a lowercase slug.")
    for field in ("product", "language"):
        need(is_text(data.get(field)), f"{field} is missing.")
    need(isinstance(data.get("past_data"), bool), "past_data must be true or false.")
    labels = data.get("labels", {})
    need(isinstance(labels, dict) and all(is_text(label) for label in labels.values()), "labels must map names to texts.")
    ideas = data.get("ideas")
    need(isinstance(ideas, list) and ideas, "Supply at least one idea.")
    ids = set()
    for position, idea in enumerate(ideas, 1):
        need(isinstance(idea, dict), f"Idea at position {position} must be an object.")
        number = idea.get("id")
        need(type(number) is int and number > 0 and number not in ids,
             f"Idea at position {position} needs its own positive id.")
        ids.add(number)
        where = f"Idea {number}"
        for field in ("title", "pitch", "problem", "screen", "guess", "first_version"):
            need(is_text(idea.get(field)), f"{where}: {field} is missing.")
        need(is_texts(idea.get("flow")), f"{where}: flow must be a list of texts.")
        need(is_texts(idea.get("tags")) and all(re.fullmatch(SLUG, tag) for tag in idea["tags"]),
             f"{where}: tags must be lowercase words.")
        parts = idea.get("parts")
        need(is_texts(parts) and 2 <= len(parts) <= 4 and len(set(parts)) == len(parts),
             f"{where}: supply two to four different parts.")
        need(isinstance(idea.get("closest"), dict) and is_text(idea["closest"].get("text")),
             f"{where}: closest.text is missing.")
        for link in (idea.get("problem_source"), idea["closest"].get("url")):
            need(link is None or re.match(r"https?://", str(link)), f"{where}: links must start with http or https, or be null.")
        need(isinstance(idea.get("works_with", []), list), f"{where}: works_with must be a list of ids.")
        check_mock(idea.get("mock"), where)
    return data


def build(data, template):
    need(template.count(MARKER) == 1, "The page template is damaged.")
    # "<" never appears raw, so no text can close the script element.
    return template.replace(MARKER, json.dumps(data, ensure_ascii=False).replace("<", "\\u003c"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ideas", type=Path, help="path to ideas.json")
    parser.add_argument("--output", type=Path, help="default: triage.html beside ideas.json")
    args = parser.parse_args()
    output = args.output or args.ideas.with_name("triage.html")
    try:
        page = build(check(json.loads(args.ideas.read_text(encoding="utf-8"))), TEMPLATE.read_text(encoding="utf-8"))
        output.write_text(page, encoding="utf-8")
    except (OSError, ValueError) as error:
        print(f"triage: {error}", file=sys.stderr)
        return 1
    print(output.resolve())
    return 0


if __name__ == "__main__":
    sys.exit(main())
