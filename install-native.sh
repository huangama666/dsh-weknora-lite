#!/bin/bash
set -euo pipefail
umask 077
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

if [[ "$(uname -s):$(uname -m)" != Darwin:arm64 ]]; then
  printf '%s\n' 'This installer requires an Apple Silicon Mac.' >&2
  exit 1
fi

base="$1"
parent="$(dirname "$base")"
mkdir -p "$parent"
if [[ -e "$base" ]]; then
  printf '%s\n' 'An existing WeKnora directory must be repaired in place before reinstalling.' >&2
  exit 1
fi
if ! xcode-select -p >/dev/null; then
  printf '%s\n' 'Run xcode-select --install, then retry.' >&2
  exit 1
fi
for pair in go:go npm:node; do
  if ! command -v "${pair%:*}" >/dev/null; then
    brew install "${pair#*:}"
  fi
done
work="$(mktemp -d "$parent/.weknora-build.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
version=v0.9.0
curl --proto '=https' --proto-redir '=https' -fLsS --retry 2 "https://codeload.github.com/Tencent/WeKnora/tar.gz/refs/tags/$version" -o "$work/source.tgz"
tar -xzf "$work/source.tgz" -C "$work"
src="$work/WeKnora-${version#v}"
installer_dir="$(cd "$(dirname "$0")" && pwd)"
(cd "$src" && git apply "$installer_dir/lite-setup.patch")
(cd "$src/frontend" && npm ci --no-audit --no-fund && VITE_IS_DOCKER=false npm run build)
(cd "$src" && SKIP_FRONTEND=1 make build-lite)
stage="$work/install"
mkdir -p "$stage/migrations" "$stage/data"
cp "$src/WeKnora-lite" "$src/LICENSE" "$stage/"
cp "$src/docs/LITE.md" "$stage/README.md"
cp -R "$src/config" "$stage/config"
cp -R "$src/frontend/dist" "$stage/web"
cp -R "$src/migrations/sqlite" "$stage/migrations/sqlite"
cat > "$stage/start.sh" <<'START'
#!/bin/sh
set -eu
cd "$(dirname "$0")"
umask 077
exec ./WeKnora-lite
START
chmod 700 "$stage/start.sh"
cat > "$stage/.env.lite" <<'CONFIG'
GIN_MODE=release
LOG_LEVEL=info
SERVER_HOST=127.0.0.1
SERVER_PORT=8391
DB_DRIVER=sqlite
DB_PATH=./data/weknora.db
RETRIEVE_DRIVER=sqlite
STORAGE_TYPE=local
LOCAL_STORAGE_BASE_DIR=./data/files
STREAM_MANAGER_TYPE=memory
OLLAMA_BASE_URL=http://127.0.0.1:11434
WEKNORA_SANDBOX_MODE=disabled
NEO4J_ENABLE=false
ENABLE_GRAPH_RAG=false
DISABLE_REGISTRATION=true
CONFIG
printf 'SYSTEM_AES_KEY=%s\nJWT_SECRET=%s\nWEKNORA_DSH_SETUP_TOKEN=%s\n' "$(openssl rand -hex 16)" "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" >> "$stage/.env.lite"
test ! -e "$base"
mv "$stage" "$base"
