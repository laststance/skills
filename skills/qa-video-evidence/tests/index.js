/**
 * Entry for `node --test skills/qa-video-evidence/tests/`.
 *
 * Since Node 21, `node --test` reads a folder argument as a glob match and
 * loads the folder as a module instead of searching it, which lands here.
 * This file imports every `*.test.mjs` beside it, in name order, so the one
 * command runs the whole suite. Suites that open browser sessions scope their
 * hooks with `describe`, so they run safely in this one process.
 */
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  for (const file of fs.readdirSync(__dirname).filter((name) => name.endsWith('.test.mjs')).sort()) {
    await import(pathToFileURL(path.join(__dirname, file)).href);
  }
})();
