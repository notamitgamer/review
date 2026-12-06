# review

A fast, keyboard-driven, **one-screen** PR review dashboard for [`is-a-dev/register`](https://github.com/is-a-dev/register).
Built for a 1366×768 screen: everything (description, comments, diff, CI, commits, labels) is visible without scrolling the page.

No dependencies. It uses the [`gh`](https://cli.github.com) CLI you are already logged in with.

## Run

```bash
gh auth login          # once
node server.js         # then open http://localhost:4173 in Firefox
# or:  node server.js --open
```

Options (environment variables): `REVIEW_REPO=owner/repo`, `PORT=4173`.
Try the UI without touching GitHub: `REVIEW_MOCK=1 node server.js`.

## How it works

- On start it loads every open PR in the background (oldest first, 25 per request) plus the repo's labels. The oldest PRs show up after the first request, the rest keep loading. It re-syncs every 2 minutes (`S` to sync now).
- Each PR shows CI state (Tests / Template checks), flags (incomplete template, invalid, NS record, conflict, draft), the description, **all** comments, the diff, the check runs and the latest commits.
- Review is two steps: first **"Continue reviewing?"** (Y / N), then the **labels** screen with label search and the **Merge** / **Reject** buttons.
- Labels are fetched once and cached in `.cache/labels.json`, so their order stays fixed while you review (most-used first, snapshot taken at page load). `⇧L` reloads them.
- **Merge** is a normal merge (`gh pr merge --merge`) and is refused when CI is failing or there is a merge conflict (`⇧M` forces it). Selected labels are added first.
- **Reject** adds the selected labels plus `status: denied`, posts the optional closing comment, and closes the PR.
- Only labels that exist in the repo can be applied.

## Keys

Everything is also clickable, and each button shows its key.

| Key | Action |
| --- | --- |
| `Y` / `Enter` | Yes, review (opens labels) |
| `N` | Skip to next PR |
| `J` / `K`, `↓` / `↑` | Next / previous PR |
| `P` | Open preview link in a new tab (press again for the next link) |
| `G` | Open the PR on GitHub |
| `D` / `U` | Scroll diff down / up |
| `]` / `[` | Scroll description + comments |
| `/` | Search labels |
| `1`–`9` | Toggle the numbered label |
| `←` `→` `↑` `↓`, `Space` | Move highlight, toggle label |
| `X` | Clear selected labels |
| `C` | Closing comment (used on reject) |
| `M` | Merge |
| `⇧M` | Force merge |
| `R` | Reject + close |
| `Esc` | Back / leave a text box |
| `S` / `⇧L` | Sync now / reload labels |
| `?` | Show all keys |

## Safety

- Listens on `127.0.0.1` only, rejects requests with another `Host`, and POST requests need a custom header (blocks DNS-rebinding / cross-site calls).
- All `gh` calls use argument arrays, never a shell.
