#!/bin/bash
set -euo pipefail

if [[ "$(uname -s)" != Darwin ]]; then
  printf 'Lokalne wydania EBARTNET-UI publikuje się z macOS.\n' >&2
  exit 1
fi

repo_root="$(cd "$(dirname "$0")/.." && pwd -P)"
case "$(uname -m)" in
  arm64) source_app="$repo_root/dist/mac-arm64/EBARTNET-UI.app" ;;
  x86_64) source_app="$repo_root/dist/mac/EBARTNET-UI.app" ;;
  *) printf 'Nieobsługiwana architektura Maca.\n' >&2; exit 1 ;;
esac
[[ -d "$source_app" ]] || { printf 'Najpierw zbuduj pakiet: %s\n' "$source_app" >&2; exit 1; }
[[ -f "$repo_root/release-notes.txt" ]] || { printf 'Brak release-notes.txt.\n' >&2; exit 1; }

support_dir="$HOME/Library/Application Support/EBARTNET-UI"
updates_dir="$support_dir/updates"
mkdir -p "$updates_dir"
lock="$updates_dir/.publish.lock"
mkdir "$lock" || { printf 'Publikacja aktualizacji już trwa.\n' >&2; exit 1; }
stage="$updates_dir/.pending.$$"
backup="$updates_dir/.previous.$$"
candidate="$stage/EBARTNET-UI.app"
published=0
cleanup() {
  result=$?
  trap - EXIT
  if [[ "$result" -ne 0 && -e "$backup" ]]; then
    rm -rf "$updates_dir/pending"
    mv "$backup" "$updates_dir/pending"
  elif [[ "$published" == 1 && -e "$backup" ]]; then
    rm -rf "$backup"
  fi
  rm -rf "$stage"
  rmdir "$lock"
  exit "$result"
}
trap cleanup EXIT
mkdir -p "$stage"
/usr/bin/ditto "$source_app" "$candidate"
/usr/bin/codesign --verify --deep --strict "$candidate"
version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$candidate/Contents/Info.plist")"
[[ "$version" =~ ^[0-9]+(\.[0-9]+){1,3}$ ]] || { printf 'Nieprawidłowa wersja pakietu.\n' >&2; exit 1; }
cp "$repo_root/release-notes.txt" "$stage/release-notes.txt"

if [[ -e "$updates_dir/pending" ]]; then
  mv "$updates_dir/pending" "$backup"
fi
mv "$stage" "$updates_dir/pending"
published=1
printf 'Lokalna aktualizacja %s opublikowana w %s\n' "$version" "$updates_dir/pending"
