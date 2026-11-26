<!-- Free Ride Workout — a Sauce for Zwift mod. Copyright (C) 2026 Paul Curtis. SPDX-License-Identifier: GPL-3.0-or-later -->
# Free Ride Workout

Ride your workout as a free ride in Zwift: any route, your own gears, no erg mode. Your bike computer runs the same
workout; this shows it on screen, with more than the bike computer can. A [Sauce for Zwift](https://www.sauce.llc/) mod.

- **Where you are:** time left in the step, "On 3/9", or "3/5 · part 2/3" when the parts have no names (also for repeats of 3 or more parts,
  which Zwift's workout files spell out step by step), the set and the time left in it, the time left overall.
- **What to ride:** the target in watts from your FTP (ramps show where they are now), the step's average power and
  the last step's, the cadence target next to your cadence (red when 5 rpm off).
- **The coach's notes:** a step's note shows at its time and stays for that step (a repeat: its whole set) or until
  the next note; Notes shows the whole description.
- **The steps rule.** Every number (sets, repeats, times, targets, cadence) comes from the workout's steps, which are
  what your Garmin runs. Descriptions are often copied from an older workout and not updated, so they can disagree
  ("8 times" over a set of 9). The description's paragraph for the section you're in ("WU:", "MS:", "Main set 2:",
  "CD:") can be shown under the step (settings: Description under the step), off by default.
- A graph 2 minutes back and ahead, and what's next.
- Big buttons: Start / Pause, Back, Skip, −5 s / +5 s (to line up with your bike computer), Notes.
- Auto pause when you stop; closing and reopening the window carries on where it was.

**Getting the workout.** Zwift shows TrainingPeaks workouts under Custom › TrainingPeaks but keeps them inside the
game, where Sauce can't read them. So:

1. Once: in settings (right-click the name line at the top, then the gear), **Workout folder: Choose…** and pick a
   folder for workouts (a folder inside Downloads, e.g. `Downloads\Workouts`: Downloads itself can't be opened by a page). The mod remembers it.
2. Just before the ride: in TrainingPeaks, open the workout and download it as a **.zwo** into that folder. Any name
   works. The plan can change, so download on the day rather than a week ahead.
3. The window loads the newest file saved today by itself, even if it's already open (it looks every 15 s until you
   start). **Open .zwo** opens any other file.

After a restart the window may ask for the folder again: press **Reload** and allow it. No TrainingPeaks or Zwift
login in this mod.

Settings (the gear in the title bar; right-click the name line at the top of the window to show it): FTP (empty = your Zwift profile's FTP, read through Sauce; Zwift needn't be running), targets in watts, % of
FTP or both (a .zwo holds percent of FTP; watts come from the FTP), auto pause, graph, description under the step, and
the look, as the Director Sportif's: text size, theme (see-through by default: mouse over shows the window) and a solid
background for OBS.

Install for testing: `npm run dev-link` (a junction into SauceMods), restart Sauce, enable it in Settings › Mods.
