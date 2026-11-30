#!/usr/bin/env bash
# Asks for SUPABASE_SECRET_KEY with HIDDEN input and stores it in .env (which is git-ignored).
# The key is never printed, never passed on a command line, never sent anywhere.
#   bash server/db/set-secret-key.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
[ -f .env ] || cp .env.example .env

printf 'Paste your Supabase SECRET key (starts with sb_secret_) and press Enter.\nNothing will show while you paste, that is normal: '
IFS= read -rs KEY
echo
KEY="$(printf '%s' "$KEY" | tr -d '[:space:]"'"'")"

case "$KEY" in
  "")              echo "Nothing entered. .env was not changed."; exit 1 ;;
  sb_publishable_*) echo "That is the PUBLISHABLE key. Open Supabase -> Project Settings -> API Keys and copy the SECRET key instead. .env was not changed."; exit 1 ;;
  sb_secret_*)     ;;
  *.*.*)           ;; # legacy service_role JWT
  *)               echo "That does not look like a secret key (expected sb_secret_...). .env was not changed."; exit 1 ;;
esac

BNL_KEY="$KEY" python3 -I - <<'PY'
import os
key = os.environ["BNL_KEY"]
lines = open(".env", encoding="utf-8").read().splitlines()
out, done = [], False
for line in lines:
    if line.startswith("SUPABASE_SECRET_KEY="):
        out.append("SUPABASE_SECRET_KEY=" + key); done = True
    else:
        out.append(line)
if not done:
    out.append("SUPABASE_SECRET_KEY=" + key)
open(".env", "w", encoding="utf-8").write("\n".join(out) + "\n")
print("Saved SUPABASE_SECRET_KEY to .env (%d characters, value not shown)." % len(key))
PY
chmod 600 .env
echo "Done. You can close this tab."
