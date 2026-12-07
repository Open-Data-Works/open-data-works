#!/usr/bin/env python3
"""Rebuild the private names list for scripts/public-snapshot.mjs from the redaction PRs.

The list itself is never committed and never put on the Desk: write it outside the repo.

    git fetch --unshallow origin   # the PR merge commits and their parents must be local
    python3 scripts/public-snapshot-names.py --out /path/outside/repo/private-names.txt

It reads, for each PR (default: the redaction PRs #287, #324, #325, #328, #330, #333, #334),
the merge commit from the GitHub API (`gh api`) and diffs it against its parent:

1. Full names: lines removed from any `redact.txt` (#287 replaced each name with a description).
2. Row names: for every evidence row (`ie-`, `ai-`, `st-`, `ti-`, `hz-`, `nb-`, `ps-` ids) whose
   text changed, each run of capitalized words removed by the change.
3. Terms written: the full names; each run and each adjacent pair of words in it; and
   surnames (the last word of a run) that are rare in the tree before the PR, counted outside the files the
   PR changed (at most RARE whole-word, case-insensitive matches). That keeps unusual surnames
   (and catches a name left in another file) but drops first names and common words.

Exemptions (a different person, such as an official, with the same name) are added by hand as
`!<name><TAB><path>` lines after reviewing the snapshot scan; see the scan report.
It prints counts only.
"""

import argparse
import difflib
import json
import re
import subprocess
import sys

REPO = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()
ROW_ID = re.compile(r"\b(ie|ai|st|ti|hz|nb|ps)-\d{4}\b")
TOKENS = re.compile(r"\S+\s*")
WORD = re.compile(r"[A-Z][\w'\-]+")
RARE = 1


def git(*args):
    return subprocess.run(["git", "-C", REPO, *args], capture_output=True, text=True, errors="replace").stdout


def merge_commit(pr):
    out = subprocess.run(
        ["gh", "api", f"repos/{{owner}}/{{repo}}/pulls/{pr}", "--jq", ".merge_commit_sha"],
        capture_output=True, text=True, cwd=REPO,
    )
    sha = out.stdout.strip()
    if not sha or sha == "null":
        sys.exit(f"PR #{pr}: no merge commit ({out.stderr.strip()})")
    if subprocess.run(["git", "-C", REPO, "cat-file", "-e", sha]).returncode != 0:
        sys.exit(f"PR #{pr}: merge commit not local; run git fetch --unshallow origin")
    return sha


def rows(text):
    found = {}
    for line in re.split(r"\n|(?=\{\"id\")", text):
        m = ROW_ID.search(line)
        if m:
            found.setdefault(m.group(0), []).append(line)
    return {k: "\n".join(v) for k, v in found.items()}


def removed_names(old, new):
    """Runs of capitalized words removed from a row (a run is one name: "First Middle Last")."""
    a, b = TOKENS.findall(old), TOKENS.findall(new)
    runs = []
    for tag, i1, i2, _j1, _j2 in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if tag not in ("replace", "delete"):
            continue
        seg = "".join(a[i1:i2])
        if len(seg) >= 60:
            continue
        for run in re.findall(r"[A-Z][\w'\-]+(?:\s+(?:[A-Z]\.\s+)?[A-Z][\w'\-]+)*", seg):
            if run not in new:
                runs.append(run.split())
    return runs


def word_count(commit, word, skip):
    """Whole-word, case-insensitive matches in `commit`, outside the files in `skip`."""
    out = git("grep", "-I", "-c", "-i", "-w", "-F", word, commit)
    total = 0
    for line in out.splitlines():
        path, _, n = line[len(commit) + 1 :].rpartition(":")
        if path not in skip:
            total += int(n)
    return total


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--prs", default="287,324,325,328,330,333,334")
    args = ap.parse_args()
    if args.out.startswith(REPO + "/"):
        sys.exit("--out must be outside the repository")

    full, pairs, singles = set(), set(), {}
    for pr in args.prs.split(","):
        m = merge_commit(pr)
        changed = set(git("diff", "--name-only", f"{m}^", m).split())
        for f in sorted(changed):
            old, new = git("show", f"{m}^:{f}"), git("show", f"{m}:{f}")
            if f.endswith("redact.txt"):
                kept = set(new.splitlines())
                full.update(l.strip() for l in old.splitlines() if l.strip() and not l.startswith("#") and l not in kept)
                continue
            if not re.search(r"\.(csv|json|jsonl)$", f):
                continue
            o, n = rows(old), rows(new)
            for rid, text in o.items():
                if rid not in n or text == n[rid]:
                    continue
                for run in removed_names(text, n[rid]):
                    words = [w for w in run if len(w) > 1 and not w.endswith(".")]
                    pairs.update(f"{x} {y}" for x, y in zip(words, words[1:]))
                    if len(words) >= 3:
                        pairs.add(" ".join(words))
                    if words:  # the surname only: a first name alone is too common to scan for
                        singles.setdefault(words[-1], (f"{m}^", changed))
    # Description lines that replaced names in redact.txt are not names: keep only short lines.
    full = {x for x in full if len(x.split()) <= 5 and not x.endswith(".")}
    rare = {
        w
        for w, (parent, skip) in singles.items()
        if len(w) >= 4 and not re.search(r"\d", w) and word_count(parent, w, skip) <= RARE
    }
    terms = sorted(full | pairs | rare)
    with open(args.out, "w") as fh:
        fh.write("# Private names for scripts/public-snapshot.mjs. Never commit this file.\n")
        fh.write("\n".join(terms) + "\n")
    print(json.dumps({"full_names": len(full), "pairs": len(pairs), "rare_single_words": len(rare), "terms": len(terms)}))


if __name__ == "__main__":
    main()
