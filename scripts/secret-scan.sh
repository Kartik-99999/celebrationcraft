#!/usr/bin/env bash
# scripts/secret-scan.sh — tracked-files secret scanner (used by CI).
# Usage: scripts/secret-scan.sh [file...]   (default: git ls-files)
# A finding is suppressed ONLY by an exact entry in secret-scan.allowlist:
#   <path-glob><TAB><fixed-substring><TAB><reason>
# Exit 0 when clean, 1 on any unsuppressed finding.
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ALLOW="$SCRIPT_DIR/secret-scan.allowlist"
PATTERN='rzp_(test|live)_[A-Za-z0-9]{6,}|BEGIN (RSA )?PRIVATE KEY|sk_live_[A-Za-z0-9]+|ghp_[A-Za-z0-9]{10,}|gho_[A-Za-z0-9]{10,}|AKIA[0-9A-Z]{16}|xox[bpas]-[A-Za-z0-9-]+|eyJ[A-Za-z0-9_-]{20,}'

files=()
if [ "$#" -gt 0 ]; then
  files=("$@")
else
  while IFS= read -r f; do files+=("$f"); done < <(git ls-files)
fi
[ "${#files[@]}" -eq 0 ] && { echo "secret-scan: no files"; exit 0; }

hits=0
while IFS= read -r line; do
  f="${line%%:*}"
  # The scanner never scans its own definition (circular by construction).
  case "$f" in scripts/secret-scan.sh|scripts/secret-scan.allowlist) continue;; esac
  suppressed=0
  while IFS=$'\t' read -r glob fixed _reason || [ -n "$glob" ]; do
    case "$glob" in ''|'#'*) continue;; esac
    # shellcheck disable=SC2053
    if [[ "$f" == $glob && "$line" == *"$fixed"* ]]; then suppressed=1; break; fi
  done < "$ALLOW"
  if [ "$suppressed" -eq 0 ]; then echo "POSSIBLE SECRET: $line"; hits=1; fi
done < <(grep -rnE -I -- "$PATTERN" "${files[@]}" 2>/dev/null || true)

if [ "$hits" -eq 0 ]; then echo "secret scan clean"; exit 0; fi
echo "secret scan FAILED: unsuppressed findings above" >&2
exit 1
