// A stand-in for our Git server in the tests: `git http-backend` (git's own smart-HTTP server) behind a small node http
// server on 127.0.0.1 that wants exactly one Authorization header, the one in STUB_EXPECT_AUTH. Without it, with
// another one, or with two, it answers 401 as Forgejo does. It runs in a child process: the scripts under test call git
// with spawnSync, which blocks the test's own event loop, so a server inside the test process could never answer.
// Every request is one JSON line in the log file: method, path, and the Authorization header as ok / none / bad / 2+.
// Two more modes, for the redirect test: redirect: { status, to } answers every request with that status (301, 307)
// and Location: <to><path and query> (another host); open: true serves every request, with or without the header
// (it still records which header came).
//
//   const stub = await startGitHttp({ root, expectAuth, log });   // root holds azoz778/bona.git (a bare repo)
//   stub.url   -> http://127.0.0.1:<port>      stub.requests() -> [{ method, path, auth }]      await stub.stop()
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);

export function startGitHttp({ root, expectAuth, log, redirect = null, open = false }) {
  const modes = {};
  if (redirect) Object.assign(modes, { STUB_REDIRECT_STATUS: String(redirect.status), STUB_REDIRECT_TO: redirect.to });
  if (open) modes.STUB_OPEN = '1';
  const child = spawn(process.execPath, [SELF, root, log], {
    env: { PATH: process.env.PATH, HOME: root, STUB_EXPECT_AUTH: expectAuth, LC_ALL: 'C', ...modes },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  return new Promise((resolve, reject) => {
    let buf = '';
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`git-http-stub exited with ${code} before it listened`)));
    child.stdout.on('data', (d) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      const { port } = JSON.parse(buf.slice(0, nl));
      child.removeAllListeners('exit');
      let exited = null;
      child.on('exit', (code, signal) => { exited = { code, signal }; });
      resolve({
        url: `http://127.0.0.1:${port}`,
        requests: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []),
        // Closing its stdin ends it (also when the test process dies first); this child only, never a kill by name.
        // A stub that already ended (it crashed) fails the test here instead of leaving it waiting for ever.
        stop: () => new Promise((done, fail) => {
          if (exited) {
            if (exited.code === 0) done();
            else fail(new Error(`git-http-stub ended during the test (${exited.signal ?? `exit ${exited.code}`}); its error is above`));
            return;
          }
          child.once('exit', () => done());
          child.stdin.end();
        }),
      });
    });
  });
}

function serve(root, log, expectAuth, { redirectStatus, redirectTo, open }) {
  const server = http.createServer((req, res) => {
    const auths = req.headersDistinct?.authorization ?? [];
    const auth = auths.length === 0 ? 'none' : auths.length > 1 ? '2+' : auths[0] === expectAuth ? 'ok' : 'bad';
    const u = new URL(req.url, 'http://stub');
    fs.appendFileSync(log, `${JSON.stringify({ method: req.method, path: u.pathname, auth })}\n`);
    if (redirectStatus) {
      req.resume();
      res.writeHead(redirectStatus, { location: `${redirectTo}${req.url}`, 'content-type': 'text/plain' });
      res.end('moved\n');
      return;
    }
    if (auth !== 'ok' && !open) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="stub"', 'content-type': 'text/plain' });
      res.end('sign-in needed\n');
      return;
    }
    const body = [];
    req.on('data', (c) => body.push(c));
    req.on('end', () => {
      const input = Buffer.concat(body);
      const cgi = spawn('git', ['http-backend'], {
        env: {
          PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', REMOTE_USER: 'ci', REMOTE_ADDR: '127.0.0.1',
          REQUEST_METHOD: req.method, PATH_INFO: decodeURIComponent(u.pathname), QUERY_STRING: u.search.slice(1),
          CONTENT_TYPE: req.headers['content-type'] ?? '', CONTENT_LENGTH: String(input.length),
          HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '', GIT_PROTOCOL: req.headers['git-protocol'] ?? '',
        },
        stdio: ['pipe', 'pipe', 'inherit'],
      });
      const outChunks = [];
      let answered = false;
      const fail = (why) => { if (answered) return; answered = true; res.writeHead(500, { 'content-type': 'text/plain' }); res.end(`${why}\n`); };
      // A git http-backend that cannot start (the machine short of processes) is a 500 for this request, never the
      // end of the stub.
      cgi.on('error', (e) => fail(`git http-backend: ${e.code ?? e.message}`));
      cgi.stdout.on('data', (c) => outChunks.push(c));
      cgi.on('close', () => {
        if (answered) return;
        const all = Buffer.concat(outChunks);
        let split = all.indexOf('\r\n\r\n');
        let skip = 4;
        if (split < 0) { split = all.indexOf('\n\n'); skip = 2; }
        if (split < 0) { fail('git http-backend gave no headers'); return; }
        let status = 200;
        const headers = {};
        for (const line of all.subarray(0, split).toString('utf8').split(/\r?\n/)) {
          const i = line.indexOf(':');
          if (i < 0) continue;
          const k = line.slice(0, i).trim();
          const v = line.slice(i + 1).trim();
          if (k.toLowerCase() === 'status') status = Number.parseInt(v, 10);
          else headers[k] = v;
        }
        answered = true;
        res.writeHead(status, headers);
        res.end(all.subarray(split + skip));
      });
      // git http-backend answers a GET (info/refs) without reading its input; when it has ended (or never started)
      // before this write, the write fails with EPIPE. Unhandled, that error ended the whole stub once, under load;
      // the answer (or the 500 above) comes from stdout and 'close' / 'error'.
      cgi.stdin.on('error', () => {});
      cgi.stdin.end(input);
    });
  });
  server.listen(0, '127.0.0.1', () => process.stdout.write(`${JSON.stringify({ port: server.address().port })}\n`));
  process.stdin.on('end', () => { server.close(() => process.exit(0)); server.closeAllConnections(); });
  process.stdin.resume();
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  const [root, log] = process.argv.slice(2);
  serve(root, log, process.env.STUB_EXPECT_AUTH ?? '', {
    redirectStatus: Number.parseInt(process.env.STUB_REDIRECT_STATUS ?? '', 10) || 0,
    redirectTo: process.env.STUB_REDIRECT_TO ?? '',
    open: process.env.STUB_OPEN === '1',
  });
}
