// Where the repository is, with no side effects. lib/fonts.mjs re-exports these; modules on the
// publishing path (daily-publish.mjs, video-publish.mjs and what they import) take them from here,
// so they never run the renderer's fontconfig bootstrap (fonts.mjs writes a cache file at import,
// and the bona-daily@ service has a read-only home).
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SOCIAL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_ROOT = path.resolve(SOCIAL_DIR, '../..');
