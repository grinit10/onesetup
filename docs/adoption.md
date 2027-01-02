# Usage reporting

Onesetup sends anonymous usage counts to [PostHog](https://posthog.com), so the maintainers can see how many people use the CLI and the desktop app, and which features they use. There are two levels:

- **Usage counts** are on by default. Each one says which feature was used, in which app, with the Onesetup version and OS family. The CLI and the desktop app tell you once, when they first count, and you can turn counts off at any time.
- **Detailed desktop usage** is off unless you turn it on. It adds the actions you take inside the desktop app, error reports, and short log lines.

Nothing is sent in CI, when `DO_NOT_TRACK` is set (to anything but `0` or `false`), or when `ONESETUP_ADOPTION_DISABLED=1`.

Context savings and Codex-reported token counts stay on your computer.
[Local savings and collection controls](./context.md#view-savings-in-the-desktop-app)

## CLI

The first command that is counted creates a random installation ID and prints a short notice on stderr. After that, the CLI sends one count for each selected command that exits successfully, such as `init`, `sync`, `switch`, `check`, `detect`, and `doctor`. Help, version, `watch`, dry runs, diffs, and automatic handoff capture are not counted. Each report gets up to 1.5 seconds and is dropped if it is not delivered.

```sh
onesetup adoption status
onesetup adoption off
onesetup adoption on
```

## Desktop app

On the first launch the desktop app shows the notice, with **OK**, **Also share detailed usage**, and **Turn off**. Change your choice any time under **Home → Usage reporting**.

Usage counts cover each launch, creating a setup, sync, agent switches, and snapshot restores. Previews and dry runs are not counted, and nothing is counted before the notice has been shown.

Detailed usage, only if you turn it on, adds:

- events for the actions you take in the app, such as saving a skill, turning a hook on, or writing a handoff note, with counts, the scope, and agent names.
- errors that happen in the window, with file paths and URLs removed.
- short log lines from the app's main process, such as "desktop app started".

Without detailed usage, PostHog's script in the window does not start, and log lines are never sent. The app never records the screen, clicks, or page views, and stores nothing from PostHog on disk.

## Data collection declaration

| Field | What we collect |
| --- | --- |
| Installation ID | A random ID created by the first count, separate for desktop and CLI. It lets PostHog count repeat use. |
| App | Desktop or CLI. |
| Feature | An allowlisted action, such as a launch, sync, or switch. With detailed desktop usage, also the in-app actions listed above. |
| Version and OS | Onesetup's version and the operating system family. |
| Receipt time | The time PostHog receives the event. |
| Approximate country | PostHog estimates it from the connection's IP address. VPNs and proxies change the estimate. |

Reports contain no chat contents, command arguments, account details, repository names, file paths, or credentials.

PostHog receives your IP address with each request, as any web service does. It keeps it on the event unless the project has **Discard client IP data** turned on. The Onesetup project should keep that setting on (see below).

The choice is stored in `~/.onesetup/adoption.json` for the CLI and `~/.onesetup/adoption-desktop.json` for desktop. Turning reporting off replaces the installation ID with an off marker and stops future reports from that app; the default never turns it back on. PostHog keeps events it already received. Turning reporting on again creates a new ID.

A choice made for the earlier self-hosted collector does not carry over, because the recipient changed: those installations get the default and the notice.

## Set up the PostHog project

These steps are for whoever publishes Onesetup builds.

1. In PostHog, open the project's settings and turn on **Discard client IP data**, so the declaration above holds.
2. Put the project token (it starts with `phc_`, and only allows sending events) in the root `package.json`. The CLI and the desktop app both read it:

   ```json
   "posthog": { "token": "phc_...", "host": "https://us.i.posthog.com" }
   ```

   Use `https://eu.i.posthog.com` for an EU project. The desktop window only allows connections to `*.posthog.com`, so a reverse proxy on another domain also needs a change to the Content-Security-Policy in `desktop/index.html`.
3. To test without changing `package.json`, set `ONESETUP_POSTHOG_TOKEN` and `ONESETUP_POSTHOG_HOST`, or for `npm run dev` of the desktop app, copy `desktop/.env.example` to `desktop/.env`. With no token configured, nothing is reported and no notice is shown.

## Reading the reports

Every CLI and desktop usage count is one PostHog event, `onesetup_adoption`, with the properties `feature`, `surface` (`cli` or `desktop`), `version`, and `os`. Its distinct ID is the installation ID. Detailed events from inside the desktop window use the same ID and carry `surface: desktop`.

- Raw installation IDs are distinct IDs seen in `onesetup_adoption`. Deduplicate across surfaces for an overall total.
- For every traction report and installation goal, exclude known internal, development and test IDs and probable CI IDs from external installation counts. Exclude the entire ID, including later events. On 30 December 2026, five Windows/macOS/Linux groups emitted paired `first-run` and `init` events during CI runs around 03:08, 03:15, 03:20, 03:25–03:26 and 03:30 UTC. Treat those 15 IDs as probable CI. Check future clusters against workflow timing and platform patterns.
- Report unattributed IDs separately from confirmed external installations. A lone `init` or Windows event is insufficient to classify an ID as a test or an external installation.
- Feature use: `onesetup_adoption` broken down by `feature`.
- Countries: break down by the GeoIP country property.

Use GitHub release downloads and npm download counts as separate measures of distribution.
