<h1 align="center">
  <img src="docs/header.png" width="720" alt="iSaya Plugins: a Claude Code plugin marketplace with three plugins in the iSaya look">
</h1>

![A Claude Code session during a demo build: iSaya Progress and iSaya Ember above the prompt, the Agents panel beside it](docs/overview.png)

| Plugin | What it does |
|---|---|
| <img src="plugins/isaya-ember/icon.svg" width="20" alt=""> [iSaya Ember](plugins/isaya-ember/README.md) | one band above the prompt: 5-hour and 7-day usage left, cache warm or cold, keepwarm |
| <img src="plugins/isaya-progress/icon.svg" width="20" alt=""> [iSaya Progress](plugins/isaya-progress/README.md) | shows how an orchestrated build is going: a progress bar and a panel of the helpers |
| <img src="plugins/isaya-appbuilder/icon.svg" width="20" alt=""> [iSaya Appbuilder](plugins/isaya-appbuilder/README.md) | builds an app with an orchestrator and five tiered helper agents |

Each works on its own; none needs the [iSaya apps](https://github.com/iSayaGen/iSaya-Suite), whose setup adds this
marketplace for you.

## Install

You need an up-to-date Claude Code (the plugins work only in it) and Git.

```powershell
claude plugin marketplace add iSayaGen/iSaya-Plugins
```

Then install the ones you want:

```powershell
claude plugin install isaya-ember@isaya-plugins --scope user
```

```powershell
claude plugin install isaya-progress@isaya-plugins --scope user
```

```powershell
claude plugin install isaya-appbuilder@isaya-plugins --scope user
```

Start a new Claude Code session.

## Update

```powershell
claude plugin marketplace update isaya-plugins
```

```powershell
claude plugin update isaya-ember@isaya-plugins
```

(The same for `isaya-progress` and `isaya-appbuilder`.) Start a new session afterwards.

## Remove

Uninstall each plugin you installed, then the marketplace:

```powershell
claude plugin uninstall isaya-ember@isaya-plugins --scope user
```

```powershell
claude plugin marketplace remove isaya-plugins
```

Each plugin's README lists what Claude Code keeps for it.

## Layout

`.claude-plugin\marketplace.json` names the marketplace (`isaya-plugins`) and points to each plugin's folder in
`plugins\`. Each plugin has its own version, tests and decision records.

## License

Open source under the [MIT License](LICENSE.md); each plugin keeps an identical copy.

Copyright 2026 iSayaGen (https://github.com/iSayaGen)
