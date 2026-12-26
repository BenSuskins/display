# Fridge display reliability review and fixes

Synthetic fixtures only. Each pane was produced by the real server adapters,
Chromium rasteriser and monochrome packer (48,000 bytes per 800 × 480 frame).
The before panes are from main at f4c4f2a; the after panes are from the fix.
These are not mockups or photographs of the physical panel.

| Scenario | Before / after |
|---|---|
| Continuing all-day event (3–7 January exclusive), with a timed event on 5 January | [Calendar](calendar.png) |
| Next-week endpoint HTTP 503 | [Partial feeds](partial-feeds.png) |
| Four due chores, two overdue; long titles and assignees | [Chores](chores.png) |
| Current heavy rain, no further rain forecast; daily endpoint HTTP 503 | [Weather](weather.png) |
| Explicit calendar and dashboard section unavailability | [Unavailable](unavailable.png) |

The captured frames use the same synthetic requests before and after. Local
typecheck and all tests ran with Bun 1.4.4 and an alternate local Chromium
headless binary; physical e-ink hardware and deployment were not tested.
