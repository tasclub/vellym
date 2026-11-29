#!/bin/sh
set -eu

VELLYM_SMOKE_ROOT="$(mktemp -d)"
PACK_JSON="$(npm pack --workspace vellym --pack-destination "$VELLYM_SMOKE_ROOT" --json)"
PACK_FILE="$(node -e 'const fs=require("node:fs"); const value=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(value[0].filename)' <<EOF
$PACK_JSON
EOF
)"
# The public plugins and their API, packed the same way, for an init --plugins project.
PLUGIN_FILES=""
for workspace in @vellym/plugin-api @vellym/tickets @vellym/kanban @vellym/wbs @vellym/design; do
  PLUGIN_JSON="$(npm pack --workspace "$workspace" --pack-destination "$VELLYM_SMOKE_ROOT" --json)"
  PLUGIN_FILE="$(printf '%s' "$PLUGIN_JSON" | node -e 'const fs=require("node:fs"); process.stdout.write(JSON.parse(fs.readFileSync(0,"utf8"))[0].filename)')"
  PLUGIN_FILES="$PLUGIN_FILES $VELLYM_SMOKE_ROOT/$PLUGIN_FILE"
done
# The design plugin embeds third-party code: its tarball carries the notices.
DESIGN_FILE="$(basename "$PLUGIN_FILE")"
tar -xzf "$VELLYM_SMOKE_ROOT/$DESIGN_FILE" -C "$VELLYM_SMOKE_ROOT" package/THIRD-PARTY-NOTICES.md
for name in paper react-colorful jspdf svg2pdf.js; do
  grep -q "^## $name " "$VELLYM_SMOKE_ROOT/package/THIRD-PARTY-NOTICES.md"
done
if tar -tzf "$VELLYM_SMOKE_ROOT/$DESIGN_FILE" | grep -q '\.build/'; then
  echo "the design tarball must not carry the build metafiles" >&2
  exit 1
fi
mkdir -p "$VELLYM_SMOKE_ROOT/consumer"
cd "$VELLYM_SMOKE_ROOT/consumer"
npm init -y >/dev/null
npm install "$VELLYM_SMOKE_ROOT/$PACK_FILE" >/dev/null
./node_modules/.bin/vellym init "$VELLYM_SMOKE_ROOT/example" \
  --language ja --plugins tickets,kanban,wbs,design
# Install what init declared from the packed tarballs instead of the registry.
grep -q '"@vellym/wbs"' "$VELLYM_SMOKE_ROOT/example/package.json"
grep -q '"@vellym/design"' "$VELLYM_SMOKE_ROOT/example/package.json"
(cd "$VELLYM_SMOKE_ROOT/example" && npm install --no-save "$VELLYM_SMOKE_ROOT/$PACK_FILE" $PLUGIN_FILES >/dev/null)
# A canvas with one board, opened by the installed design plugin.
mkdir -p "$VELLYM_SMOKE_ROOT/example/docs/design/+boards"
cat > "$VELLYM_SMOKE_ROOT/example/docs/design/canvas.yaml" <<'YAML'
apiVersion: vellym.tasclub.com/v1
kind: DesignCanvas
metadata:
  name: smoke-canvas
  title: smoke-canvas
spec:
  formatVersion: 1
YAML
cat > "$VELLYM_SMOKE_ROOT/example/docs/design/+boards/home.yaml" <<'YAML'
apiVersion: vellym.tasclub.com/v1
kind: DesignBoard
metadata:
  name: smoke-home
  title: smoke-home
spec:
  canvas: smoke-canvas
  x: 0
  y: 0
  root:
    id: root
    type: frame
    width: 320
    height: 200
    children: []
YAML
./node_modules/.bin/vellym validate --config "$VELLYM_SMOKE_ROOT/example/docs/vellym.config.yaml"
./node_modules/.bin/vellym build --config "$VELLYM_SMOKE_ROOT/example/docs/vellym.config.yaml"
# buildの出力ディレクトリは日時付きのため、生成物の存在だけを確認する。
test -n "$(find "$VELLYM_SMOKE_ROOT/example/docs/dist" -name index.html -print -quit)"
test -n "$(grep -rl smoke-canvas "$VELLYM_SMOKE_ROOT/example/docs/dist" | head -n 1)"
# The dev server starts with the packed plugins and serves the canvas with the design view.
PORT="$(node -e 'const s=require("node:net").createServer().listen(0,"127.0.0.1",()=>{process.stdout.write(String(s.address().port));s.close();})')"
./node_modules/.bin/vellym dev --config "$VELLYM_SMOKE_ROOT/example/docs/vellym.config.yaml" --port "$PORT" >"$VELLYM_SMOKE_ROOT/dev.log" 2>&1 &
DEV_PID=$!
trap 'kill "$DEV_PID" 2>/dev/null || true' EXIT
ready=""
for _ in $(seq 1 100); do
  if curl -sf "http://127.0.0.1:$PORT/api/v1/bootstrap" >"$VELLYM_SMOKE_ROOT/bootstrap.json"; then ready=1; break; fi
  sleep 0.2
done
if [ -z "$ready" ]; then cat "$VELLYM_SMOKE_ROOT/dev.log" >&2; exit 1; fi
grep -q '"url":"/plugins/design/index.js"' "$VELLYM_SMOKE_ROOT/bootstrap.json"
curl -sf "http://127.0.0.1:$PORT/plugins/design/index.js" >/dev/null
curl -sf "http://127.0.0.1:$PORT/api/v1/repository" | grep -q '"smoke-canvas"'
kill "$DEV_PID"
printf 'tarball smoke test passed: %s\n' "$VELLYM_SMOKE_ROOT"
