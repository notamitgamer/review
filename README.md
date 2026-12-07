# review

A tiny, fast PR **navigator** for [`is-a-dev/register`](https://github.com/is-a-dev/register).
It does one thing: list the open PRs, show the current one's details, and send you to GitHub with one key.
Reviewing, labelling and merging all happen on GitHub.

Uses the [`gh`](https://cli.github.com) CLI you are already logged in with. No dependencies.

## Run

```bash
gh auth login          # once
node server.js         # then open http://localhost:4173
# or:  node server.js --open
```

Environment variables: `REVIEW_REPO=owner/repo`, `PORT=4173`.
Try it without GitHub: `REVIEW_MOCK=1 node server.js`.

## How it works

- Left: the open PRs, oldest first (PR number, CI dot, author). Right: details of the selected PR (title, author, branch, CI, domain, size, ages, "up next").
- **`G` opens the selected PR on GitHub, marks it opened, and jumps to the next PR you have not opened.** Come back, press `G` again.
- Opened PRs are dimmed with a ✓ (and `✓2` if you opened it twice). If the author pushes new commits after you opened it, it shows **NEW** again, so you don't miss updates.
- The backend uses one small GraphQL query (no diffs, comments or labels) and re-syncs every 15 s, **and immediately when you return to this tab**. PRs that were closed or merged disappear, with a toast.
- "Opened" marks are saved by the server in `.cache/seen.json`, so they survive reloads, a cleared browser, another port or another browser. Marks of PRs that were merged or closed are **kept**, which is what makes the counters a running total. (Marks your browser already had are imported once.)
- Top bar counters: **today** = PRs you first opened today, **done** = PRs you have opened in total, **left** = open PRs you haven't opened yet (or that got new commits). While the first load is still fetching pages, `of N` and `left` use GitHub's total instead of the partial list. To reset the count, stop the server and delete `.cache/seen.json`.

## Keys

| Key | Action |
| --- | --- |
| `G` | Open on GitHub, then go to the next unopened PR |
| `Enter` / click the button | Same as `G` (every open moves on by itself) |
| `J` / `K`, `↓` / `↑` | Next / previous PR (`Home` / `End` for first / last) |
| `U` | Mark this PR as not opened |
| `S` | Sync now |
