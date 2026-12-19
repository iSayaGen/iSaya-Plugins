<h1 align="center">
  <img src="docs/header.png" width="440" alt="iSaya Progress">
</h1>

<p align="center">Watch a multi-agent build in Claude Code: one progress bar and a panel of every helper.</p>

<p align="center">
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4" alt="Windows 10 | 11">
  <img src="https://img.shields.io/badge/Claude%20Code-mod-d97757" alt="Claude Code mod">
  <img src="https://img.shields.io/badge/open%20source-MIT-2ea44f" alt="Open source: MIT">
</p>

When one session hands tasks to helper agents, iSaya Progress shows how far the build is and what each helper is doing.
It only shows: it never starts agents or changes your files. It works best with
[iSaya Appbuilder](../isaya-appbuilder/README.md).

<img src="docs/panel.png" width="320" align="right" alt="The Agents panel during a demo build">

## Features

- **Bar above the prompt:** the build's title, percent done and running helpers. Click the percent to switch its colour.
- **Agents panel:** a card per helper (running first), the finished ones and the planned tasks. It opens once per build and never takes focus.
- **Live steps:** iSaya Appbuilder's helpers are told to report their steps, and reminded if they forget.
- **Cost estimates:** always marked "est.", from a dated price table.

## Tech stack

- A Claude Code mod (plugin), written in TypeScript.
- No dependencies, no server, nothing to build.

<br clear="right">

![The progress bar above the prompt](docs/bar.png)

## Install

You need an up-to-date Claude Code with mod support and Git. Tested on Windows.

**All of iSaya at once:** see the [install guide](https://github.com/iSayaGen/iSaya-Suite/blob/main/INSTALL.md).

**Only iSaya Progress**, from the [isaya-plugins](../../README.md) marketplace:

```powershell
claude plugin marketplace add iSayaGen/iSaya-Plugins
```

```powershell
claude plugin install isaya-progress@isaya-plugins --scope user
```

Then start a new Claude Code session, or run `/reload-plugins` in an open one.

## Use

Run a build: the bar appears when the plan is reported, and a finished build stays for 15 minutes.

## Commands and settings

The commands on one small page: [CHEATSHEET.md](CHEATSHEET.md).

| Command | What it does |
|---|---|
| `/isaya-progress` | shows or hides the Agents panel |
| `/isaya-progress open` | shows the Agents panel |
| `/isaya-progress close` | hides the Agents panel |
| `/isaya-progress clear` | removes a finished build (a running one stays) |

| Setting | At first | Change it with | Applies to |
|---|---|---|---|
| Bar colour | lavender | `/isaya-progress colour` switches it; `colour lavender` or `colour heat` sets it | all sessions |

| Button (desktop app) | What it does |
|---|---|
| the percent on the bar | switches the bar colour |
| **Panel** | shows or hides the Agents panel |
| **✕** | hides the bar and the panel; removes a finished build |
| **▾ Finished**, **▾ Planned** | fold or unfold that part of the panel |
| **Clear** | removes a finished build |

## For your own orchestrator

Agents report through two tools:

| Tool | Who calls it | Fields |
|---|---|---|
| `mcp__isaya-progress__progress` | the main session | `title`, `total`, `tasks` (each: `title`, `tier`, `waitsFor`), `phase` (`plan`, `design`, `delegate`, `review`, `close`), `done`, `finished` |
| `mcp__isaya-progress__step` | a helper | `done`, `total`, `note` |

A task's `title` must equal the description its helper was started with. `tier` is `light`, `medium`, `careful`,
`heavy` or `fable`.

## Folders it creates, and how to remove them

Progress makes no folders of its own. Claude Code creates these for it:

| Where, in `%USERPROFILE%\.claude\plugins` | What is in it |
|---|---|
| `store\isaya-progress_isaya-plugins-….json` | the bar's colour |
| `cache\isaya-plugins\isaya-progress` | Claude Code's copy of the plugin |

**To remove it:**

```powershell
claude plugin uninstall isaya-progress@isaya-plugins --scope user
```

Remove the marketplace too only if you use no other iSaya plugin: `claude plugin marketplace remove isaya-plugins`.
Then delete the two entries above if they are still there.

## Under the hood

More: [ARCHITECTURE.md](ARCHITECTURE.md) · [decision records](docs/decisions/)

Run the tests, and check the plugin:

```powershell
node --test tests
```

```powershell
claude plugin validate .
```

## License

Open source under the [MIT license](LICENSE.md). Copyright (c) 2026 iSayaGen.
