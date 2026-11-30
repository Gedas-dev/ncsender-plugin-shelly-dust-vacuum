#!/usr/bin/env bash
# Prints discord-news.md as a Discord message (JSON): the first line is the
# title, the rest the text. IMAGE is an optional picture path in the repo.
set -euo pipefail
TITLE="$(head -n 1 discord-news.md)"
DESC="$(tail -n +2 discord-news.md | sed '/./,$!d' | head -c 3900)"
URL=""
[ -n "${IMAGE:-}" ] && [ -f "$IMAGE" ] && URL="https://raw.githubusercontent.com/$GITHUB_REPOSITORY/$GITHUB_SHA/$IMAGE"
jq -n --arg title "$TITLE" --arg desc "$DESC" --arg image "$URL" '
  {embeds: [({title: $title, description: $desc, color: 1941124}
     + (if $image != "" then {image: {url: $image}} else {} end))]}'
