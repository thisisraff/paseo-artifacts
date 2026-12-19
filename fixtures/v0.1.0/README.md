# Artifacts v0.1.0 upgrade baseline

Keep these synthetic bytes frozen. Add a separate fixture for a later release.
The fixture contains no machine data or absolute paths.

- `store/` is a plugin-data tree for project ID `coast`. It has a starred, archived deck with a speaker note, an archive marker, a revision log and its SHA-256 objects. The test uses the synthetic workspace path `/synthetic/coast` only as a hash input.
- `workspace/` represents a checkout inherited from an unversioned installation. It includes a design, a spreadsheet with a formatted cell and plain Markdown.

Run `npm test -- tests/upgrade.test.ts`. All writes happen in temporary copies.
