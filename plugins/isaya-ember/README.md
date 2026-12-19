<h1 align="center">
  <img src="docs/header.png" width="440" alt="iSaya Ember">
</h1>

<p align="center">See your Claude Code usage above the prompt, and keep the cache warm while you are away.</p>

<p align="center">
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4" alt="Windows 10 | 11">
  <img src="https://img.shields.io/badge/Claude%20Code-mod-d97757" alt="Claude Code mod">
  <img src="https://img.shields.io/badge/open%20source-MIT-2ea44f" alt="Open source: MIT">
</p>

A Claude Code mod in the iSaya look: one band above the prompt with your 5-hour and 7-day usage left, whether the
prompt cache is warm or cold, and a keepwarm switch for each session.

![The Ember band, folded](docs/band.png)

![The Ember band, open, with keepwarm on](docs/band-open.png)

## Features

- **Usage at a glance:** 5-hour and 7-day usage left, with reset times.
- **Cache state:** warm with the time left, or cold with the cost of your next message.
- **Keepwarm:** small pings keep the cache warm until the 5-hour reset, or for 8 or 12 hours. Off by default, and only you can turn it on. The pings use some of your usage.
- **Reserve and guard:** while keepwarm is on, Ember holds back enough usage for the pings. When only that is left, it pauses the session's tool calls and continues it after the reset (the session must stay open).
- **For agents:** a tool to read your usage, so a long build can stop in time. Agents can switch keepwarm off, never on.

## Tech stack

- A Claude Code mod (plugin), written in TypeScript.
- No dependencies, no server, nothing to build.

## Install

You need an up-to-date Claude Code with mod support and Git. Tested on Windows.

**All of iSaya at once:** see the [install guide](https://github.com/iSayaGen/iSaya-Suite/blob/main/INSTALL.md).

**Only iSaya Ember**, from the [isaya-plugins](../../README.md) marketplace:

```powershell
claude plugin marketplace add iSayaGen/iSaya-Plugins
```

```powershell
claude plugin install isaya-ember@isaya-plugins --scope user
```

Then start a new Claude Code session, or run `/reload-plugins` in an open one. `iSaya Ember` appears above the prompt;
your usage shows after the first reply.

## Use

The band shows your usage by itself. In the desktop app, buttons beside it open the details and switch keepwarm. The
command below works in the terminal too.

## Commands and settings

The commands on one small page: [CHEATSHEET.md](CHEATSHEET.md).

| Command | What it does |
|---|---|
| `/isaya-ember` | lists all options |
| `/isaya-ember status` | shows usage left, cache state, keepwarm and the default for new sessions |
| `/isaya-ember warm` | keepwarm on until the 5-hour reset |
| `/isaya-ember warm 8h` | keepwarm on for 8 hours, across the reset |
| `/isaya-ember warm 12h` | keepwarm on for 12 hours, across the reset |
| `/isaya-ember warm off` | keepwarm off |

| Setting | At first | Change it with | Applies to |
|---|---|---|---|
| Keepwarm in new sessions | off | `/isaya-ember default on` or `default off` | every session you start from then on |
| Reserve and guard | on | `/isaya-ember reserve off` or `reserve on` | this session |

| Button (desktop app) | What it does |
|---|---|
| **Show** / **Hide** | opens or folds the details |
| **Turn on** / **Turn off** | keepwarm for this session, in the open details |
| **8h** | keepwarm for 8 hours; press again to go back to the 5-hour reset |

Agents get two tools: `mcp__isaya-ember__usage` (read only) and `mcp__isaya-ember__keepwarm` (off only).

## Folders it creates, and how to remove them

Ember makes no folders of its own. Claude Code creates these for it:

| Where, in `%USERPROFILE%\.claude\plugins` | What is in it |
|---|---|
| `store\isaya-ember_isaya-plugins-….json` | Ember's saved values: switches and token counts (sessions quiet for 48 hours are cleared) |
| `cache\isaya-plugins\isaya-ember` | Claude Code's copy of the plugin |

**To remove it:**

```powershell
claude plugin uninstall isaya-ember@isaya-plugins --scope user
```

Remove the marketplace too only if you use no other iSaya plugin: `claude plugin marketplace remove isaya-plugins`.
Then delete the two entries above if they are still there.

## Under the hood

The plugin is read from its folder in place: after an update, run `/reload-plugins`.
More: [ARCHITECTURE.md](ARCHITECTURE.md) · [decision records](docs/decisions/)

Run the tests (Node 23.6 or later), and check the plugin:

```powershell
node --test tests
```

```powershell
claude plugin validate .
```

## License

Open source under the [MIT license](LICENSE.md). Copyright (c) 2026 iSayaGen.
