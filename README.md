# ReoLink-NVR-Home-Assistant-Clip-Viewer
A clip viewer for home assistant that plays video stored on the Reolink NVR at any specific time. Useful for viewing alerts triggered by Reolink cameras without having to replay on the reolink NVR iteself

When a Reolink camera detects an event, Home Assistant posts a notification with a **Play clip** link.
Click it and the recording from your Reolink NVR plays on a dashboard page, **starting 10 seconds before the event**.
An example notification automation is included, but the link can be generated at any time depending on your HA application.

There is no extra storage, no video recording by Home Assistant and nothing running in the background. The recording stays on the NVR and is fetched only when you click the link.

## What's in this repository

| File | What it is |
| --- | --- |
| `clip-player-card.js` | A small custom dashboard card that finds the right NVR recording for a time and plays it from the right point. |
| `automation.yaml` | An example automation that creates the notification and its link when the intrusion sensors fire. |
| `README.md` | This guide. |

## How it works

```
Event is triggered by a ReoLink camera
        |
        v
Automation posts a notification:  "Play clip" -> /dashboard-clips/play?cam=Front&t=<event time>
        |  (you click the link, now or later)
        v
clip-player-card finds the NVR recording covering (event time - 10 s) and plays it from there
```

The card uses the same calls as Home Assistant's Media browser (Media > Reolink):

1. It browses camera, then resolution, then day, then the list of recording files.
2. In HAs media folder, each NVR video is labelled like `08:45:01 0:05:00` (start time, length). The card picks the file that covers the moment `event time - lead`.
3. It starts playback at `offset = (event time - lead) - file start`, where all three values are in seconds, `lead` is the lead-in (10 by default), and `file start` is the chosen file's start time.
4. It plays the recording in Home Assistant's own video player.

Times are worked out in Home Assistant's time zone, not your browser's, so summer time changes are handled.

## Requirements

- Home Assistant with the **Reolink integration** set up and a Reolink NVR whose recordings appear under **Media > Reolink**. Check this first: you should be able to open a camera, a resolution and today's date, and see files such as `08:45:01 0:05:00`.
- Trigger events are set up on the NVR or cameras, so that the Home Assistant sensors named like `binary_sensor.<camera>_intrusion_area_1_person` exist.
- An NVR that is recording at the time of the event (continuous, or a schedule that covers it).
- The NVR's clock and time zone matching Home Assistant's, so that file times line up.

Tested with Home Assistant 2026.12.2 (running on a Raspberry Pi 4) and a Reolink RLN8-410 NVR, in the Brave and Edge desktop browsers. It has not been tested with Firefox, Safari, the mobile app, battery cameras or the Reolink Home Hub.

## Setup

### 1. Add the card

1. Copy `clip-player-card.js` to `/config/www/clip-player-card.js` on your Home Assistant. If the `www` folder is new, restart Home Assistant once.
2. Go to **Settings > Dashboards**, open the three-dot menu, choose **Resources** and add a resource:
   - URL: `/local/clip-player-card.js`
   - Type: **JavaScript module**

   If you don't see **Resources**, turn on **Advanced mode** in your user profile (click your name at the bottom of the sidebar).
3. Reload the page with Ctrl+Shift+R so the browser picks up the new card.

### 2. Create the Clips dashboard

1. Go to **Settings > Dashboards > Add dashboard > New dashboard from scratch**. Title it `Clips` and set the URL to `dashboard-clips`.
2. Open the new dashboard, click the pencil, open the three-dot menu, choose **Raw configuration editor**, and paste:

```yaml
views:
  - title: Play
    path: play
    panel: true
    cards:
      - type: custom:clip-player-card
        entity: camera.<CameraName>_fluent   # any Reolink camera entity; see the options below
        lead: 10
        resolution: Low
```

`entity` can be any Reolink camera entity ID (for example the one your <CameraName> already has). It is only used so that Home Assistant loads its video player.

### 3. Add the automation

1. An example `automation.yaml` is included that triggers from an intrusion alert - change the trigger to your need
2. Create a new automation, switch to **Edit in YAML**, and paste it.
3. Change the three marked items: the two intrusion `entity_id` lines and `cam`.

4. Save, then test it: either walk past the camera, or trigger the automation manually
5. Open the notification bell and click **Play clip**.

### 5. Add more cameras

Duplicate the automation for each camera and change only the alias, the two `entity_id` lines and `cam`. The dashboard and card are shared; one Clips dashboard serves every camera.

## Options

### Card options (all optional)

| Option | Default | Meaning |
| --- | --- | --- |
| `entity` | none | Any Reolink camera entity. Used only so Home Assistant loads its video player. |
| `lead` | `10` | Seconds of lead-in before the event. |
| `resolution` | `High` | Which Media > Reolink resolution folder to use: `High` or `Low`. See the notes below. |
| `camera` | none | Camera to use if the link has no `cam=`. |
| `muted` | `true` | Start muted so browsers allow autoplay. Set `false` to start with sound; the browser may then block autoplay and you press play. |
| `debug` | `true` | Show a small status line under the video (size, state, position). Set `false` to hide it. |

### Link parameters

| Parameter | Meaning |
| --- | --- |
| `cam` | Camera name exactly as shown in Media > Reolink (for example `Front`). |
| `t` | Event time in Unix seconds. |
| `lead` | Optional. Lead-in in seconds; overrides the card's `lead`. |

## High or low resolution

High resolution recordings are H.265, which not every browser can play. Low resolution is always H.264 and plays everywhere.
Significant delays can be incurred when using high. Reolink NVR takes a very long time to stream video unless the timestamp is at the very start of each recording.
High resolution is therefore not recommended

## Troubleshooting

| What you see | What to try |
| --- | --- |
| `Custom element doesn't exist: clip-player-card` | The card isn't loaded. Check `/local/clip-player-card.js` opens in your browser, the resource is added as a **JavaScript module**, then hard refresh (Ctrl+Shift+R). |
| `Camera "X" not found` | `cam` must match a name in Media > Reolink. The message lists the available names. |
| `No recordings found for <date>` | The NVR has no recordings that day, or they are older than the NVR keeps. |
| `No recording covers <time>` | A gap in recording, or the NVR was not recording then (for example a motion-only schedule). |
| `Error with media stream contents` | Usually a browser that can't play H.265. Use `resolution: Low` or another browser. |
| Black box, or the player does not start | Wait; high resolution can take a minute. Check the status line under the video. Try `resolution: Low`. |
| No sound | The card starts muted. Use the player's speaker button, or set `muted: false`. |
| Clips start at the wrong time | Check that the NVR and Home Assistant have the same time and time zone. |
| The link does nothing in the notification | The link is relative (`/dashboard-clips/play?...`), so it only works inside the Home Assistant interface. Check the dashboard URL and view path match the link. |

## Limitations

- It plays NVR recordings, not live video. Home Assistant can show recordings up to one month old, subject to how long the NVR keeps them.
- The link contains only the camera name and a time, no secrets. You must be signed in to Home Assistant to play anything.
- The event time is when Home Assistant saw the sensor turn on. Detection can lag the real event slightly, which the 10-second lead-in is there to absorb.
- Only Reolink NVR recordings that appear in Media > Reolink are supported.
