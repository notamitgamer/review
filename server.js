#!/usr/bin/env node
'use strict';

/*
 * review - a tiny, fast PR navigator for is-a-dev/register.
 * List of open PRs + details of the current one + `g` to open it on GitHub.
 * Uses the `gh` CLI you are already logged in with. No dependencies.
 *
 *   node server.js            -> http://localhost:4173
 *   REVIEW_MOCK=1 node server.js   (fake data, no GitHub)
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const MOCK = !!process.env.REVIEW_MOCK;
const REPO = process.env.REVIEW_REPO || 'is-a-dev/register';
const [OWNER, NAME] = REPO.split('/');
const PORT = Number(process.env.PORT) || 4173;
const HOST = '127.0.0.1';
const SYNC_MS = 15 * 1000; // light query, so this is cheap
const INDEX = path.join(__dirname, 'public', 'index.html');
const mock = MOCK ? require('./mock') : null;
const CACHE_DIR = path.join(__dirname, '.cache');
const SEEN_FILE = path.join(CACHE_DIR, MOCK ? 'seen.mock.json' : 'seen.json');

// "Opened" marks live here, not in the browser, so the counts survive reloads, a cleared browser or another port.
// Entries are kept after the PR is merged/closed: that is what makes "done" a running total.
// seen[number] = { n: times opened, f: first opened (ms), at: last opened (ms), sha: head commit when last opened }
let seen = {};
try { seen = JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8')) || {}; } catch { /* first run */ }

function saveSeen() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(SEEN_FILE + '.tmp', JSON.stringify(seen));
  fs.renameSync(SEEN_FILE + '.tmp', SEEN_FILE);
}

const int = (v, lo, hi) => (Number.isFinite(v) && v >= lo && v <= hi ? Math.floor(v) : null);

// Merging (never overwriting) keeps this safe to repeat and lets the browser hand over its old marks once.
function mergeMarks(marks) {
  if (!marks || typeof marks !== 'object') return;
  for (const [k, v] of Object.entries(marks)) {
    if (!/^\d{1,9}$/.test(k) || !v || typeof v !== 'object') continue;
    const n = int(v.n, 1, 1e6), at = int(v.at, 1, 4e12), f = int(v.f ?? v.at, 1, 4e12);
    if (n === null || at === null || f === null) continue;
    const sha = typeof v.sha === 'string' && /^[0-9a-f]{7,40}$/i.test(v.sha) ? v.sha : '';
    const o = seen[k];
    seen[k] = o
      ? { n: Math.max(o.n, n), f: Math.min(o.f, f), at: Math.max(o.at, at), sha: at >= o.at ? sha : o.sha }
      : { n, f, at, sha };
  }
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1024 * 1024) { reject(Object.assign(new Error('Body too large'), { code: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(Object.assign(new Error('Bad JSON'), { code: 400 })); }
    });
    req.on('error', reject);
  });
}

function gh(args) {
  return new Promise((resolve, reject) => {
    execFile('gh', args, { maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        if (err.code === 'ENOENT') return reject(new Error('`gh` CLI not found. Install it and run `gh auth login`.'));
        return reject(new Error((stderr || err.message || 'gh failed').trim()));
      }
      resolve(stdout);
    });
  });
}

const state = { rev: 0, prs: [], total: 0, loaded: 0, syncing: false, syncedAt: null, error: null };

// Only what the navigator shows. No bodies, diffs, comments or labels.
const QUERY = `
query($owner:String!,$name:String!,$after:String){
  repository(owner:$owner,name:$name){
    pullRequests(states:OPEN,first:100,after:$after,orderBy:{field:CREATED_AT,direction:ASC}){
      totalCount
      pageInfo{hasNextPage endCursor}
      nodes{
        number title url createdAt updatedAt isDraft mergeable
        additions deletions changedFiles headRefOid baseRefName headRefName
        headRepository{nameWithOwner}
        author{login}
        comments{totalCount}
        commits{totalCount}
        files(first:6){nodes{path}}
        lastCommit: commits(last:1){nodes{commit{statusCheckRollup{state}}}}
      }
    }
  }
}`;

const CI = { SUCCESS: 'pass', FAILURE: 'fail', ERROR: 'fail', PENDING: 'pending', EXPECTED: 'pending' };

function normalize(n) {
  const rollup = n.lastCommit?.nodes?.[0]?.commit?.statusCheckRollup;
  const domains = (n.files?.nodes || [])
    .map((f) => /^domains\/([^/]+)\.json$/.exec(f.path))
    .filter(Boolean)
    .map((m) => m[1]);
  return {
    number: n.number,
    title: n.title,
    url: n.url,
    author: n.author?.login || 'ghost',
    created: n.createdAt,
    updated: n.updatedAt,
    sha: n.headRefOid,
    draft: n.isDraft,
    conflict: n.mergeable === 'CONFLICTING',
    ci: rollup ? CI[rollup.state] || 'none' : 'none',
    add: n.additions,
    del: n.deletions,
    files: n.changedFiles,
    commits: n.commits.totalCount,
    comments: n.comments.totalCount,
    base: n.baseRefName,
    head: n.headRefName,
    fork: n.headRepository?.nameWithOwner || '(deleted fork)',
    domains
  };
}

function touch() { state.rev++; }

async function sync() {
  if (state.syncing) return;
  state.syncing = true;
  state.error = null;
  touch();
  try {
    if (MOCK) {
      state.prs = mock.prs();
      state.total = state.loaded = state.prs.length;
      state.syncedAt = Date.now();
      return;
    }
    const fresh = [];
    const firstRun = !state.syncedAt;
    let after = null;
    do {
      const args = ['api', 'graphql', '-f', `query=${QUERY}`, '-f', `owner=${OWNER}`, '-f', `name=${NAME}`];
      if (after) args.push('-f', `after=${after}`);
      const out = JSON.parse(await gh(args));
      if (out.errors?.length) throw new Error(out.errors.map((e) => e.message).join('; '));
      const page = out.data.repository.pullRequests;
      state.total = page.totalCount;
      for (const n of page.nodes) fresh.push(normalize(n));
      state.loaded = fresh.length;
      if (firstRun) { state.prs = fresh.slice(); touch(); } // show page 1 straight away
      after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (after);
    state.prs = fresh;
    state.syncedAt = Date.now();
  } catch (e) {
    state.error = e.message;
  } finally {
    state.syncing = false;
    touch();
  }
}

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  try {
    // Only answer requests addressed to localhost (blocks DNS-rebinding tricks).
    const host = String(req.headers.host || '').toLowerCase();
    if (host !== `localhost:${PORT}` && host !== `127.0.0.1:${PORT}`) return send(res, 403, { error: 'Bad host' });
    const url = new URL(req.url, `http://${host}`);
    const p = url.pathname;

    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(INDEX));
    }
    if (req.method === 'GET' && p === '/api/state') {
      const meta = { repo: REPO, mock: MOCK, rev: state.rev, syncing: state.syncing, loaded: state.loaded, total: state.total, syncedAt: state.syncedAt, error: state.error };
      if (Number(url.searchParams.get('rev')) === state.rev) return send(res, 200, { ...meta, unchanged: true });
      return send(res, 200, { ...meta, prs: state.prs, seen });
    }
    if (req.method === 'POST' && p === '/api/sync') {
      if (req.headers['x-review'] !== '1') return send(res, 403, { error: 'Missing header' });
      sync();
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && (p === '/api/seen' || p === '/api/unseen')) {
      if (req.headers['x-review'] !== '1') return send(res, 403, { error: 'Missing header' });
      const body = await readJson(req);
      if (p === '/api/seen') mergeMarks(body.marks);
      else if (/^\d{1,9}$/.test(String(body.number))) delete seen[String(body.number)];
      saveSeen();
      touch();
      return send(res, 200, { ok: true, seen });
    }
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    send(res, Number.isInteger(e.code) ? e.code : 500, { error: e.message || 'Server error' });
  }
});

async function start() {
  if (!MOCK) {
    try { await gh(['auth', 'status']); } catch (e) {
      console.error('\n  GitHub CLI is not ready:\n  ' + e.message + '\n\n  Run:  gh auth login\n');
      process.exit(1);
    }
  }
  server.listen(PORT, HOST, () => {
    const url = `http://localhost:${PORT}`;
    console.log(`\n  review -> ${url}   (${MOCK ? 'MOCK DATA' : REPO})\n`);
    if (process.argv.includes('--open')) execFile('xdg-open', [url], () => {});
  });
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is busy. Try PORT=${PORT + 1}.` : e.message);
    process.exit(1);
  });
  sync();
  setInterval(sync, SYNC_MS);
}

start();
