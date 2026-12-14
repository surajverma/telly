// Telly's version. Bump it with each release, add a CHANGELOG entry, and tag
// the commit vX.Y.Z: CI checks the tag matches and publishes the image under
// that version.
export const VERSION = "1.0.0";

// The exact build, stamped in when the image is built (commit and date), so
// Settings shows which code is actually running. "dev" when run from source.
export const BUILD = "dev";
