# Club Desk

Club tasks kept getting lost in the group chat. I made this board to keep the event dates, owners, and updates in one place.

## Run it

Run `npm run check` and then `npm start`. Open [Club Desk](http://127.0.0.1:3000/) and try one of the demo accounts (each person signs in as `<name>@club.test` with the password `clubdesk-demo`, or use the demo account buttons on the sign-in page). The first run loads three events into a local SQLite file. No packages to install.

## What it does

**Task board**
- Secretaries and leads can create events and add tasks. New tasks show up as unassigned.
- Anyone can claim an unassigned task. Secretaries and leads can assign or reassign owners.
- Owners leave evidence (submit work) or report what is blocking their task.
- Leads review submitted work: approve it, or send it back with a reason. Nobody can review their own task.
- Search and filter tasks by status, owner, or "mine".

**Readiness score**
- Only signed-off (approved) tasks count as progress, so unreviewed work does not inflate the number.
- Each event gets a status: In planning, At risk, Blocked, or Ready. It looks at open blockers, essential tasks, and sign-off, and lists the reasons next to the score.

**Import notes**
- Paste raw meeting notes (use a `## heading` per event). The app finds new tasks, matches ones already on the board, flags where the notes disagree with the board, and skips lines that are not tasks.
- Nothing is created until you confirm the drafts.

**Calendar**
- Month view with every event and task deadline.
- Mark "I am taking part" on an event. Ticked events are listed under "Events I am taking part in".
- Export "My events" or "All events" as an `.ics` file for Google Calendar, Apple Calendar, or Outlook.

**What next?**
- A briefing built from the event's live task data. Leads see what to unblock, review, assign, or chase. Members see steps for their next task. It is rule-based, so it needs no API key and works offline.

**Activity**
- The activity tab keeps every update (created, claimed, assigned, submitted, blocked, approved, returned) with who did it and when.

## Project layout

* `public/` has the board and sign-in page.
* `src/` has the server, sign-in, planner logic, calendar, notes import, and SQLite setup.
* `fixtures/` has the sample board and the meeting notes.

## Settings

* `PORT` sets a different port.
* `CLUB_TZ` sets the club's time zone for activity dates (default `Asia/Kolkata`).
* `CLUB_FIXTURE` points to an alternate JSON fixture (same shape as `fixtures/club.json`).
* `CLUB_DB` sets a new SQLite path, or `:memory:`.

## Notes

The sign-in uses demo accounts with one shared password, so this is a prototype setup, not production auth. Passwords are hashed and sessions are stored as hashes, but you would want real accounts before using it for a real club.

I left [notes](https://github.com/avishivijayvargiya14-blip/Synapse_Kit1/blob/fixes/DEVLOG.md) and [ideas](https://github.com/avishivijayvargiya14-blip/Synapse_Kit1/blob/fixes/IDEAS.md) for later.