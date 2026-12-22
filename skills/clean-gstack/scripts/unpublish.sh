#!/usr/bin/env bash
# Remove the documents of deleted projects from the artifacts repository on GitHub and from gbrain.
#
# Why: gstack keeps published copies after a project folder is deleted, so search still finds them.
#      `gstack-brain-sync --publish-removals` would publish every missing file, including those of
#      living projects, so this commits only the named ones.
# When: step 5 of the clean-gstack skill, for projects that no longer exist. Preview without --apply.
# Called by: SKILL.md.
#
# Usage: bash unpublish.sh [--apply] SLUG...
# Undo:  git -C ~/.gstack revert <the printed commit>, push, then run the printed gbrain sync again.
set -euo pipefail

apply=0
[ "${1:-}" = "--apply" ] && { apply=1; shift; }
[ $# -gt 0 ] || { echo "usage: unpublish.sh [--apply] SLUG..." >&2; exit 2; }

state="${GSTACK_STATE_ROOT:-${GSTACK_HOME:-$HOME/.gstack}}"
checkout="${GSTACK_CHECKOUT:-$HOME/.claude/skills/gstack}"
# shellcheck source=/dev/null
. "$checkout/bin/gstack-brain-lock.sh"

cd "$state"
[ -d .git ] || { echo "$state is not an artifacts repository; nothing is published" >&2; exit 1; }
# gstack's own sync writes here at every skill start and end, so hold its lock
gstack_brain_lock_acquire "$state" wait || { echo "another gstack sync is running; try again" >&2; exit 1; }
trap gstack_brain_lock_release EXIT

git fetch -q origin
[ -z "$(git diff --cached --name-only)" ] || { echo "the index has staged changes; stopping" >&2; exit 1; }
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "HEAD differs from origin/main; run gstack-brain-sync first" >&2; exit 1; }

paths=()
for slug in "$@"; do
  case "$slug" in ""|*/*|.|..) echo "not a project name: '$slug'" >&2; exit 2 ;; esac
  # A folder that is still on disk would be published again by the next sync
  [ ! -e "projects/$slug" ] || { echo "projects/$slug is still on disk; move it with stage.py first" >&2; exit 1; }
  count=$(git ls-files -- "projects/$slug" | wc -l | tr -d ' ')
  echo "$slug: $count published file(s)"
  [ "$count" -eq 0 ] || paths+=("projects/$slug")
done
[ ${#paths[@]} -gt 0 ] || { echo "nothing to remove"; exit 0; }
[ "$apply" -eq 1 ] || { echo "preview only; add --apply to remove them"; exit 0; }

git rm -r -q --cached -- "${paths[@]}"
git commit -q -m "Remove documents of ${#paths[@]} deleted project(s)"
git push -q origin HEAD:main
echo "pushed $(git rev-parse --short HEAD)"
gstack_brain_lock_release
trap - EXIT

# gbrain reads a second worktree of this repository: move it forward, then let the server drop the pages
command -v gbrain >/dev/null 2>&1 || { echo "gbrain is not installed; done"; exit 0; }
"$checkout/bin/gstack-gbrain-source-wireup" --advance-only
source_id=$(basename "$(git remote get-url origin)" .git | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9\n-' '-' | cut -c1-32)
echo "gbrain sync --source $source_id --no-pull"
gbrain sync --source "$source_id" --no-pull
