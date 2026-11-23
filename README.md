<!-- Free Ride Workout — a Sauce for Zwift mod. Copyright (C) 2026 Paul Curtis. SPDX-License-Identifier: GPL-3.0-or-later -->
# Free Ride Workout

Ride your workout as a free ride in Zwift: any route, your own gears, no erg mode. Your bike computer runs the same
workout; this shows it on screen, with more than the bike computer can. A [Sauce for Zwift](https://www.sauce.llc/) mod.

- **Where you are:** time left in the step, "Interval 3 of 5 · part 2 of 3" (also for repeats of 3 or more parts,
  which Zwift's workout files spell out step by step), the set and the time left in it, the time left overall.
- **What to ride:** the target in watts from your FTP (ramps show where they are now), the step's average power and
  the last step's, the cadence target next to your cadence (red when 5 rpm off).
- **The coach's notes:** a step's note shows at its time and stays until the next one; the description's paragraph
  for the section you're in ("Warm Up:", "Main Set:", "Main set 2:", "Cool Down:") shows under it; Notes shows the
  whole description.
- A graph 2 minutes back and ahead, and what's next.
- Big buttons: Start / Pause, Back, Skip, −5 s / +5 s (to line up with your bike computer), Notes.
- Auto pause when you stop; closing and reopening the window carries on where it was.

The workouts come from Zwift through Sauce: TrainingPeaks puts them in Zwift under Custom › TrainingPeaks. Today's
loads by itself; pick another from the list, or open a `.zwo` file. No TrainingPeaks or Zwift login in this mod.

Settings (the gear; right-click the window to show the title bar): FTP (empty = your Zwift FTP), auto pause, graph,
section notes, text size.

Install for testing: `npm run dev-link` (a junction into SauceMods), restart Sauce, enable it in Settings › Mods.
