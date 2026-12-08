#!/bin/bash
# Tests for check-pr-screenshots.sh. Self-contained: builds a throwaway git repo
# with an origin/develop and a branch, so the hook's diff has something to read.
#
#   bash .claude/check-pr-screenshots.test.sh
#
# The command strings under test contain "gh pr create", so this lives in a file
# rather than being typed at a shell - sibling hooks react to that literal.

HOOK="$(cd "$(dirname "$0")" && pwd)/check-pr-screenshots.sh"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
G="gh"; PRC="$G pr create"
pass=0; fail=0

run() { printf '%s' "$(jq -nc --arg c "$1" '{tool_input:{command:$c}}')" | "$HOOK" >/dev/null 2>"$TMP/err"; echo $?; }

check() { # name  want_exit  command  [must_contain]
  local name="$1" want="$2" cmd="$3" needle="${4:-}" got ok=1
  got=$(run "$cmd")
  [ "$got" = "$want" ] || ok=0
  [ -n "$needle" ] && ! grep -qi -- "$needle" "$TMP/err" && ok=0
  if [ "$ok" = "1" ]; then
    printf '  PASS  %s\n' "$name"; pass=$((pass+1))
  else
    printf '  FAIL  %s (exit %s, wanted %s%s)\n' "$name" "$got" "$want" "${needle:+, needle '$needle'}"
    sed 's/^/          /' "$TMP/err" | head -6; fail=$((fail+1))
  fi
}

# A repo whose branch changes a component, and one whose branch changes only Go.
mkrepo() { # dir  changed-file
  local d="$1" f="$2"
  mkdir -p "$d" && git -C "$d" init -q -b develop && git -C "$d" config core.autocrlf false
  git -C "$d" -c user.email=t@t -c user.name=t commit -q --allow-empty -m base
  git -C "$d" update-ref refs/remotes/origin/develop HEAD
  git -C "$d" checkout -q -b feature
  mkdir -p "$d/$(dirname "$f")" && echo x > "$d/$f"
  git -C "$d" add -A && git -C "$d" -c user.email=t@t -c user.name=t commit -q -m change
}
mkrepo "$TMP/ui" "client/app/components/ModThing.vue"
mkrepo "$TMP/go" "app/Http/Controllers/Thing.php"
mkrepo "$TMP/spec" "client/tests/components/Thing.spec.js"
mkrepo "$TMP/blade" "resources/views/widgets/stats.blade.php"
mkrepo "$TMP/gone" "client/app/components/Old.vue"
git -C "$TMP/gone" update-ref refs/remotes/origin/develop HEAD
git -C "$TMP/gone" rm -q client/app/components/Old.vue && git -C "$TMP/gone" -c user.email=t@t -c user.name=t commit -q -m rm

# A branch off nuxt-client, which itself changed a component since develop. The
# branch adds only PHP, so it should be judged against nuxt-client, not develop.
mkrepo "$TMP/stack" "client/app/components/NuxtOnly.vue"
git -C "$TMP/stack" update-ref refs/remotes/origin/nuxt-client HEAD
git -C "$TMP/stack" checkout -q -b on-nuxt
mkdir -p "$TMP/stack/app" && echo y > "$TMP/stack/app/Thing.php"
git -C "$TMP/stack" add -A && git -C "$TMP/stack" -c user.email=t@t -c user.name=t commit -q -m php

printf 'Changes the thing.\n' > "$TMP/plain.md"
printf 'Changes the thing.\n\n![The thing](https://raw.githubusercontent.com/TheRestartProject/restarters.net/pr-assets/x/thing.png)\n' > "$TMP/shot.md"
printf 'Changes the thing.\n\n<img src="https://example.com/t.png" width="300">\n' > "$TMP/img.md"

echo "== a UI change needs a picture =="
check "component change, no image: blocked" 2 \
  "cd $TMP/ui && $PRC --title t --body-file $TMP/plain.md" "no screenshot"
check "the blocked message names the file" 2 \
  "cd $TMP/ui && $PRC --title t --body-file $TMP/plain.md" "ModThing.vue"
check "the blocked message gives the recipe" 2 \
  "cd $TMP/ui && $PRC --title t --body-file $TMP/plain.md" "pr-assets"
check "markdown image: allowed" 0 \
  "cd $TMP/ui && $PRC --title t --body-file $TMP/shot.md"
check "img tag: allowed" 0 \
  "cd $TMP/ui && $PRC --title t --body-file $TMP/img.md"
check "inline body with image: allowed" 0 \
  "cd $TMP/ui && $PRC --title t --body \"See ![x](https://e.com/x.png)\""
check "gh api PATCH with -F body=@file: blocked" 2 \
  "cd $TMP/ui && $G api -X PATCH repos/O/R/pulls/9 -F body=@$TMP/plain.md" "no screenshot"
check "PR_NO_SCREENSHOT=1 overrides" 0 \
  "cd $TMP/ui && PR_NO_SCREENSHOT=1 $PRC --title t --body-file $TMP/plain.md"

check "widget blade change, no image: blocked" 2 \
  "cd $TMP/blade && $PRC --title t --body-file $TMP/plain.md" "stats.blade.php"

echo
echo "== judged against the nearest base =="
check "PHP-only branch off nuxt-client: allowed" 0 \
  "cd $TMP/stack && $PRC --title t --body-file $TMP/plain.md"
check "same branch with --base develop: blocked" 2 \
  "cd $TMP/stack && $PRC --base develop --title t --body-file $TMP/plain.md" "NuxtOnly.vue"

echo
echo "== review fixes =="
check "-b short body, no image: blocked" 2 \
  "cd $TMP/ui && $PRC --title t -b hi" "no screenshot"
check "-F short body file, no image: blocked" 2 \
  "cd $TMP/ui && $PRC --title t -F $TMP/plain.md" "no screenshot"
check "-F short body file with image: allowed" 0 \
  "cd $TMP/ui && $PRC --title t -F $TMP/shot.md"
check "--fill: blocked (commit messages have no picture)" 2 \
  "cd $TMP/ui && $PRC --fill" "no screenshot"
check "gh api --field body=@file: blocked" 2 \
  "cd $TMP/ui && $G api -X PATCH repos/O/R/pulls/9 --field body=@$TMP/plain.md" "no screenshot"
check "gh api pulls POST (create): blocked" 2 \
  "cd $TMP/ui && $G api -X POST repos/O/R/pulls -f title=t -f head=x -f base=develop -f body=hi" "no screenshot"
check "review comment reply: ignored" 0 \
  "cd $TMP/ui && $G api repos/O/R/pulls/5/comments -f body='LGTM thanks' -F in_reply_to=3"
check "review: ignored" 0 \
  "cd $TMP/ui && $G api repos/O/R/pulls/5/reviews -f body=ok"
check "grep -B earlier in the chain is not a base" 2 \
  "cd $TMP/ui && grep -B 3 foo x; $PRC --title t --body hi" "no screenshot"
check "--base origin/develop is read as develop" 2 \
  "cd $TMP/ui && $PRC --base origin/develop --title t --body hi" "no screenshot"
check "unknown --base falls back, not through" 2 \
  "cd $TMP/ui && $PRC --base nosuch --title t --body hi" "no screenshot"
check "override words inside the body: still blocked" 2 \
  "cd $TMP/ui && $PRC --title t --body 'see PR_NO_SCREENSHOT=1 here'" "no screenshot"
check "override after a comment marker: still blocked" 2 \
  "cd $TMP/ui && $PRC --title t --body hi # PR_NO_SCREENSHOT=1" "no screenshot"
check "override after cd &&: allowed" 0 \
  "cd $TMP/ui && PR_NO_SCREENSHOT=1 $PRC --title t --body hi"
check "image in an earlier commit heredoc does not count" 2 \
  "cd $TMP/ui && git commit -q --allow-empty -F - <<'MSG'
![x](https://e.com/x.png)
MSG
$PRC --title t --body hi" "no screenshot"
check "body file through a variable: says it could not read it" 2 \
  "cd $TMP/ui && $PRC --title t --body-file \$SP/body.md" "could not"

echo
echo "== nothing drawn, nothing asked =="
check "PHP-only branch: allowed" 0 \
  "cd $TMP/go && $PRC --title t --body-file $TMP/plain.md"
check "branch that only deletes a component: allowed" 0 \
  "cd $TMP/gone && $PRC --title t --body-file $TMP/plain.md"
check "spec-only branch: allowed" 0 \
  "cd $TMP/spec && $PRC --title t --body-file $TMP/plain.md"
check "gh pr edit with only a label: not a body" 0 \
  "cd $TMP/ui && $G pr edit 9 --add-label x"
check "gh pr view: ignored" 0 \
  "cd $TMP/ui && $G pr view 9 --json body"
check "a commit quoting the command in a heredoc: ignored" 0 \
  "cd $TMP/ui && git commit -m x -F - <<'MSG'
docs: say to run $PRC --body-file body.md
MSG"
check "not a git repo: ignored" 0 \
  "cd $TMP && $PRC --title t --body-file $TMP/plain.md"

echo
echo "$pass passed, $fail failed"
[ "$fail" = "0" ]
