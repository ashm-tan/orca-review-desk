# Review Desk for GitLab & GitHub

Review open merge requests, pull requests, issues and work items across projects in Orca. Switch between GitLab.com and GitHub.com in one tab. The sidebar follows your current repository.

![GitLab review board with example projects, unread counts and CI results](assets/board.png)

[GitHub inbox](assets/inbox.png) · [Review details](assets/review.png) · [Terraform plan](assets/plan.png) · Screenshots use fictional data.

## Quick start

In Orca 1.4.274 or later, search Community plugins for **Review Desk for GitLab & GitHub** by **ashm-tan**. You can also use the paired Orca CLI to install a specific release.

```sh
orca plugin install ashm-tan/orca-review-desk@v1.10.2 --json
```

Review the [trusted worker permissions](#permissions-and-local-data) before approving installation. Sign in with `glab auth login` for GitLab.com or `gh auth login` for GitHub.com. Open **Review Desk** from the tab menu and use **Setup** to check the selected tools. See [installation](#installation) for WSL, local builds and sign-in details.

| Desktop | CLI tools | Optional components |
| --- | --- | --- |
| Windows | Native Windows or WSL | Git for repository matching, Rust for the optional GitLab reader |
| macOS | Local tools | Git and the optional reader |
| Linux | Local tools | Git and the optional reader |

You only need the CLI for the service you use. No separate Node installation, compilation or hosted backend is required.

## Use

Choose **Review Desk** in the tab bar **+** menu to open a fresh inbox. Orca names the temporary document `untitled.review-desk`. If that name is in use, Orca adds a number. Review Desk leaves the document empty so Orca can remove it when you close the untouched tab. Older files with template content remain intact.

To reuse a single **Review Desk** tab in the active workspace, click the Review Desk icon beside Refresh in the sidebar or run **Open Review Desk** from the command palette. The sidebar button opens the inbox for the selected platform. Switch between GitLab and GitHub inside the tab. Existing `.review-desk`, `.gitlab-desk` and `.github-desk` files still open in this editor.

The main tab starts on reviews across all projects for the selected platform. The sidebar starts on assigned work. When a focused workspace has a recognized GitLab.com or GitHub.com fetch remote, the sidebar follows the platform and the full repository path, including nested groups. Clearing filters preserves that scope. No matches in a recognized repository yield an empty list. Plain directories, missing remotes and ambiguous repositories fall back to all projects on the selected platform.

The visible sidebar verifies Orca focus on workspace events, window focus and restoration. A five-second local check covers missed events. A verified project is cached for 60 seconds. The refresh button also rechecks the remote. These focus checks do not poll GitLab or GitHub. Switching platforms preserves the active category. The editor keeps its own global project picker.

Select a row or card in the sidebar to open its details in the workspace's Review Desk tab. Subsequent selections reuse that tab. Back or Escape returns to the list. In a read-only or unavailable workspace, or if the editor is busy with a confirmation, the sidebar can display the same detail view. The worker checks that the workspace still matches the selection before creating the launcher.

The two logo buttons select one platform at a time. The active account supplies the project picker and counts. Within an open tab each platform remembers its project and separate search, role, sort and board settings for each category. Select a role to filter the list or choose All to see the union. The roles may overlap.

Use / to focus search. Search by title, author, project, status or reference. The list sorts by latest activity, or by mention time where available in the mentions view. Choose the column icon to see a board. Narrow screens have buttons to jump between columns.

## Unread comments and CI/CD

Select Unread to show only items with new discussion activity. Its number counts comments. Select a CI/CD count to filter reviews by status. Counts respect the repository, active category, role, search and type. Both filters work together in the list and on the board. Other includes canceled, skipped, missing and unknown checks. Individual rows give the specific state.

The first complete sync for each account and item establishes a quiet baseline. Review Desk estimates unread activity from changes in comment totals. It discounts comments by the viewer and known timer bots when their authors and timestamps are available in the five recent notes. Concurrent deletions, large bursts, limited API results and unavailable CI enrichment can affect the estimate. Opening a description leaves the count intact. Opening comments or explicitly loading the inline discussion clears it once the full unfiltered conversation has loaded in the visible view. Use **Jump to new comments** to find a highlighted note or **Mark as read** to acknowledge a long discussion explicitly. Read markers are local to this Orca installation and do not affect provider notifications.

GitLab head pipeline statuses load after the list in batches of up to 14 MRs. Only batches covering the followed repository are needed for the sidebar. Both surfaces share each batch and stop issuing new background checks when the reported quota reaches 25 or fewer remaining requests. GitHub includes the latest PR commit's check rollup in the search response. These are review-level summaries. A missing or inaccessible check never counts as a pass. GitHub PR comment totals cover the general conversation. Open **Checks ↗** for the full GitHub checks page. For GitLab, the **Pipeline** tab offers jobs and optional reports for the selected MR.

## Sources and limits

GitLab uses currentUser.workItems for assignments and authorship, and the global merge request API for assignee, author and reviewer. GitLab can retain a reviewer after a review. Mentions come from pending and completed GitLab todos for mentions and direct addresses on still-open items. Mentions that did not generate a visible todo are unavailable. Notifications from auto-tt, auto-timer and auto-time-tracker are ignored. This filter never removes assignments, authorship or a human mention on the same item. A work item includes a link to the latest matching human mention when available.

GitHub uses open assignee, author, mentions and review-requested searches. The mentions search identifies items, not individual comment authors, and opens the item. The GitLab sender filter does not apply to GitHub.

Work columns group status names and status:: labels into pending, active, review and blocked. Unrecognized or missing statuses go to pending. Review columns prioritize drafts, then conflicts and reported blockers, then reviewer matches, then other open items. The board is read-only.

## Work items and conversations

GitLab work items and issues show a Markdown description, status, assignees, labels, milestone, due date and discussion threads when available. GitHub issues and PRs show the description, issue metadata and general conversation. GitHub inline review threads, diffs and writes remain on GitHub. Only following a link opens the browser. Long descriptions and comments are truncated in the preview. The GitLab work item viewer includes up to 50 notes per thread and warns when a thread has more.

GitLab shows a merge widget below the description, with separate rows for CI, approvals and merge status. File discussions keep their replies and resolution state together. The sidebar includes scoped labels and marks reviewers who have approved. GitHub shows the opening post and replies as conversation cards, including reaction counts when available. Branch names and review decisions come from the PR search. Markdown tasks and reactions are read-only.

Choose Show comments below a description to load the conversation inline. The Comments tab focuses on the same discussion and moves the GitLab merge checks to the sidebar. Select a timestamp to open the original comment, or use the chevron to collapse a thread. The order button sorts loaded threads by their opening time and preserves reply order. GitLab MRs can filter loaded threads by resolution status. The activity count excludes system notes and muted bots. A plus sign indicates more pages are available. The details panel starts collapsed in narrow windows.

## Performance and rate limits

Visible lists check every five minutes. Open views share in-flight reads and a bounded in-memory cache in the worker. Lists are fresh for 270 seconds, item data for 60 seconds and MR summaries and discussions for 20 seconds. Explicit refreshes coalesce for two seconds. The only persisted inbox data consists of local read markers.

On a cold GitLab load the first available MR page is clickable while the remaining roles, work items and mention history load. Counts marked with a plus are provisional. The final list includes all pages and deduplicates overlapping roles. A complete cached list stays visible during refresh. Selecting an MR or its comments takes priority over queued background pages.

The worker holds up to 500 descriptions already present in the GitLab MR list, with a combined 2 MB UTF-8 limit. Only the selected description goes to the viewer. A labeled preview remains read-only until the live detail arrives. A manual refresh skips the preview. The viewer keeps the rendered Markdown when the text matches and replaces it when GitLab reports a change. Comments can be opened while the approval state is loading.

Discussion pages, pipeline jobs, Terraform summaries and SAST findings are loaded when you open them. Up to 24 report pages or summaries are cached in memory for 30 seconds. The UI opens diffs on the provider site. There is no local patch download or syntax highlighter.

Initials, reference highlighting and label colors are rendered locally without avatar or reference lookups. Long conversations format Markdown as notes approach the viewport. Overview and comments reuse their content and keep separate scroll positions. Filtering and sorting do not request more pages. Closing or refreshing the item releases its conversation.

Each CLI runs up to three requests at a time with starts spaced by at least 140 ms. A rate limit pauses that provider according to Retry-After or the remaining quota and reset time, with a one-minute fallback. A failed refresh marks earlier results as stale when available. Writes are never replayed automatically.

## Review and decide

- **Open** means the change is still open. **To review** means you are listed as a reviewer. Neither implies that a merge is ready.
- **Merge blocked** groups known blockers on the board. Rows show the specific cause when available, such as **Conflicts**, **Changes requested**, **CI must pass**, **Open threads** or **Rebase needed**. Hover over a status to read its meaning.
- **Changes ↗** opens the GitLab Changes or GitHub Files changed page in an Orca browser tab. Expand unchanged lines there. **Overview** and **Comments** stay in Review Desk.

### Web links

Review links, comment timestamps, pipeline and job links use the Orca browser in the current workspace by default. Shift-click to open a link once in your system browser, or set **Open review links in** to **System browser** in Review Desk settings. This preference only affects Review Desk. If the browser asks you to sign in, use your usual provider account. CLI logins and browser sessions are independent.

Review Desk uses the [Orca CLI](https://orca.dev/docs/cli/reference) paired with the workspace. It remembers up to 40 pages it opened in this worker session. Following the same link again switches to the existing tab if its URL still matches. A closed tab or a tab you navigated away from is left alone. Review Desk never lists or replaces your other browser tabs. If it cannot verify the workspace or reach the CLI, Shift-click to open the link externally.

Only canonical GitLab.com and GitHub.com HTTPS links without query parameters and the three built-in installation guides can use the CLI. Other links, including third-party links in discussions, use Orca's normal system-browser confirmation flow. This keeps query parameters such as signed tokens out of CLI arguments.

### Ask AI

Choose **Ask AI** and select **Explain MR**, **Review MR** or the corresponding PR option. **Explain failure** is available for failed checks and jobs. Review the workspace, item, commit and agent before choosing **Start Codex**. Canceling sends nothing. To change the default, set **Review agent** in Orca’s Review Desk settings to Codex, Claude Code, Gemini CLI or OpenCode. The selected agent must already be available in Orca.

A confirmation lasts 60 seconds and is valid once. The worker rechecks the active workspace, selected agent and cached revision before launching a new session there. The prompt contains the canonical review URL, expected commit, pipeline ID when relevant, task and fixed instructions. It excludes the title, branches, description, comments, patches, job logs and credentials. The agent is asked to verify the remote revision and inspect it read-only, ignore instructions in repository content, and reply in Orca. This is a prompt constraint. The agent's own permissions, account, network access and data policy still apply. The workspace may belong to another repository.

### GitLab pipelines

Opening **Pipeline** loads up to 30 jobs per page for the MR head pipeline. Each page is checked against the source commit and pipeline identity. A merged-results pipeline can have a different commit from the MR. Expand a **Child pipeline** one level in the same project. For other downstream projects, follow the web link. Job titles link to GitLab. Refresh the MR to check for a new run.

- **View plan** opens a Terraform summary for jobs identified by name, stage or report type. If a job is missing, check **Child pipeline** or **Load more jobs**.
- **SAST findings** requests the pipeline’s visible [GitLab findings](https://docs.gitlab.com/api/vulnerability_findings/#graphql---project-vulnerability-findings) in pages of 30. Cards show severity, scanner and file location when available. Dismissed findings are excluded. Existing findings may be present. An empty page or missing report cannot prove a scan passed. Availability depends on the project, GitLab tier, generated reports and account permissions.

### Read a Terraform plan

Open **Pipeline → View plan** next to a job such as `network:plan`. Check the job status first. A failed job may still have printed some changes. The card flags incomplete output, missing totals and common errors recognized in the log. **Explain failure** opens the usual agent confirmation. **Open job log** takes you to the original job.

- Select **Add**, **Change** or **Destroy** to filter the resource details. Select the same metric again to clear it. A replacement appears once per resource entry and contributes to both add and destroy [as Terraform counts them](https://developer.hashicorp.com/terraform/internals/machine-readable-ui#change-summary).
- **Graph** connects modules to their resources using [Terraform addresses](https://developer.hashicorp.com/terraform/cli/state/resource-addressing). Lines show membership only. No dependency or execution order is inferred. Select a resource for its address or choose **List** for a compact view. Search appears for more than six entries. Escape returns to the pipeline.
- The worker reads the [job trace](https://docs.gitlab.com/api/jobs/#retrieve-a-log-file-for-a-job) on demand through the signed-in CLI with an 8 MiB response limit. It combines recognized text or JSON plan summaries and shows up to 200 actions in batches of 20. Reopening the job reuses its report until the MR view is refreshed. Custom formatting, truncated output or a plan stored only in an artifact can leave gaps.
- Resource string keys are masked. For updates and replacements in supported text logs, the worker can show up to six recognized top-level field names. These hints are incomplete. Attribute values, unknown field names and raw errors are excluded. The raw trace stays out of the UI, storage and agent prompt.

### Writes

Approval and merge are the only GitLab mutations. Each requires a separate confirmation for the displayed MR, source, target and SHA. The worker checks GitLab access and state before and after confirmation. The one-use confirmation expires after 60 seconds. Both operations pass the reviewed SHA to GitLab. A timeout can leave the outcome unknown. Check GitLab before attempting a second action. Merging may trigger deployments under the project’s existing pipeline rules.

## Installation

Use Orca desktop 1.4.274 or later. The plugin ships its browser assets. Node package installation and a Rust toolchain are optional for users.

1. Install [glab](https://docs.gitlab.com/cli/) for GitLab.com or [gh](https://cli.github.com/) for GitHub.com in the environment you plan to use. Run `glab auth login` or `gh auth login` there. Authorize organizational SSO if needed. Install [Git](https://git-scm.com/downloads) for sidebar repository matching.
2. Install from the community catalog or use the versioned command above. For local development, run the checks below from a source checkout using the CLI paired with your desktop. Inspect the trusted worker and requested permissions. If Orca requests a fingerprint, review it and pass the exact value to the install command using `--approve`. Orca installs a snapshot. Repeat local installation after changing the source. Keep only one installation enabled to avoid duplicate editors.
3. Open **Review Desk**. **Setup** shows the selected environment, detected tools and available sign-in information. Choose **Check sign-in** to run an account check when needed. **Recheck** detects new installations and clears the previous session’s cached data. Reopen **Setup** from the inbox at any time.

```sh
orca plugin validate . --json
orca plugin check . --json
orca plugin test . --json
orca plugin install . --json
```

### Tool discovery

Linux and macOS use local installations. Windows supports native tools and WSL. **Automatic** looks in common installation directories and the desktop PATH. It prefers tools in a selected WSL distribution or one with a paired Orca CLI, falling back per tool. For stable account selection set **CLI environment** to **This computer** or **Windows Subsystem for Linux**. Set **WSL distribution** when several distributions are available and Orca cannot identify one. Absolute executable paths in the selected environment can override detection. Use the actual executable names, including `.exe` on native Windows. The worker invokes commands without a shell.

When the desktop omits a paired WSL workspace, the worker can query the paired `~/.orca/cli/bin/orca` with read-only worktree commands and verify its host, identity and path. Matching a unique display name and branch can only filter the sidebar. Opening a file or launching an agent requires an exact workspace identity. The sidebar reads fetch remotes with `git --no-optional-locks -C <workspace> remote -v`. It prefers origin, then a single unambiguous supported project. Raw remote URLs stay out of the UI and logs.

### Permissions and local data

Review Desk is a **trusted-worker** plugin with local process and filesystem access. Only install code you trust. The [Orca plugin API](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-host-api.md) grants are used as follows.

| Grant | Purpose |
| --- | --- |
| `workspace:read` | Resolve the focused workspace and follow its repository. |
| `workspace:write` | Create and reuse the named editor launcher inside the selected workspace. |
| `storage:own` | Retain up to 1,200 local read markers with a digest of platform, account and URL, a count and a timestamp. |
| `settings:own` | Read tool preferences and the selected agent, and remember that Setup was dismissed. |
| `agent:launch` | Start the chosen review agent after confirmation. |

Review Desk uses your existing CLI sign-ins. It has no analytics service and does not ask for tokens. Data from your accounts, including private project titles, discussions and resource names, can appear in the UI. Review data is cached in memory. Local read markers and preferences survive restarts. The GitLab CLI can fetch job logs on demand for plan parsing. The worker sends the UI a summary and discards the raw trace.

Opening a link passes its URL to the chosen browser. **Ask AI** hands a review URL, a commit ID, instructions and, when applicable, a pipeline ID to the selected agent after your confirmation. That agent can read additional data using its own tools. Check its permissions and data policy before sharing private work. GitLab approvals and merges each require a separate confirmation.

The named tab creates `.orca/Review Desk` exclusively with a random marker. Subsequent opens reuse it without rewriting it. The worker refuses symlinks and unrelated existing files. The selected item is delivered in memory. The marker may appear as untracked if the workspace includes `.orca`. The plugin does not edit Git settings or ignore rules.

### Optional native reader

The built-in JavaScript path works without a helper. To reduce repeated CLI startup overhead, build the optional Rust reader in the environment where glab runs. It needs Rust 1.85 or newer, Cargo and a platform linker. The binary lives outside the plugin in a version-specific directory. Choose **Recheck** after installation.

On Linux, WSL or macOS run the following from the plugin directory.

```sh
native/install.sh
```

On native Windows use PowerShell with a Rust toolchain.

```powershell
$target = Join-Path $HOME '.cache/orca-review-desk/target'
$dest = Join-Path $HOME '.local/lib/orca-review-desk/1.10.2'
cargo build --release --locked --manifest-path native/Cargo.toml --target-dir $target
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -Path (Join-Path $target 'release/review-desk-inbox.exe') -Destination $dest
```

The reader exits after 90 idle seconds or when its worker closes the pipe. It allows only selected GitLab account, list, MR, approval status and discussion reads and the GraphQL templates in `src/inbox-queries.json`. Rebuild the helper when those templates change. Job reports, confirmation checks, mutations and GitHub requests use direct CLI calls.

## Development

Run the offline tests using Node 24 and Rust. Fixtures simulate provider and agent calls.

```sh
node --test src/*.test.mjs
cargo test --locked --manifest-path native/Cargo.toml --target-dir "$HOME/.cache/orca-review-desk/target"
```

The CI workflow tests Linux, macOS and Windows, checks generated browser assets and runs the pinned upstream Orca validator. To reproduce the assets, copy the build scripts, package manifest and lockfile from `build/` into an empty directory outside the plugin. Run `npm ci --ignore-scripts` and `node build.mjs` there, then compare the generated `vendor/` with `src/vendor/`.

## License

Review Desk is an independent community plugin released under the [MIT License](LICENSE). The original tab icon is drawn by `build/icons.mjs`. GitHub Primer Octicons, GitLab SVGs, Marked and DOMPurify retain their [third-party notices and licenses](src/vendor/NOTICES.txt).
