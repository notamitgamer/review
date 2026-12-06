'use strict';

// Fake data so the UI can be tried without touching GitHub:  REVIEW_MOCK=1 node server.js
// Every sync, the oldest PR "disappears" after the 3rd sync and one PR gets a new commit,
// so you can see closed/updated handling.

const NAMES = [
  'kernelforge', 'emmanuel-sagarino', 'dheena', 'shivamtiwary', 'hayderghribi', 'pixelnest',
  'cobaltdev', 'mira-codes', 'stackhaven', 'nova-labs', 'tinyfox', 'quartz-notes', 'arjun-dev', 'blueprint'
];
const HOUR = 3600 * 1000;
let calls = 0;

function mk(i) {
  const name = NAMES[i % NAMES.length] + (i >= NAMES.length ? '-' + i : '');
  const domain = name.replace(/[^a-z0-9-]/g, '').slice(0, 24);
  return {
    number: 64044 + i,
    title: `Register ${domain}.is-a.dev`,
    url: `https://github.com/is-a-dev/register/pull/${64044 + i}`,
    author: name,
    created: new Date(Date.now() - (14 * 24 - i * 7) * HOUR).toISOString(),
    updated: new Date(Date.now() - (i % 5) * HOUR).toISOString(),
    sha: 'a1b2c3d' + String(i).padStart(3, '0'),
    draft: i % 11 === 10,
    conflict: i % 8 === 7,
    ci: ['pass', 'pass', 'fail', 'pending', 'pass', 'none'][i % 6],
    add: 9 + (i % 4) * 3, del: i % 3, files: 1 + (i % 3), commits: 1 + (i % 4), comments: 1 + (i % 5),
    base: 'main', head: 'add-' + domain, fork: `${name}/register`,
    domains: [domain]
  };
}

function prs() {
  calls++;
  let list = Array.from({ length: 40 }, (_, i) => mk(i));
  if (calls > 3) list = list.slice(1);                       // oldest got merged
  if (calls > 3) list[2] = { ...list[2], sha: 'ffff000', commits: list[2].commits + 1 }; // new commit
  return list;
}

module.exports = { prs };
