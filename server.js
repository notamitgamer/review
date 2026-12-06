#!/usr/bin/env node
'use strict';

/*
 * review — one-screen, keyboard-driven PR review dashboard.
 * Zero dependencies. Talks to GitHub through the `gh` CLI you are already logged in with.
 *
 *   node server.js            # http://localhost:4173
 *   node server.js --open     # also opens it in your default browser
 *   REVIEW_REPO=owner/repo PORT=5000 node server.js
 *   REVIEW_MOCK=1 node server.js   # fake data, no GitHub calls (for trying the UI)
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
const SYNC_MS = 120 * 1000;
const DENIED_LABEL = 'status: denied';
const CACHE_DIR = path.join(__dirname, '.cache');
const INDEX = path.join(__dirname, 'public', 'index.html');
const mock = MOCK ? require('./mock') : null;

// ───────────────────────── gh helpers ─────────────────────────

function gh(args, { maxBuffer = 64 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    execFile('gh', args, { maxBuffer }, (err, stdout, stderr) => {
      if (err) {
        if (err.code === 'ENOENT') return reject(new Error('`gh` CLI not found. Install it and run `gh auth login`.'));
        return reject(new Error((stderr || err.message || 'gh failed').trim()));
      }
      resolve(stdout);
    });
  });
}

async function ghPaged(endpoint) {
  let out;
  try {
    out = await gh(['api', endpoint, '--paginate', '--slurp']);
  } catch {
    out = await gh(['api', endpoint, '--paginate']);
  }
  let data;
  try {
    data = JSON.parse(out);
  } catch {
    data = JSON.parse(out.replace(/\]\s*\[/g, ','));
  }
  return Array.isArray(data) ? data.flat(Infinity) : [data];
}

// ───────────────────────── state ─────────────────────────

const state = {
  rev: 0,
  prs: [],
  total: 0,
  loaded: 0,
  syncing: false,
  syncedAt: null,
  error: null,
  labels: [],
  labelsAt: null,
  me: null
};
const diffCache = new Map(); // number -> { text, truncated, at }
const commentCache = new Map(); // number -> { items, at }

const QUERY = `
query($owner:String!,$name:String!,$after:String){
  repository(owner:$owner,name:$name){
    pullRequests(states:OPEN,first:25,after:$after,orderBy:{field:CREATED_AT,direction:ASC}){
      totalCount
      pageInfo{hasNextPage endCursor}
      nodes{
        number title body url createdAt isDraft mergeable additions deletions changedFiles
        baseRefName headRefName
        headRepository{nameWithOwner}
        author{login}
        labels(first:30){nodes{name}}
        files(first:15){nodes{path changeType}}
        comments(first:3){totalCount nodes{author{login} body createdAt}}
        commits(last:8){totalCount nodes{commit{oid messageHeadline committedDate author{name}}}}
        lastCommit: commits(last:1){nodes{commit{statusCheckRollup{state contexts(first:20){nodes{
          __typename
          ... on CheckRun{name conclusion status detailsUrl}
          ... on StatusContext{context state targetUrl}
        }}}}}}
      }
    }
  }
}`;

const SKIP_HOSTS = new Set([
  'is-a.dev', 'www.is-a.dev', 'docs.is-a.dev', 'discord.gg', 'discord.com',
  'jsonlint.com', 'img.shields.io', 'shields.io'
]);

function stripComments(s) {
  return String(s || '').replace(/<!--[\s\S]*?-->/g, ' ');
}

function previewLinks(body, files) {
  const out = [];
  for (const m of stripComments(body).matchAll(/https?:\/\/[^\s)<>"'\]]+/g)) {
    const u = m[0].replace(/[.,;:!?]+$/, '');
    try {
      const url = new URL(u);
      const h = url.hostname.toLowerCase();
      if (SKIP_HOSTS.has(h)) continue;
      if (h === 'github.com' && /^\/is-a-dev\//i.test(url.pathname)) continue;
      if (!out.includes(u)) out.push(u);
    } catch { /* ignore bad url */ }
  }
  for (const f of files) {
    const m = /^domains\/([^/]+)\.json$/.exec(f.path);
    if (m && !m[1].startsWith('_') && f.type !== 'DELETED') {
      const u = `https://${m[1]}.is-a.dev`;
      if (!out.includes(u)) out.push(u);
    }
  }
  return out.slice(0, 5);
}

function checkState(c) {
  if (c.__typename === 'CheckRun') {
    if (c.status !== 'COMPLETED') return 'PENDING';
    return String(c.conclusion || 'NEUTRAL').toUpperCase();
  }
  return String(c.state || 'PENDING').toUpperCase();
}

function normalize(n) {
  const labels = n.labels.nodes.map((l) => l.name);
  const rollup = n.lastCommit?.nodes?.[0]?.commit?.statusCheckRollup || null;
  const checks = (rollup?.contexts?.nodes || []).map((c) => ({
    name: c.__typename === 'CheckRun' ? c.name : c.context,
    state: checkState(c),
    url: c.detailsUrl || c.targetUrl || null
  }));
  const ciMap = { SUCCESS: 'pass', FAILURE: 'fail', ERROR: 'fail', PENDING: 'pending', EXPECTED: 'pending' };
  const ci = rollup ? ciMap[rollup.state] || 'none' : 'none';
  const files = (n.files?.nodes || []).map((f) => ({ path: f.path, type: f.changeType }));
  const domains = files
    .map((f) => /^domains\/([^/]+)\.json$/.exec(f.path))
    .filter(Boolean)
    .map((m) => m[1]);
  const lower = labels.map((l) => l.toLowerCase());
  return {
    number: n.number,
    title: n.title,
    body: String(n.body || '').slice(0, 8000),
    url: n.url,
    created: n.createdAt,
    draft: n.isDraft,
    mergeable: n.mergeable,
    add: n.additions,
    del: n.deletions,
    filesChanged: n.changedFiles,
    base: n.baseRefName,
    head: n.headRefName,
    fork: n.headRepository?.nameWithOwner || '(deleted fork)',
    author: n.author?.login || 'ghost',
    labels,
    files,
    domains,
    preview: previewLinks(n.body, files),
    comments: {
      total: n.comments.totalCount,
      items: n.comments.nodes.map((c) => ({ author: c.author?.login || 'ghost', body: String(c.body || '').slice(0, 1500), at: c.createdAt }))
    },
    commits: {
      total: n.commits.totalCount,
      items: n.commits.nodes.map((c) => ({
        oid: c.commit.oid,
        msg: c.commit.messageHeadline,
        author: c.commit.author?.name || '',
        at: c.commit.committedDate
      }))
    },
    ci,
    checks,
    flags: {
      incomplete: lower.includes('reason: incomplete pr'),
      invalid: lower.some((l) => l === 'status: invalid' || l.startsWith('reason: invalid')),
      ns: lower.includes('r: william'),
      conflict: n.mergeable === 'CONFLICTING',
      draft: !!n.isDraft,
      denied: lower.includes(DENIED_LABEL),
      maintainer: lower.includes('maintainer')
    }
  };
}

// ───────────────────────── sync ─────────────────────────

function touch() {
  state.rev++;
}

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
    let after = null;
    const firstRun = !state.syncedAt;
    do {
      const args = ['api', 'graphql', '-f', `query=${QUERY}`, '-f', `owner=${OWNER}`, '-f', `name=${NAME}`];
      if (after) args.push('-f', `after=${after}`);
      const out = JSON.parse(await gh(args));
      if (out.errors?.length) throw new Error(out.errors.map((e) => e.message).join('; '));
      const page = out.data.repository.pullRequests;
      state.total = page.totalCount;
      for (const n of page.nodes) fresh.push(normalize(n));
      state.loaded = fresh.length;
      // First sync: show the oldest PRs as soon as page 1 lands.
      if (firstRun) {
        state.prs = fresh.slice();
        touch();
        if (fresh.length <= 25) prefetchDiffs();
      }
      after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (after);
    state.prs = fresh;
    state.syncedAt = Date.now();
    prefetchDiffs();
  } catch (e) {
    state.error = e.message;
  } finally {
    state.syncing = false;
    touch();
  }
}

async function loadLabels(force) {
  const file = path.join(CACHE_DIR, 'labels.json');
  if (MOCK) {
    state.labels = mock.labels();
    state.labelsAt = Date.now();
    touch();
    return;
  }
  if (!force) {
    try {
      const c = JSON.parse(fs.readFileSync(file, 'utf8'));
      state.labels = c.labels;
      state.labelsAt = c.at;
      touch();
      return;
    } catch { /* no cache yet */ }
  }
  const raw = await ghPaged(`repos/${REPO}/labels?per_page=100`);
  state.labels = raw
    .map((l) => ({ name: l.name, color: l.color, description: l.description || '' }))
    .sort((a, b) => a.name.localeCompare(b.name));
  state.labelsAt = Date.now();
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ at: state.labelsAt, labels: state.labels }));
  } catch { /* cache is best-effort */ }
  touch();
}

// ───────────────────────── diff / comments ─────────────────────────

const MAX_DIFF = 700 * 1024;

async function getDiff(n) {
  const hit = diffCache.get(n);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit;
  let text;
  if (MOCK) {
    text = mock.diff(n);
  } else {
    text = await gh(['api', `repos/${REPO}/pulls/${n}`, '-H', 'Accept: application/vnd.github.diff']);
  }
  const truncated = text.length > MAX_DIFF;
  const entry = { text: truncated ? text.slice(0, MAX_DIFF) : text, truncated, at: Date.now() };
  diffCache.set(n, entry);
  if (diffCache.size > 60) diffCache.delete(diffCache.keys().next().value);
  return entry;
}

let prefetching = false;
async function prefetchDiffs() {
  if (prefetching || MOCK) return;
  prefetching = true;
  try {
    for (const p of state.prs.slice(0, 6)) {
      if (!diffCache.has(p.number)) await getDiff(p.number).catch(() => {});
    }
  } finally {
    prefetching = false;
  }
}

async function getComments(n) {
  const hit = commentCache.get(n);
  if (hit && Date.now() - hit.at < 60 * 1000) return hit.items;
  let items;
  if (MOCK) {
    items = mock.comments(n);
  } else {
    const raw = await ghPaged(`repos/${REPO}/issues/${n}/comments?per_page=100`);
    items = raw.slice(0, 60).map((c) => ({
      author: c.user?.login || 'ghost',
      body: String(c.body || '').slice(0, 1500),
      at: c.created_at
    }));
  }
  commentCache.set(n, { items, at: Date.now() });
  return items;
}

// ───────────────────────── actions ─────────────────────────

class HttpError extends Error {
  constructor(code, msg) {
    super(msg);
    this.code = code;
  }
}

function findPr(n) {
  return state.prs.find((p) => p.number === n) || null;
}

function removePr(n) {
  state.prs = state.prs.filter((p) => p.number !== n);
  diffCache.delete(n);
  commentCache.delete(n);
  touch();
}

function cleanLabels(list) {
  if (!Array.isArray(list)) return [];
  const known = new Set(state.labels.map((l) => l.name));
  const out = [];
  for (const l of list) {
    if (typeof l !== 'string') continue;
    if (!known.has(l)) throw new HttpError(400, `Unknown label: ${l}`);
    if (!out.includes(l)) out.push(l);
  }
  return out;
}

async function addLabels(n, labels) {
  if (!labels.length) return;
  if (MOCK) return;
  const args = ['api', '-X', 'POST', `repos/${REPO}/issues/${n}/labels`];
  for (const l of labels) args.push('-f', `labels[]=${l}`);
  await gh(args);
}

function intNumber(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Bad PR number');
  return n;
}

async function doMerge(body) {
  const n = intNumber(body.number);
  const labels = cleanLabels(body.labels);
  const pr = findPr(n);
  if (!body.force && pr) {
    if (pr.ci === 'fail') throw new HttpError(409, 'CI is failing — use Shift+M to force');
    if (pr.flags.conflict) throw new HttpError(409, 'Merge conflict — use Shift+M to force');
  }
  await addLabels(n, labels);
  if (!MOCK) await gh(['pr', 'merge', String(n), '--repo', REPO, '--merge']);
  removePr(n);
}

async function doReject(body) {
  const n = intNumber(body.number);
  const labels = cleanLabels(body.labels);
  if (state.labels.some((l) => l.name === DENIED_LABEL) && !labels.includes(DENIED_LABEL)) labels.push(DENIED_LABEL);
  const comment = typeof body.comment === 'string' ? body.comment.trim().slice(0, 4000) : '';
  await addLabels(n, labels);
  if (!MOCK) {
    if (comment) await gh(['pr', 'comment', String(n), '--repo', REPO, '--body', comment]);
    await gh(['pr', 'close', String(n), '--repo', REPO]);
  }
  removePr(n);
}

// ───────────────────────── http ─────────────────────────

function send(res, code, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(b);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 100 * 1024) {
        reject(new HttpError(413, 'Body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(new HttpError(400, 'Bad JSON'));
      }
    });
    req.on('error', reject);
  });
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
      const rev = Number(url.searchParams.get('rev'));
      const meta = {
        repo: REPO, mock: MOCK, me: state.me, rev: state.rev, syncing: state.syncing,
        loaded: state.loaded, total: state.total, syncedAt: state.syncedAt, error: state.error, labelsAt: state.labelsAt
      };
      if (rev === state.rev) return send(res, 200, { ...meta, unchanged: true });
      return send(res, 200, { ...meta, prs: state.prs, labels: state.labels });
    }

    let m;
    if (req.method === 'GET' && (m = /^\/api\/diff\/(\d+)$/.exec(p))) {
      const d = await getDiff(Number(m[1]));
      return send(res, 200, { text: d.text, truncated: d.truncated });
    }
    if (req.method === 'GET' && (m = /^\/api\/comments\/(\d+)$/.exec(p))) {
      return send(res, 200, { items: await getComments(Number(m[1])) });
    }

    if (req.method === 'POST') {
      if (req.headers['x-review'] !== '1') return send(res, 403, { error: 'Missing header' });
      const origin = req.headers.origin;
      if (origin && origin !== `http://${host}`) return send(res, 403, { error: 'Bad origin' });
      const body = await readJson(req);

      if (p === '/api/sync') {
        sync();
        return send(res, 200, { ok: true });
      }
      if (p === '/api/labels/refresh') {
        await loadLabels(true);
        return send(res, 200, { ok: true, count: state.labels.length });
      }
      if (p === '/api/merge') {
        await doMerge(body);
        return send(res, 200, { ok: true });
      }
      if (p === '/api/reject') {
        await doReject(body);
        return send(res, 200, { ok: true });
      }
    }

    send(res, 404, { error: 'Not found' });
  } catch (e) {
    send(res, e.code && Number.isInteger(e.code) ? e.code : 500, { error: e.message || 'Server error' });
  }
});

// ───────────────────────── start ─────────────────────────

async function start() {
  if (!MOCK) {
    try {
      await gh(['auth', 'status']);
    } catch (e) {
      console.error('\n  GitHub CLI is not ready:\n  ' + e.message + '\n\n  Run:  gh auth login\n');
      process.exit(1);
    }
    try {
      state.me = (await gh(['api', 'user', '--jq', '.login'])).trim();
    } catch { /* optional */ }
  }
  await loadLabels(false).catch((e) => {
    state.error = 'Labels: ' + e.message;
  });

  server.listen(PORT, HOST, () => {
    const url = `http://localhost:${PORT}`;
    console.log(`\n  review → ${url}   (${MOCK ? 'MOCK DATA' : REPO})\n`);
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
