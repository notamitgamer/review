'use strict';

// Fake data so the UI can be tried without touching GitHub:  REVIEW_MOCK=1 node server.js

const NAMES = [
  'kernelforge', 'emmanuel-sagarino', 'dheena', 'shivamtiwary', 'hayderghribi', 'pixelnest',
  'cobaltdev', 'mira-codes', 'stackhaven', 'nova-labs', 'tinyfox', 'quartz-notes', 'arjun-dev', 'blueprint'
];

const LABELS = [
  'domain', 'ci', 'documentation', 'maintainer', 'r: william', 'status: invalid', 'status: denied',
  'status: accepted', 'status: needs preview', 'status: on hold', 'status: stale', 'reason: incomplete pr',
  'reason: invalid records', 'reason: invalid file', 'reason: invalid domain', 'reason: no preview',
  'reason: low quality', 'reason: reserved', 'reason: ns records', 'reason: duplicate', 'reason: spam',
  'reason: offensive content', 'reason: no content', 'reason: placeholder page', 'reason: parked domain',
  'reason: unsafe', 'reason: not a website', 'reason: external service', 'reason: email only',
  'reason: needs owner', 'reason: wrong file location', 'reason: formatting', 'reason: existing domain',
  'low priority', 'high priority', 'good first pr', 'help wanted', 'question', 'wontfix', 'bug',
  'enhancement', 'dependencies', 'security', 'discord', 'bot', 'has conflicts', 'waiting for author'
].map((name, i) => ({
  name,
  color: ['7aa2ff', 'b794f6', '46d39a', 'f5c257', 'ff6b7a', '5ad1e6', 'ff9f5a', 'a3be8c'][i % 8],
  description: ''
}));

const HOUR = 3600 * 1000;

function mk(i) {
  const name = NAMES[i % NAMES.length] + (i >= NAMES.length ? '-' + i : '');
  const number = 64044 + i;
  const ci = ['pass', 'fail', 'pass', 'pending', 'pass', 'fail'][i % 6];
  const incomplete = i % 5 === 1;
  const invalid = ci === 'fail' && i % 3 === 0;
  const ns = i % 7 === 4;
  const conflict = i % 9 === 8;
  const labels = ['domain'];
  if (incomplete) labels.push('reason: incomplete pr');
  if (invalid) labels.push('status: invalid', 'reason: invalid records');
  if (ns) labels.push('r: william');
  const created = new Date(Date.now() - (14 * 24 - i * 7) * HOUR).toISOString();
  const link = `https://${name}-preview.vercel.app`;
  const body = [
    '<!-- Do not modify this template -->',
    '## Requirements',
    '- [x] I have read the documentation',
    '- [x] My file is in the `domains` directory',
    incomplete ? '- [ ] My website is accessible and has content' : '- [x] My website is accessible and has content',
    '',
    '## Website Preview',
    '<!-- start preview -->',
    incomplete ? '' : link,
    '<!-- end preview -->',
    '',
    '## Website Purpose',
    '<!-- start purpose -->',
    incomplete ? '' : `Personal portfolio for ${name} showing projects, a blog and contact details.`,
    '<!-- end purpose -->'
  ].join('\n');
  return {
    number,
    title: i % 4 === 0 ? `Register ${name}.is-a.dev` : i % 4 === 1 ? `Update ${name}.is-a.dev` : `${name}.is-a.dev`,
    body,
    url: `https://github.com/is-a-dev/register/pull/${number}`,
    created,
    draft: i === 11,
    mergeable: conflict ? 'CONFLICTING' : 'MERGEABLE',
    add: 9 + (i % 5) * 3,
    del: i % 4 === 1 ? 4 : 0,
    filesChanged: 1,
    base: 'main',
    head: i % 2 ? 'main' : `add-${name}`,
    fork: `${name.split('-')[0]}/register`,
    author: name.split('-')[0],
    labels,
    files: [{ path: `domains/${name}.json`, type: i % 4 === 1 ? 'MODIFIED' : 'ADDED' }],
    domains: [name],
    preview: incomplete ? [`https://${name}.is-a.dev`] : [link, `https://${name}.is-a.dev`],
    comments: {
      total: 2,
      items: [
        { author: 'is-a-dev-reviewbot[bot]', at: created, body: "# Hi there! 👋\n\nYou've successfully made a pull request! Here are some steps to do while waiting for a maintainer to review the pull request:\n\n1. Check if the checks have failed or passed.\n2. Check if the filename, file format, and records are valid.\n3. Please wait patiently." },
        ...(invalid ? [{ author: 'is-a-dev-reviewbot[bot]', at: created, body: '# Invalid Pull Request\n\nThis pull request is invalid due to the following reason(s):\n\n### Invalid Records\nOne or more of your records are invalid.' }] : [{ author: name.split('-')[0], at: created, body: 'Thanks! Let me know if anything else is needed.' }])
      ]
    },
    commits: {
      total: 2,
      items: [
        { oid: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', msg: `Create ${name}.json`, author: name.split('-')[0], at: created },
        { oid: 'f9e8d7c6b5a4938271605f4e3d2c1b0a99887766', msg: 'Fix records', author: name.split('-')[0], at: created }
      ]
    },
    ci,
    checks: [
      { name: 'Tests', state: ci === 'pass' ? 'SUCCESS' : ci === 'fail' ? 'FAILURE' : 'PENDING', url: null },
      { name: 'Template', state: incomplete ? 'FAILURE' : 'SUCCESS', url: null },
      { name: 'Label', state: 'SUCCESS', url: null }
    ],
    flags: {
      incomplete, invalid, ns, conflict, draft: i === 11, denied: false, maintainer: false
    }
  };
}

exports.prs = () => Array.from({ length: 40 }, (_, i) => mk(i));
exports.labels = () => LABELS;
exports.comments = (n) => mk(n - 64044).comments.items;
exports.diff = (n) => {
  const i = n - 64044;
  const name = NAMES[i % NAMES.length] + (i >= NAMES.length ? '-' + i : '');
  const modify = i % 4 === 1;
  return modify
    ? `diff --git a/domains/${name}.json b/domains/${name}.json
index 3f2a1b0..9c8d7e6 100644
--- a/domains/${name}.json
+++ b/domains/${name}.json
@@ -1,9 +1,13 @@
 {
   "owner": {
     "username": "${name.split('-')[0]}"
   },
   "records": {
-    "CNAME": "old-host.github.io"
+    "CNAME": "${name}.vercel.app",
+    "TXT": "vc-domain-verify=${name}.is-a.dev,abc123"
   }
 }
`
    : `diff --git a/domains/${name}.json b/domains/${name}.json
new file mode 100644
index 0000000..9c8d7e6
--- /dev/null
+++ b/domains/${name}.json
@@ -0,0 +1,9 @@
+{
+  "owner": {
+    "username": "${name.split('-')[0]}",
+    "email": "${name.split('-')[0]}@example.com"
+  },
+  "records": {
+    "CNAME": "${name.split('-')[0]}.github.io"
+  }
+}
`;
};
