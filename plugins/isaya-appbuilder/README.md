<h1 align="center">
  <img src="docs/header.png" width="440" alt="iSaya Appbuilder">
</h1>

<p align="center">Build an app in Claude Code with one orchestrator and five helper agents, each on the cheapest model that is good enough.</p>

<p align="center">
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4" alt="Windows 10 | 11">
  <img src="https://img.shields.io/badge/Claude%20Code-plugin-d97757" alt="Claude Code plugin">
  <img src="https://img.shields.io/badge/open%20source-MIT-2ea44f" alt="Open source: MIT">
</p>

A Claude Code plugin for new apps and large features. Your main chat plans, decides the design, writes tight briefs and
reviews all the work; helper agents do the building.

## Features

- **Plan first:** a task table with the model, effort and estimated cost of every task. Nothing starts before your yes.
- **Design gate:** you pick the look from a small mockup before any screen is built.
- **Five tiers of helpers:**

  | Helper | Model / effort | For |
  |---|---|---|
  | `isaya-light` | Haiku / low | scaffolds, mechanical edits, running checks |
  | `isaya-medium` | Sonnet / medium | most of the building |
  | `isaya-careful` | Opus / medium (reviews: high) | safety layers, saving files, reviews |
  | `isaya-heavy` | Opus / high | research and unclear bugs |
  | `isaya-fable` | Fable / high | reserve, only after a failed attempt or when you ask |

- **Every result is reviewed,** with extra care for code that touches your files or security.
- **Checkpoints:** you try the app along the way. The plan is ticked task by task, so a later session can pick it up.

## Tech stack

- A Claude Code plugin: one skill and five agent definitions, all plain Markdown. No code to run.

## Install

You need an up-to-date Claude Code, Git, and a plan that includes the
models above. Tested on Windows. A build uses many tokens.

**All of iSaya at once:** see the [install guide](https://github.com/iSayaGen/iSaya-Suite/blob/main/INSTALL.md).

**Only iSaya Appbuilder**, from the [isaya-plugins](../../README.md) marketplace:

```powershell
claude plugin marketplace add iSayaGen/iSaya-Plugins
```

```powershell
claude plugin install isaya-appbuilder@isaya-plugins --scope user
```

Then start a new session: agents load when a session starts.

## Use

Start it in Claude Code with the command below. Answer its questions, check the plan, say yes. It asks before it commits
and never pushes.

## Commands and settings

The commands on one small page: [CHEATSHEET.md](CHEATSHEET.md).

| Command | What it does |
|---|---|
| `/isaya-appbuilder:isaya-appbuilder <what to build>` | plans and builds an app or a large feature with the five helpers |

There is no settings file. You decide in the chat, for each build:

| What you can change | When |
|---|---|
| The tasks, and the model and effort of each one | when it shows the plan, before anything starts |
| The design | before any screen is built: name a design, or pick from its mockup |
| A few permissions for the helpers, so they don't stop to ask | before the first helper; added only if you agree |

Optional companions:

- [iSaya Progress](../isaya-progress/README.md): a progress bar and a panel of the helpers.
- [iSaya Ember](../isaya-ember/README.md): lets a long build stop cleanly before your usage limit.

## Folders it creates, and how to remove them

The plugin itself makes no folders; Claude Code keeps its copy in `%USERPROFILE%\.claude\plugins\cache\isaya-plugins\isaya-appbuilder`
(delete it after uninstalling, if it is still there). A build writes into **your**
project: the app's code, and a `design` folder with the plan and the build log. It may suggest a few permissions for
the project's `.claude/settings.local.json`, and adds them only if you agree. Those files are yours to keep or delete.

**To remove the plugin:**

```powershell
claude plugin uninstall isaya-appbuilder@isaya-plugins --scope user
```

Remove the marketplace too only if you use no other iSaya plugin: `claude plugin marketplace remove isaya-plugins`.

Then delete the `isaya-appbuilder` folder.

## Under the hood

- [skills/isaya-appbuilder/](skills/isaya-appbuilder/): the orchestrator's rules and the brief every helper gets.
- [agents/](agents/): the five helpers.
- [decision records](docs/decisions/): why it is built this way.

## License

Open source under the [MIT license](LICENSE.md). Copyright (c) 2026 iSayaGen.
