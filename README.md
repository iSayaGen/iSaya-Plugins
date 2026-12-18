<h1 align="center">
  <img src="docs/header.png" width="720" alt="iSaya Plugins: a Claude Code plugin marketplace with three plugins in the iSaya look">
</h1>

<p align="center"><b>Three Claude Code plugins: know your usage, watch your builds, spend fewer tokens.</b></p>

<p align="center">
  <img src="https://img.shields.io/badge/Claude%20Code-plugins-d97757" alt="Claude Code plugins">
  <img src="https://img.shields.io/badge/tested%20on-Windows-0078D4" alt="Tested on Windows">
  <img src="https://img.shields.io/badge/open%20source-MIT-2ea44f" alt="Open source: MIT">
</p>

iSaya Plugins brings three plugins to Claude Code, made for long sessions and big builds.

**iSaya Ember** shows how much of your 5-hour and 7-day usage is left, whether the prompt cache is still warm, and what
your next message will cost. While you are away, it can keep the cache warm. **iSaya Progress** shows a multi-agent
build as it runs: every helper, its steps, and the tokens, time and estimated cost. **iSaya Appbuilder** builds apps
with one orchestrator and five helper agents, each on the cheapest model that is good enough.

![A Claude Code session during a demo build: iSaya Progress and iSaya Ember above the prompt, the Agents panel beside it](docs/overview.png)

## The plugins

| Plugin | What it does |
|---|---|
| <img src="plugins/isaya-ember/icon.svg" width="20" alt=""> [iSaya Ember](plugins/isaya-ember/README.md) | usage left, cache warm or cold, the cost of your next message, keepwarm while you are away |
| <img src="plugins/isaya-progress/icon.svg" width="20" alt=""> [iSaya Progress](plugins/isaya-progress/README.md) | a multi-agent build, live: helpers, steps, tokens, time and estimated cost |
| <img src="plugins/isaya-appbuilder/icon.svg" width="20" alt=""> [iSaya Appbuilder](plugins/isaya-appbuilder/README.md) | builds apps with an orchestrator and five helpers, each on the cheapest model that can do the task |

Each works on its own, and none needs the [iSaya apps](https://github.com/iSayaGen/iSaya-Suite). Their setup adds
this marketplace for you.

## Why use them

- **Spend fewer tokens.** Appbuilder gives every task the cheapest model that can do it well. Ember keeps the cache warm
  through a break, so your next message doesn't pay for the whole context again.
- **No surprise limits.** Usage left and reset times stay above the prompt, and agents can read them, so a long build
  can stop in time.
- **See where the tokens go.** Progress shows the tokens, time and estimated cost of the whole build and of each helper, live.
- **Light to run.** TypeScript mods and Markdown agents: no server, no dependencies, nothing to build.

## Install

You need an up-to-date Claude Code and Git. The plugins are tested on Windows.

Add the marketplace once:

```powershell
claude plugin marketplace add iSayaGen/iSaya-Plugins
```

Then install the plugins you want:

```powershell
claude plugin install isaya-ember@isaya-plugins --scope user
```

```powershell
claude plugin install isaya-progress@isaya-plugins --scope user
```

```powershell
claude plugin install isaya-appbuilder@isaya-plugins --scope user
```

## Update

Fetch the newest versions, then update each plugin you use:

```powershell
claude plugin marketplace update isaya-plugins
```

```powershell
claude plugin update isaya-ember@isaya-plugins
```

The same for `isaya-progress` and `isaya-appbuilder`. A new session picks up the new version.

## Remove

Uninstall each plugin you installed, then remove the marketplace:

```powershell
claude plugin uninstall isaya-ember@isaya-plugins --scope user
```

```powershell
claude plugin marketplace remove isaya-plugins
```

What Claude Code keeps for each plugin is listed in its README.

## Repository layout

```
.claude-plugin/marketplace.json   the marketplace isaya-plugins
plugins/isaya-ember/              iSaya Ember
plugins/isaya-progress/           iSaya Progress
plugins/isaya-appbuilder/         iSaya Appbuilder
```

Each plugin has its own README, version, tests and decision records.

## License

Open source under the [MIT License](LICENSE.md); each plugin keeps an identical copy.

Copyright 2026 iSayaGen (https://github.com/iSayaGen)
