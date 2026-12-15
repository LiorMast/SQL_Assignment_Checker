#!/usr/bin/env bash
# Builds the local mirror of the live Ruppin Moodle from scratch (README.md): the code at the live release, a fresh
# site, then the seed from .cache/moodle-local/live.json and the local submissions. Run from anywhere:
#   tools/moodle-local/setup.sh                # MOODLE_TAG=v4.5.16 when the survey could not see the release
set -euo pipefail
cd "$(dirname "$0")/../.."
TOOLS=tools/moodle-local
export MIRROR_DIR="$PWD/.cache/moodle-local"
COMPOSE=(docker compose -f "$TOOLS/docker-compose.yml")

[ -f "$MIRROR_DIR/live.json" ] || { echo "No $MIRROR_DIR/live.json: run npx tsx $TOOLS/survey.ts first" >&2; exit 1; }
RELEASE=$(node -e 'console.log(require(process.argv[1]).release)' "$MIRROR_DIR/live.json")
TAG=${MOODLE_TAG:-${RELEASE:+v$RELEASE}}
[ -n "$TAG" ] || { echo "The survey saw no release: set MOODLE_TAG (e.g. MOODLE_TAG=v4.5.16)" >&2; exit 1; }
BOOST_UNION=v4.5-r56                                   # the live theme, latest for 4.5
SOLUTIONSHEET=d64352fc3164b117e0c51b9ce7fcfdc241d68d60 # assignfeedback_solutionsheet, enabled on the live assignments

unpack() { # <tarball url> <folder>
  rm -rf "$2" && mkdir -p "$2"
  curl -fsSL "$1" | tar -xz -C "$2" --strip-components=1
}

# 1. The code, downloaded once per version.
CODE="$TAG $BOOST_UNION $SOLUTIONSHEET"
if [ "$(cat "$MIRROR_DIR/moodle/.mirror-code" 2>/dev/null)" != "$CODE" ]; then
  echo "Downloading Moodle $TAG and plugins"
  unpack "https://github.com/moodle/moodle/archive/refs/tags/$TAG.tar.gz" "$MIRROR_DIR/moodle"
  unpack "https://github.com/moodle-an-hochschulen/moodle-theme_boost_union/archive/refs/tags/$BOOST_UNION.tar.gz" "$MIRROR_DIR/moodle/theme/boost_union"
  unpack "https://github.com/bostelm/moodle-assignfeedback_solutionsheet/archive/$SOLUTIONSHEET.tar.gz" "$MIRROR_DIR/moodle/mod/assign/feedback/solutionsheet"
  echo "$CODE" > "$MIRROR_DIR/moodle/.mirror-code"
fi
cp "$TOOLS/config.php" "$MIRROR_DIR/moodle/config.php"
if [ ! -d "$MIRROR_DIR/lang/he" ]; then
  MAJOR=$(sed -E 's/^v([0-9]+\.[0-9]+).*/\1/' <<< "$TAG")
  mkdir -p "$MIRROR_DIR/lang"
  curl -fsSL "https://download.moodle.org/download.php/direct/langpack/$MAJOR/he.zip" -o "$MIRROR_DIR/lang/he.zip"
  (cd "$MIRROR_DIR/lang" && unzip -qo he.zip && rm he.zip)
fi

# 2. The seed, and the mirror's logins (in $MIRROR_DIR/env).
npx tsx "$TOOLS/seed-data.ts"
set -a; . "$MIRROR_DIR/env"; set +a

# 3. A fresh site: new volumes, installed in Hebrew, then seeded.
"${COMPOSE[@]}" down -v --remove-orphans
"${COMPOSE[@]}" up -d --wait
moodle() { "${COMPOSE[@]}" exec -T -u www-data moodle "$@"; }
moodle php admin/cli/install_database.php --agree-license --lang=he --adminuser=admin --adminpass="$MIRROR_ADMIN_PASSWORD" \
  --adminemail=admin@moodle-local.invalid --fullname="Ruppin Moodle (local mirror)" --shortname=mirror >/dev/null
moodle php /tools/seed.php /seed/seed.json
# The ad-hoc tasks the submissions queued: the PDF annotation's conversion, which creates the grade rows as on the live site.
moodle php admin/cli/adhoc_task.php --execute >/dev/null

# 4. An empty mailbox: check.ts counts every email from here on.
curl -fsS -X DELETE http://127.0.0.1:8025/api/v1/messages >/dev/null
echo "Mirror ready: http://127.0.0.1:8085 (teacher and admin logins in $MIRROR_DIR/env), mail at http://127.0.0.1:8025"
