#!/bin/bash
set -euo pipefail

APP_NAME="EBARTNET-UI"
BUNDLE_ID="pl.ebartnet.edex-ui-bk"
TARGET_DIR="/Applications"
TARGET_APP="$TARGET_DIR/$APP_NAME.app"
LOCK_DIR="$TARGET_DIR/.EBARTNET-UI-update.lock"
BACKUP_DIR="$HOME/Library/Application Support/EBARTNET-UI/backups"

script_dir="$(cd "$(dirname "$0")" && pwd -P)"
repo_root="$(cd "$script_dir/.." && pwd -P)"
install_only=0
candidate_install=0
candidate_app=""
release_notes=""
expected_version=""
if [[ "${1:-}" == "--install-candidate" && $# == 4 ]]; then
  candidate_install=1
  candidate_app="$(cd "$(dirname "$2")" && pwd -P)/$(basename "$2")"
  release_notes="$3"
  expected_version="$4"
elif [[ "${1:-}" == "--install-only" && $# == 1 ]]; then
  install_only=1
elif [[ $# -gt 0 ]]; then
  printf 'Usage: %s [--install-only]\n' "$0" >&2
  exit 2
fi

if [[ "$(uname -s)" != Darwin ]]; then
  printf 'Ten skrypt aktualizuje aplikację macOS i może działać tylko na macOS.\n' >&2
  exit 1
fi

# Refuse to replace an app that launched this shell: doing so would terminate
# the updater along with this PTY. Use Terminal.app or another independent shell.
ancestor="$$"
while [[ "$ancestor" -gt 1 ]]; do
  ancestor_command="$(/bin/ps -p "$ancestor" -o command= 2>/dev/null || true)"
  if [[ "$ancestor_command" == *"$TARGET_APP/Contents/MacOS/EBARTNET-UI"* ]]; then
    printf 'Ten terminal działa wewnątrz EBARTNET-UI. Uruchom aktualizację z Terminal.app.\n' >&2
    exit 1
  fi
  ancestor="$(/bin/ps -p "$ancestor" -o ppid= 2>/dev/null | tr -d ' ' || true)"
  [[ -n "$ancestor" ]] || break
done

case "$(uname -m)" in
  arm64) builder_arch=arm64; output_dir=mac-arm64 ;;
  x86_64) builder_arch=x64; output_dir=mac ;;
  *) printf 'Nieobsługiwana architektura Maca: %s\n' "$(uname -m)" >&2; exit 1 ;;
esac

if [[ -w "$TARGET_DIR" ]]; then
  NEED_SUDO=0
else
  NEED_SUDO=1
  sudo -v
fi

run_privileged() {
  if [[ "$NEED_SUDO" == 1 ]]; then sudo "$@"; else "$@"; fi
}

# Atomic lock acquisition prevents two installers from racing their swaps.
if ! run_privileged /bin/mkdir "$LOCK_DIR" 2>/dev/null; then
  printf 'Inna aktualizacja już działa albo pozostawiła blokadę: %s\n' "$LOCK_DIR" >&2
  exit 1
fi
stage=""
backup=""
failed_new=""
had_old=0
installed_new=0

cleanup() {
  result=$?
  trap - EXIT
  if [[ "$result" -ne 0 && "$installed_new" == 1 && -d "$TARGET_APP" ]]; then
    failed_new="$BACKUP_DIR/$APP_NAME-failed-$(/bin/date -u '+%Y%m%dT%H%M%SZ')-$$.app"
    /bin/mkdir -p "$BACKUP_DIR"
    run_privileged /bin/mv "$TARGET_APP" "$failed_new" \
      || printf 'Nie przeniosłam nieudanej nowej wersji; pozostaje w %s\n' "$TARGET_APP" >&2
  fi
  if [[ "$result" -ne 0 && "$had_old" == 1 && -n "$backup" && -d "$backup" && ! -e "$TARGET_APP" ]]; then
    run_privileged /bin/mv "$backup" "$TARGET_APP" \
      || printf 'Nie udało się przywrócić poprzedniej wersji: %s\n' "$backup" >&2
  fi
  if [[ -n "$stage" && -d "$stage" ]]; then run_privileged /bin/rm -rf "$stage"; fi
  run_privileged /bin/rmdir "$LOCK_DIR"
  exit "$result"
}
trap cleanup EXIT
stage="$(run_privileged /usr/bin/mktemp -d "$LOCK_DIR/stage.XXXXXX")"

# Hold the lock before npm ci so concurrent runs cannot mutate node_modules
# or compete for the same electron-builder output directory.
if [[ "$install_only" == 0 && "$candidate_install" == 0 ]]; then
  cd "$repo_root"
  [[ -f package-lock.json ]] || { printf 'Brak package-lock.json.\n' >&2; exit 1; }
  npm ci --cache "$HOME/Library/Caches/EBARTNET-UI/npm-cache"
  npm test
  npm exec electron-builder -- --mac --"$builder_arch" --dir
fi

if [[ -n "$candidate_app" ]]; then
  source_app="$candidate_app"
else
  source_app="$repo_root/dist/$output_dir/$APP_NAME.app"
fi
[[ -d "$source_app" ]] || { printf 'Nie znaleziono zbudowanej aplikacji: %s\n' "$source_app" >&2; exit 1; }
source_bundle_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$source_app/Contents/Info.plist")"
[[ "$source_bundle_id" == "$BUNDLE_ID" ]] || { printf 'Nieprawidłowy bundle ID źródła.\n' >&2; exit 1; }
/usr/bin/codesign --verify --deep --strict "$source_app"

# Copy and verify the complete bundle before asking the running app to quit.
run_privileged /usr/bin/ditto "$source_app" "$stage/$APP_NAME.app"
run_privileged /usr/bin/codesign --verify --deep --strict "$stage/$APP_NAME.app"
staged_bundle_id="$(run_privileged /usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$stage/$APP_NAME.app/Contents/Info.plist")"
[[ "$staged_bundle_id" == "$BUNDLE_ID" ]] || { printf 'Nieprawidłowy bundle ID kopii instalacyjnej.\n' >&2; exit 1; }
staged_version="$(run_privileged /usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$stage/$APP_NAME.app/Contents/Info.plist")"
if [[ -n "$expected_version" && "$staged_version" != "$expected_version" ]]; then
  printf 'Pakiet kandydujący zmienił się. Wybrano %s, znaleziono %s.\n' "$expected_version" "$staged_version" >&2
  exit 1
fi
installed_current_version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$TARGET_APP/Contents/Info.plist" 2>/dev/null || true)"
if [[ -n "$installed_current_version" ]]; then
  compare_candidate="$staged_version"
  compare_current="$installed_current_version"
  if [[ "$staged_version" == "$installed_current_version" ]]; then
    compare_candidate="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$stage/$APP_NAME.app/Contents/Info.plist")"
    compare_current="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$TARGET_APP/Contents/Info.plist")"
  fi
  is_newer="$(/usr/bin/awk -v candidate="$compare_candidate" -v current="$compare_current" 'BEGIN { split(candidate, c, "."); split(current, r, "."); for (i = 1; i <= 4; i++) { if ((c[i] + 0) > (r[i] + 0)) { print "yes"; exit } if ((c[i] + 0) < (r[i] + 0)) { print "no"; exit } } print "no" }')"
  if [[ "$is_newer" != yes ]]; then
    printf 'Pakiet %s nie jest nowszy niż zainstalowana wersja %s.\n' "$staged_version" "$installed_current_version" >&2
    exit 1
  fi
fi

running_pid="$(/usr/bin/pgrep -f '^/Applications/EBARTNET-UI.app/Contents/MacOS/EBARTNET-UI$' || true)"
if [[ -n "$running_pid" ]]; then
  printf 'Zamykam EBARTNET-UI. Otwarte terminale i ich uruchomione polecenia zakończą się wraz z aplikacją.\n'
  /usr/bin/osascript -e 'tell application id "pl.ebartnet.edex-ui-bk" to quit' >/dev/null || true
  for _ in {1..30}; do
    if ! /usr/bin/pgrep -f '^/Applications/EBARTNET-UI.app/Contents/MacOS/EBARTNET-UI$' >/dev/null; then break; fi
    sleep 1
  done
  if /usr/bin/pgrep -f '^/Applications/EBARTNET-UI.app/Contents/MacOS/EBARTNET-UI$' >/dev/null; then
    printf 'Aplikacja nie zamknęła się. Przerywam; obecna instalacja pozostała bez zmian.\n' >&2
    exit 1
  fi
fi

/bin/mkdir -p "$BACKUP_DIR"
if [[ -e "$TARGET_APP" ]]; then
  stamp="$(/bin/date -u '+%Y%m%dT%H%M%SZ')"
  backup="$BACKUP_DIR/$APP_NAME-$stamp-$$.app"
  run_privileged /bin/mv "$TARGET_APP" "$backup"
  had_old=1
fi

run_privileged /bin/mv "$stage/$APP_NAME.app" "$TARGET_APP"
installed_new=1
/usr/bin/codesign --verify --deep --strict "$TARGET_APP"
installed_bundle_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$TARGET_APP/Contents/Info.plist")"
[[ "$installed_bundle_id" == "$BUNDLE_ID" ]] || { printf 'Nieprawidłowy bundle ID po instalacji.\n' >&2; exit 1; }
installed_version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$TARGET_APP/Contents/Info.plist")"

if [[ -n "$installed_current_version" ]]; then
  support_dir="$HOME/Library/Application Support/EBARTNET-UI"
  mkdir -p "$support_dir/updates"
  printf '%s\n' "$installed_version" > "$support_dir/updates/update-installed-version.txt"
  notes_source="$release_notes"
  if [[ -z "$notes_source" && -f "$repo_root/release-notes.txt" ]]; then notes_source="$repo_root/release-notes.txt"; fi
  if [[ -f "$notes_source" ]]; then
    cp "$notes_source" "$support_dir/updates/installed-release-notes.txt"
  fi
fi

printf '\nZainstalowano %s w wersji %s. Dane userData są zachowane.\n' "$APP_NAME" "$installed_version"
printf 'Uruchom: open /Applications/%s.app\n' "$APP_NAME"
if [[ -n "$backup" ]]; then printf 'Kopia poprzedniej wersji: %s\n' "$backup"; fi
if /usr/bin/codesign -dv --verbose=2 "$TARGET_APP" 2>&1 | /usr/bin/grep -q 'Signature=adhoc'; then
  printf 'Podpis jest ad hoc; bez Developer ID aplikacja nie jest notaryzowana.\n'
fi
if [[ "$candidate_install" == 1 ]]; then
  /usr/bin/open -a "$TARGET_APP"
fi
