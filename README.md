# Usage-Control

Shows how much of your Claude plan's limits is used, live, above the Claude Code prompt:

```
5-hour ███░░░░░░░░░ 24% resets in 2h 00m   Weekly █████░░░░░░░ 41% resets in 3d 4h
At this pace, 5-hour runs out around 4:20pm   Context 120k of 1M
```

- **Limits:** bars turn yellow at 80% and red at 95%, with a toast at each.
- **Forecast:** appears when the last hour's pace would use up the 5-hour limit before it resets.
- **Context:** how large the current chat is, with a nudge to `/compact` or `/clear` when it is big.
- **Reply cost:** shown when a reply used 1% or more of the 5-hour limit.
- **Reset alert:** a notification when the 5-hour limit resets, if you had used at least 95% of it. Needs a session open.
- **Limit guard:** from 90% used, Claude asks you before starting subagents, once per turn. If the question is dismissed or cannot be shown, the work goes ahead.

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

The row is always there. A new session starts with the last reading (marked "as of ... ago" when it is over ten minutes old) and updates with each reply; before the very first reading it shows `--%`. `/limits` opens a larger view with use per day for the last 7 days, a daily budget and the prompt cache countdown; `/limits stop` closes it.

The figures come from Claude Code itself. Open sessions on the same machine share the newest reading within 30 seconds; use on another device appears after the next reply here. Claude has no calendar-day limit; the short window is 5 hours. An API key or cloud provider reports no limits, so the row stays at `--%`; set `band` to false to hide it. The plugin makes no network requests; it keeps the last reading and eight days of percentages in its own Claude Code store.

Use per day, reply cost and the forecast are estimates from what this machine saw. Work on another device, or in several sessions at once, can land on the wrong day or reply.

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
| `guardPercent` | 90 | Percent at which Claude asks before starting subagents; 0 turns it off |
| `contextWarnTokens` | 200000 | Chat size that suggests `/compact` or `/clear` |
| `resetAlert` | true | Notify when a nearly used 5-hour limit resets |
| `cacheTimer` | false | Show the prompt cache countdown in the row |

## Credits

Adapted from `prompt-cache-control` in [claude-code-templates](https://github.com/davila7/claude-code-templates). MIT licensed.
