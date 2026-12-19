# iSaya Ember: cheat sheet

## iSaya Ember (isaya-ember@isaya-plugins)
Shows your usage left, whether the cache is warm and what your next message costs. Keepwarm keeps the cache warm while you are away.

| Command | What it does |
|---|---|
| `/isaya-ember` | lists all options |
| `/isaya-ember status` | shows usage left, cache state, keepwarm and the default for new sessions |
| `/isaya-ember warm [8h \| 12h \| off]` | keeps the cache warm until the 5-hour reset, for 8 or 12 hours across the reset, or stops it |
| `/isaya-ember reserve <on \| off>` | leaves a part of your 5-hour usage for the keepwarm pings of this session (on at first), or not |
| `/isaya-ember default <on \| off>` | whether new sessions start with keepwarm (off at first) |
