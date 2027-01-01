#!/usr/bin/env bash
# PartyGames 1-command shipping script:
#   ./scripts/ship.sh <branch-name> "<commit-message>" ["<pr-title>"] ["<pr-body>"]
# Runs QA check on changed files -> creates/uses feature branch -> commits -> pushes -> opens PR -> merges to main.
set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "Usage: $0 <branch-name> \"<commit-message>\" [\"<pr-title>\"] [\"<pr-body>\"]" >&2
  exit 2
fi

BRANCH="$1"
COMMIT_MSG="$2"
PR_TITLE="${3:-$COMMIT_MSG}"
PR_BODY="${4:-Automated PartyGames PR (verified with scripts/qa-check.mjs).}"

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"

if [[ "${SKIP_QA:-0}" != "1" ]]; then
  echo "==> Running QA check on changed files..."
  node scripts/qa-check.mjs --changed
fi

CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
HAS_CHANGES="$(git status --porcelain)"

if [[ -n "$HAS_CHANGES" ]]; then
  if [[ "$CURRENT_BRANCH" == "main" || "$CURRENT_BRANCH" == "master" ]]; then
    echo "==> Creating branch $BRANCH..."
    git checkout -b "$BRANCH"
    CURRENT_BRANCH="$BRANCH"
  else
    echo "==> Using current feature branch: $CURRENT_BRANCH"
  fi
  echo "==> Committing changes..."
  git add -A
  git commit -m "$COMMIT_MSG"
else
  if [[ "$CURRENT_BRANCH" == "main" || "$CURRENT_BRANCH" == "master" ]]; then
    echo "Nothing to commit on $CURRENT_BRANCH." >&2
    exit 1
  fi
  echo "==> Working tree clean on $CURRENT_BRANCH; shipping existing commits..."
fi

echo "==> Pushing $CURRENT_BRANCH..."
git push -u origin "$CURRENT_BRANCH"

echo "==> Creating PR against main..."
PR_URL="$(gh pr view "$CURRENT_BRANCH" --json url -q .url 2>/dev/null || true)"
if [[ -z "$PR_URL" ]]; then
  PR_URL="$(gh pr create --base main --head "$CURRENT_BRANCH" --title "$PR_TITLE" --body "$PR_BODY")"
fi
echo "PR: $PR_URL"

echo "==> Merging PR to main..."
gh pr merge "$PR_URL" --merge --delete-branch

echo "==> Syncing local main..."
git checkout main
git pull --ff-only origin main
echo "Shipped! $PR_URL"
