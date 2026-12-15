<!-- Free Ride Workout — a Sauce for Zwift mod. Copyright (C) 2026 Paul Curtis. SPDX-License-Identifier: GPL-3.0-or-later -->
# Free Ride Workout

Ride your workout as a free ride in Zwift: any route, your own gears, no erg mode. Your bike computer runs the same
workout; this shows it on screen, with more than the bike computer can. A [Sauce for Zwift](https://www.sauce.llc/) mod.

- **Where you are:** time left in the step, "On 3/9", or "3/5 · part 2/3" when the parts have no names (also for repeats of 3 or more parts,
  which Zwift's workout files spell out step by step), the set and the time left in it, the time left overall.
- **What to ride:** the target, under your power, as your Garmin has it (171–195 W, from the .fit), or from your FTP for a .zwo alone (ramps show where they are now), the step's average power and
  the last step's, your cadence with the step's cadence target under it. The step average, your power and your cadence (their 3 s averages; the numbers shown stay live) turn red under the step's range and yellow over it (each a setting; a .zwo alone has one number: ± 5% of FTP, ± 5 rpm).
- **The coach's notes:** a step's note shows at its time and stays for that step (a repeat: its whole set) or until
  the next note; the whole description folds open under its caret (open before Start, folded once you ride).
- **The steps rule.** Every number (sets, repeats, times, targets, cadence) comes from the workout's steps, which are
  what your Garmin runs. Descriptions are often copied from an older workout and not updated, so they can disagree
  ("8 times" over a set of 9). The description's paragraph for the section you're in ("WU:", "MS:", "Main set 2:",
  "CD:") can be shown under the step (settings: Description under the step), off by default.
- A graph 2 minutes back and ahead, and what's next.
- The numbers grow with the window's width.
- Big buttons: Start / Pause (pause whichever of the two runs ahead to line them up), Back, Skip; arrows on the time left add or take off 5 s (to line up with your bike computer).
- **Voice cues** (a setting, on): each step said as it starts ("Hard 3 of 9. 293 to 342 watts. 3 minutes. Cadence 95
  to 105"; a step under 20 s: its name and target), a heads-up 10 s before the change with the next step's power and
  length ("158 watts, 50 seconds"; the seconds a setting, 0 = none), the coach's notes read out, "Workout done". A chime first.
- **Peaks:** under Power and Cadence, the step's peak so far and the last step's ("max 640 now · 812 last"); after a
  step under 30 s (a sprint jump) the voice says its peak ("812 watts, cadence 124") before the next step (a setting).
- The workout's end stops the clock (Done); Back or Restart to ride on.
- Runs on like your Garmin: no auto pause unless you turn it on (then it pauses when you stop, or Zwift sends nothing for 5 s); closing and reopening the window carries on where it was.

**Zwift's workouts.** Press **Zwift workouts** and walk down Zwift's folders (the arrow goes back up a folder); pick a
workout to load it. **All workouts** at the end lists every workout Zwift gives Sauce for you. The list and the workout
come from Zwift's servers through Sauce's own Zwift login (Sauce's settings), so Zwift needn't be running. Zwift's
workout service is not a published API: Zwift can change it at any time, and if a list or a workout reads wrong,
press **Save raw** and send the file (it holds Zwift's replies).

> **TrainingPeaks workouts are not in this list.** In Zwift they show under Custom › TrainingPeaks, but that folder
> comes back empty to Sauce (the game keeps those workouts to itself), so they never appear under **Zwift workouts**.
> Download them from TrainingPeaks and open them yourself, as below. Other training apps that sync workouts into
> Zwift's Custom folders (Today's Plan, for example) probably work the same way: if their folder is missing from the
> list, download the workout from that app as a .zwo.

**Your coach's workout from TrainingPeaks: download it and open it.**

1. Just before the ride: in TrainingPeaks, open the workout and download it as a **.fit** and as a **.zwo** (they
   land in Downloads, as usual, with the same name). The plan can change, so download on the day.
2. Press **Open workout** and pick one, then press it again and pick the other: the two are put together as if
   picked at once (same file name, or the same workout name inside; within 30 minutes). Opening a workout starts it from the beginning. Or pick both at once (Shift+click, or drag a box
   around them from an empty spot in the list). The line under the buttons says what it loaded.

Why both: the .fit is what your Garmin rides (each step a range in watts, 171–195 W, the step names, cadence 95–105);
the .zwo has the coach's notes. TrainingPeaks' .zwo keeps only the middle of each range and turns the first and last
steps into ramps. Either file alone works too: the .fit without notes, the .zwo without ranges.

The workout stays loaded until you open another one, through closing and reopening the window. No TrainingPeaks or
Zwift login in this mod (Zwift's workouts come through Sauce's). (Why not a watched folder: inside Sauce the browser's folder access hangs on Downloads, and a
folder of its own would change where your browser saves.)

Settings (the gear in the title bar; right-click the name line at the top of the window to show it): FTP from Zwift (your profile's FTP, read through Sauce; Zwift needn't be running) or from this mod (the FTP you type in), targets in watts, % of
FTP or both (a .zwo holds percent of FTP; watts come from the FTP), auto pause, graph, description under the step, and
the look, as the Director Sportif's: text size, theme (see-through by default: mouse over shows the window) and a solid
background for OBS.

## Install

1. You need [Sauce for Zwift](https://www.sauce.llc/) installed.
2. Download `free-ride-workout-<version>.zip` from this repository's
   [Releases](https://github.com/PaulCurtis5227/free-ride-workout/releases) page.
3. Unzip it into the **SauceMods** folder in your Documents folder (create SauceMods if it isn't there), so you have
   `Documents/SauceMods/free-ride-workout/manifest.json`. If your Documents folder is in OneDrive, that's where SauceMods
   goes.
4. Quit Sauce completely (from the system tray or menu bar) and start it again.
5. In Sauce: **Settings › Mods**, turn on **Free Ride Workout**. Then **Settings › Windows**, under **Add new window**, add
   **Free Ride Workout**.

To update: quit Sauce, replace the `free-ride-workout` folder with the new one, and start Sauce again.

What's new in each release, and in our other mods: [caffecter.com/news.html](https://www.caffecter.com/news.html).

Install for development: `npm run dev-link` (a junction into SauceMods), restart Sauce, enable it in Settings › Mods.
