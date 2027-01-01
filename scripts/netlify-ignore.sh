#!/usr/bin/env bash
# Netlify's "ignore" command: exit 0 skips the build, exit 1 builds.
# Skips a production build unless release.txt changed since the last one.
[ "$CONTEXT" = production ] || exit 1
# The first build, or a build started by hand.
[ -n "$CACHED_COMMIT_REF" ] && [ "$CACHED_COMMIT_REF" != "$COMMIT_REF" ] || exit 1
git diff --quiet "$CACHED_COMMIT_REF" "$COMMIT_REF" -- release.txt || exit 1
echo "release.txt has not changed, so this waits for the weekly publish."
exit 0
