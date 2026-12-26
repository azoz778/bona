// The daemon's entry module (index.mjs), run against fakes. Not a test file: tests import it.
//
// index.mjs starts polling WhatsApp the moment it is imported, so a test could only read its
// source. loadDaemon() builds the SAME source into a function instead: every `import` line
// becomes a binding taken from the real module (or from a fake the test hands in), and the
// last line, the one that calls main(), is dropped. Nothing else is rewritten: pollGroup,
// enqueue, drain, handlePdf, handleVideo, publishEdit ... are the daemon's own code.
//
// What can reach the outside is ALWAYS a fake: the config (the real loadConfig reads
// ~/.secrets), the Evolution client, git (lib/publish.mjs), the brochure pipeline and the
// content matcher (both call a model) and ffmpeg (prepareVideo). The defaults throw, so a test
// that forgets one fails loudly instead of touching a live service.
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const INDEX = fileURLToPath(new URL('../index.mjs', import.meta.url));
const IMPORT_LINE = /^import\s+(.+?)\s+from\s+'([^']+)';[ \t]*$/gm;
const MAIN_LINE = /^main\(\)\.catch\(.*\);[ \t]*$/m;

/** What the harness hands back from inside index.mjs. A name that is gone there fails the load. */
const EXPOSED = ['pollGroup', 'requeueWaitingVideos', 'replayPendingJobs', 'enqueue', 'drain', 'handleCommand', 'publishEdit', 'shutdown', 'queue', 'state', 'cfg', 'busy'];

const notFaked = (name) => () => { throw new Error(`daemon-harness: ${name} is not faked in this test`); };

/**
 * @param {object} opts
 * @param {object} opts.cfg     the daemon's config (temp paths only); stands in for loadConfig()
 * @param {object} opts.evo     a fake Evolution client: findMessages, sendText, downloadMedia
 * @param {Record<string, object>} [opts.fakes]   import specifier as written in index.mjs
 *        (e.g. './lib/publish.mjs') -> the exports to replace in that module
 * @returns {Promise<object>} the daemon's own functions and state, plus:
 *   events   every log line as {level, event, ...fields}
 *   tick()   one turn of main()'s loop for one group: poll, then bring parked clips back
 *   idle()   resolves when nothing is queued and nothing is in flight
 */
export async function loadDaemon({ cfg, evo, fakes = {} } = {}) {
  if (!cfg || !evo) throw new Error('daemon-harness: a test cfg and a fake Evolution client are required');
  const events = [];
  const logTo = (level) => (event, fields) => { events.push({ level, event, ...(fields || {}) }); };
  const forced = {
    './lib/env.mjs': { loadConfig: () => cfg },
    './lib/evolution.mjs': { createEvolutionClient: () => evo },
    './lib/log.mjs': { log: { debug: logTo('debug'), info: logTo('info'), warn: logTo('warn'), error: logTo('error') } },
    './lib/pause.mjs': { intakeSwitchOn: () => true },
    './lib/pipeline.mjs': { processPdf: notFaked('processPdf') },
    './lib/publish.mjs': {
      assertCleanTree: notFaked('assertCleanTree'), gitPull: notFaked('gitPull'), pushLeftover: async () => ({ pushed: 0, held: 0 }), gitCommitPush: notFaked('gitCommitPush'),
      rebuild: notFaked('rebuild'), resetTree: notFaked('resetTree'), waitForLive: notFaked('waitForLive'),
      waitForCatalogue: notFaked('waitForCatalogue'), deletedSince: notFaked('deletedSince'),
    },
    './lib/video.mjs': { prepareVideo: notFaked('prepareVideo') },
    './lib/video-match.mjs': { matchVideoToListing: notFaked('matchVideoToListing') },
  };

  const src = fs.readFileSync(INDEX, 'utf8').replace(/^#!.*\n/, '\n');
  const real = {};
  for (const [, , spec] of src.matchAll(IMPORT_LINE)) {
    real[spec] = await import(spec.startsWith('.') ? new URL(spec, pathToFileURL(INDEX)).href : spec);
  }
  const mod = (spec) => ({ ...real[spec], ...forced[spec], ...fakes[spec] });
  const unknown = Object.keys(fakes).filter((spec) => !(spec in real));
  if (unknown.length) throw new Error(`daemon-harness: index.mjs does not import ${unknown.join(', ')}`);

  let body = src.replace(IMPORT_LINE, (line, what, spec) => {
    const from = `__mod(${JSON.stringify(spec)})`;
    if (what.startsWith('* as ')) return `const ${what.slice(5)} = ${from};`;
    if (what.startsWith('{')) return `const ${what} = ${from};`;
    return `const ${what} = ${from}.default;`;
  });
  if (/^\s*import[\s{*(]/m.test(body)) throw new Error('daemon-harness: index.mjs has an import this harness cannot read (one line, single quotes)');
  if (!MAIN_LINE.test(body)) throw new Error('daemon-harness: the main() call at the end of index.mjs was not found');
  body = body.replace(MAIN_LINE, '');

  // eslint-disable-next-line no-new-func -- the daemon's own source, read from this repo
  const daemon = new Function('__mod', `'use strict';${body}\nreturn { ${EXPOSED.join(', ')} };`)(mod);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  return {
    ...daemon,
    events,
    /** main()'s loop body for one group (the retry replay left out): poll, requeue, kick the queue. */
    async tick(group) {
      await daemon.pollGroup(group);
      daemon.requeueWaitingVideos();
      if (daemon.queue.length) daemon.drain();
    },
    async idle({ timeoutMs = 10000 } = {}) {
      const end = Date.now() + timeoutMs;
      while (daemon.busy()) {
        if (Date.now() > end) throw new Error('daemon-harness: the worker did not go idle');
        await sleep(2);
      }
    },
  };
}
