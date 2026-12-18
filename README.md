# Usage-Control

Shows how much of your Claude plan's limits is used, live, above the Claude Code prompt:

```
5-hour ███░░░░░░░░░ 24% resets in 2h 00m   Weekly █████░░░░░░░ 41% resets in 3d 4h
```

Bars turn yellow at 80% and red at 95%, with a toast at each.

## Install

From a shell:

```sh
claude plugin marketplace add DaimAdnan5/usage-control
claude plugin install usage-control@usage-control
```

Or at the prompt of a Claude Code terminal session:

```
/plugin install usage-control --marketplace DaimAdnan5/usage-control
```

Then start a new session, or reload the window in VS Code. Needs a Claude subscription and a recent Claude Code (tested on 2.1.335).

## Use

The row appears once Claude has reported your limits, usually with the first reply. `/limits` opens a larger view; `/limits stop` closes it.

The figures come from Claude Code itself and refresh with each reply, so use in another session or device appears after the next reply in this one. Claude has no calendar-day limit; the short window is 5 hours. An API key or cloud provider reports no limits, and the row stays hidden. The plugin makes no network requests and reads no files.

## Options

Set in `~/.claude/settings.json`:

```json
{ "pluginConfigs": { "usage-control@usage-control": { "options": { "warnPercent": 70 } } } }
```

| Option | Default | Effect |
| --- | --- | --- |
| `warnPercent` | 80 | Percent at which a limit turns yellow and the first toast appears |
| `band` | true | Row above the prompt |
| `status` | false | Entry under the prompt |
| `toast` | true | Toasts at the two thresholds |

## Credits

Adapted from `prompt-cache-control` in [claude-code-templates](https://github.com/davila7/claude-code-templates). MIT licensed.
