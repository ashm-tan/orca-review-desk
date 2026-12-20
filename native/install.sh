#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
target=${1:-"$HOME/.cache/orca-review-desk/target"}
version=$(sed -n 's/^version = "\([0-9.]*\)"$/\1/p' "$root/Cargo.toml")
test -n "$version"
dest="$HOME/.local/lib/orca-review-desk/$version"
cargo build --locked --release --target-dir "$target" --manifest-path "$root/Cargo.toml"
install -d -m 700 "$dest"
stage=$(mktemp "$dest/.review-desk-inbox.XXXXXXXX")
trap 'rm -f -- "$stage"' EXIT
install -m 700 "$target/release/review-desk-inbox" "$stage"
mv -f -- "$stage" "$dest/review-desk-inbox"
printf '%s\n' "$dest/review-desk-inbox"
