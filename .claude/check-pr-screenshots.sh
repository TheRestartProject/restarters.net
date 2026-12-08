#!/bin/bash
# PreToolUse hook: a PR that changes what people see carries a screenshot of the
# change.
#
# Why: a reviewer reads the description first and the diff second, and for a
# template or style change the diff is the slow way to see what happened. A
# picture of the before and after is the fastest review there is, it is what
# reviewers ask for, and it catches the mistakes a passing test does not: a button
# that wrapped, a bar that slid under the navbar, a notice in the wrong colour.
#
# Fires on: gh pr create / gh pr edit that set a body (--body, -b, --body-file,
# -F, --fill) and gh api on pulls/N or pulls with a body field. Not on review
# comments or reviews (pulls/N/comments, pulls/N/reviews). Then:
#
#   1. Does the branch change a file that draws something? Any .vue, .scss or .css
#      under client/ (the Nuxt site), or .vue, .scss, .css or .blade.php under
#      resources/ (the stats widgets and the wiki skin), tests excluded. The
#      branch is compared with the PR's base: --base if the command names one,
#      otherwise whichever of develop, nuxt-client and master it is closest to,
#      so a branch off nuxt-client is not charged with all of nuxt-client.
#   2. Does the body carry an image? Markdown ![...](...) or an <img> tag.
#
# Both true, or neither, and the command goes through. A UI change with no image
# is blocked with the recipe for adding one, because gh cannot upload to GitHub's
# image store from the CLI and the way round that is easy to forget.
#
# Override: PR_NO_SCREENSHOT=1 on the command, for a .vue change with nothing to
# see (a computed moved, a test id added, a string nobody reads). Say why in the
# description; the reviewer will wonder otherwise.
#
# The body is read from a literal --body-file/-F path, body=@path, $(cat path),
# an inline --body "...", or a heredoc in the command. A path held in a shell
# variable cannot be read; the block message says so.
#
# Known limit: the branch checked is the one in the command's directory (or its
# leading cd). `gh pr edit N` run from another branch checks that branch.

INPUT=$(cat)
COMMAND=$(echo "$INPUT" | jq -r '.tool_input.command // empty' 2>/dev/null)
[ -z "$COMMAND" ] && exit 0

# The command with heredoc BODIES stripped, so a quoted example in a commit
# message does not fire this.
TRIGGER=$(echo "$COMMAND" | awk '
  {
    if (tag != "") { if ($0 ~ ("^[[:space:]]*" tag "[[:space:]]*$")) tag = ""; next }
    line = $0
    if (match(line, /<<-?["'"'"'"]?[A-Za-z_][A-Za-z0-9_]*["'"'"'"]?/)) {
      t = substr(line, RSTART, RLENGTH)
      sub(/^<<-?/, "", t); gsub(/["'"'"'"]/, "", t)
      tag = t
    }
    print line
  }')

# The gh part of the command onwards: a commit message or a title earlier in a
# chain must not decide anything below.
GH_PART=$(echo "$TRIGGER" | awk '
  f { print; next }
  match($0, /(^|[^A-Za-z0-9_-])gh[[:space:]]+(pr|api)([[:space:]]|$)/) { print substr($0, RSTART); f = 1 }')

# gh pr create/edit, or gh api on the PR itself (pulls/N, or pulls to create).
# Not pulls/N/comments, pulls/N/reviews and the like: those carry no description.
echo "$GH_PART" | grep -qE '\bgh[[:space:]]+pr[[:space:]]+(create|edit)\b|\bgh[[:space:]]+api\b[^|;&]*\bpulls(/[0-9]+)?(["'"'"'[:space:]]|$)' || exit 0
echo "$GH_PART" | grep -qE '\bgh[[:space:]]+pr[[:space:]]+view\b' && exit 0
# Only commands that set a body: --body/-b, --body-file/-F, --fill (the body is
# the commit messages, which carry no picture), an api body field, or a heredoc.
echo "$GH_PART" | grep -qE '(^|[[:space:]])(--body(-file)?|-b|--fill(-first|-verbose)?)([=[:space:]]|$)|\bgh[[:space:]]+pr[[:space:]]+create\b[^|;&]*[[:space:]]-F[[:space:]]|(-[fF]|--field|--raw-field)[[:space:]=]+body=|<<[-]?['"'"'"]?(EOF|MSG|BODY|PR)' || exit 0

# The override is an environment assignment in front of a command, not the
# words anywhere in the text.
echo "$COMMAND" | grep -qE '(^|[;&|(][[:space:]]*|^[[:space:]]*)([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*[[:space:]]+)*PR_NO_SCREENSHOT=1[[:space:]]' && exit 0

# --------------------------------------------------------------------------
# Which repo, and does the branch draw anything?
# --------------------------------------------------------------------------
# A leading `cd X &&` names the checkout; otherwise the current directory.
CD_TARGET=$(echo "$COMMAND" | grep -oE '(^|[;&|][[:space:]]*)cd[[:space:]]+[^[:space:];&|]+' | head -1 | sed -E 's/^.*cd[[:space:]]+//')
if [ -n "$CD_TARGET" ] && [ -d "$CD_TARGET" ]; then
  REPO_DIR="$CD_TARGET"
else
  REPO_DIR="$PWD"
fi
git -C "$REPO_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0

# --base / -B only from the gh pr create part, so `grep -B 3` earlier in a
# chain or "-B" in the body is not read as a base. origin/ is optional. A base
# that is not on origin falls back to the nearest of the usual ones rather than
# letting the command through unchecked.
BASE_NAME=$(echo "$GH_PART" | grep -oE '\bgh[[:space:]]+pr[[:space:]]+create\b.*' | grep -oE '[[:space:]](--base|-B)[=[:space:]]+[^[:space:]]+' | head -1 \
  | sed -E 's/^[[:space:]]*(--base|-B)[=[:space:]]+//; s/["'"'"']//g; s#^origin/##')
pick_base() {
  BASE=""; BEST=""
  local c mb n
  for c in "$@"; do
    mb=$(git -C "$REPO_DIR" merge-base "origin/$c" HEAD 2>/dev/null) || continue
    n=$(git -C "$REPO_DIR" rev-list --count "$mb..HEAD" 2>/dev/null) || continue
    if [ -z "$BEST" ] || [ "$n" -lt "$BEST" ]; then BEST=$n; BASE=$mb; fi
  done
}
[ -n "$BASE_NAME" ] && pick_base "$BASE_NAME"
[ -z "$BASE" ] && pick_base develop nuxt-client master
[ -z "$BASE" ] && exit 0
# Deleted files draw nothing; test files and specs are not what people see.
UI_FILES=$(git -C "$REPO_DIR" diff --name-only --diff-filter=d "$BASE" HEAD 2>/dev/null \
  | grep -E '^client/.*\.(vue|scss|css)$|^resources/.*\.(vue|scss|css|blade\.php)$' \
  | grep -vE '^client/tests/|/__tests__/|\.(spec|test)\.')
[ -z "$UI_FILES" ] && exit 0

# --------------------------------------------------------------------------
# Does the body carry an image?
# --------------------------------------------------------------------------
BODY_TEXT=""
add_file() {
  local f="$1"
  f="${f%\"}"; f="${f#\"}"; f="${f%\'}"; f="${f#\'}"
  [ -n "$f" ] && [ -f "$f" ] && BODY_TEXT="$BODY_TEXT
$(cat "$f")"
}
while IFS= read -r f; do
  [ -n "$f" ] && add_file "$f"
done < <(echo "$GH_PART" \
  | grep -oE '(--body-file[=[:space:]]+|[[:space:]]-F[[:space:]]+|(-[fF]|--field|--raw-field)[[:space:]=]+body=@)[^[:space:]]+' \
  | sed -E 's/^(--body-file[=[:space:]]+|[[:space:]]-F[[:space:]]+|(-[fF]|--field|--raw-field)[[:space:]=]+body=@)//')
while IFS= read -r f; do
  [ -n "$f" ] && add_file "$f"
done < <(echo "$COMMAND" | grep -oE '\$\((cat|<)[[:space:]]+[^)]+\)' \
  | sed -E 's/^\$\((cat|<)[[:space:]]+//; s/\)$//')
# An inline or heredoc body is in the command itself.
BODY_TEXT="$BODY_TEXT
$(echo "$COMMAND" | awk '
  f { print; next }
  match($0, /(^|[^A-Za-z0-9_-])gh[[:space:]]+(pr|api)([[:space:]]|$)/) { print substr($0, RSTART); f = 1 }')"

# A body file named through a shell variable cannot be read here.
UNREAD=$(echo "$GH_PART" | grep -oE '(--body-file[=[:space:]]+|body=@|\$\((cat|<)[[:space:]]+)[^[:space:])]*\$[^[:space:])]*' | head -1)

if echo "$BODY_TEXT" | grep -qE '!\[[^]]*\]\([^)]+\)|<img[[:space:]]'; then
  exit 0
fi

{
  echo "STOP. This branch changes what people see, and the PR has no screenshot."
  echo ""
  if [ -n "$UNREAD" ]; then
    echo "(The body file is named through a shell variable, so this hook could not"
    echo " read it: $UNREAD. Give its literal path and run the command again.)"
    echo ""
  fi
  echo "Files that draw something:"
  echo "$UI_FILES" | sed 's/^/  /' | head -12
  echo ""
  echo "A picture is the fastest review there is, and it catches what a passing test"
  echo "does not: a button that wrapped, a bar under the navbar, a notice in the wrong"
  echo "colour. Put one in the description. Before and after, where the change is to"
  echo "something that already existed."
  echo ""
  echo "How, from the CLI (gh cannot upload to GitHub's image store):"
  echo "  1. Open the page on the local stack (Nuxt on http://localhost:8004) or the"
  echo "     PR's Fly preview, and save PNGs to the scratchpad with Chrome DevTools"
  echo "     MCP take_screenshot filePath=... or a Playwright page.screenshot()"
  echo "     (phone width too if the layout is new). For the before picture, the"
  echo "     live site or the base branch."
  echo "  2. Publish them on a throwaway branch with no code in it:"
  echo "       b=\$(git hash-object -w shot.png)"
  echo "       tree=\$(printf '100644 blob %s\\tshot.png\\n' \"\$b\" | git mktree)"
  echo "       c=\$(git commit-tree \"\$tree\" -m 'PR screenshots')"
  echo "       git push origin \"\$c:refs/heads/pr-assets/<branch-slug>\""
  echo "  3. Reference them in the body:"
  echo "       ![What it shows](https://raw.githubusercontent.com/TheRestartProject/restarters.net/pr-assets/<branch-slug>/shot.png)"
  echo "     and say the pr-assets branch can be deleted after merge."
  echo ""
  echo "Nothing to see (a computed moved, a test id, a string nobody reads)? Prefix the"
  echo "command with PR_NO_SCREENSHOT=1 and say so in the description."
} >&2
exit 2
