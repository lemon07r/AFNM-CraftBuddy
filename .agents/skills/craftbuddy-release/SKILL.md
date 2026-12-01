---
name: craftbuddy-release
description: Use for version bumps, release validation, Workshop description or upload, and release tags.
---

# Release CraftBuddy

1. Bump `package.json`, add the newest release at the top of `CHANGELOG.md`, and refresh the rolling Workshop section in `docs/WORKSHOP_DESCRIPTION.md`. For a game retarget, update [mechanics parity](../../../docs/MECHANICS_PARITY.md) and the [runtime evidence](../../../docs/RUNTIME_EVIDENCE.md).
2. Run the [surface checks](../../../docs/DEVELOPMENT.md#validation-matrix) and `bun run release:validate`. Review the diff, commit only the release changes and push main.
3. With Steam logged into the owning account and the sibling `ModUploader-AFNM` checkout present, upload item `3661729323`:

   ```bash
   bun run workshop:upload -- --change-note "vX.Y.Z - What changed" --description-file docs/WORKSHOP_DESCRIPTION.md
   ```

   Omit `--description-file` only if the public body should stay unchanged. On a parameter error, check the 8,000-character limit before changing uploader flags.

4. After Workshop succeeds, tag the pushed commit `vX.Y.Z` and push the tag. The tag workflow validates the package version and publishes the zip to GitHub. Verify the package, Workshop change note and tag agree.
