# Watch with friends

[Handbook](README.md) · [Manage access](access.md) · [Try the local demo](../README.md#try-it-locally)

Use Chrome 126 or newer on a computer. Everyone needs a playable copy of the video and an approved Gmail or Google Workspace account for the hosted beta. Check that the video plays normally on each computer first.

## Install and sign in

1. Ask the service owner to [add your Google address](access.md#change-who-can-use-the-service). Use the same Chrome profile for sign-in and playback.
2. If the owner shared an available unlisted Chrome Web Store listing, install from that link. Otherwise [install the public release ZIP](release.md#install-the-github-release). Use one copy of the extension in each profile.
3. On the **video tab**, open SameCouch from the Chrome toolbar. Choose **Sign in** if prompted. Select the Google account the owner invited. If you stay on the sign-in tab, SameCouch returns to your video. If you switched away, return when you're ready. Use **Check again** if the panel still asks you to sign in.

You stay signed in for up to 180 days across rooms in this Chrome profile. [Sign out](access.md#sign-in) when you finish on a shared computer. A room link contains the key to that room. Send it directly to the people you trust.

## Start a room

Check the installed version at the bottom of the side panel, next to **Privacy** before joining or beside **Another room** while connected. Use the same build as your friends for consistent behavior.

**Host.** Check the video’s page title and address. Open SameCouch from that tab, enter a nickname and choose **Create room and share video**. Choose **Copy invite** and send the whole link privately. If you want to pick the video later, choose **Create empty room**.

If you see **Create room** by itself, you can start immediately without a video. To share now, click the SameCouch toolbar icon on your video tab. The panel updates automatically.

Chrome normally gives access to one tab. Refreshing that site keeps access. Opening another tab, even on the same site, can require another click. Choose **Always allow access to…** and confirm the site in Chrome to skip that click on future tabs. You still decide what to share. Remove access in Chrome under **Extensions → Manage extensions → SameCouch → Details → Site access**.

Click the toolbar icon again to hide SameCouch in that window. Playback and the room stay connected. Click once more to reopen it. When a shared tab needs access, the panel stays open during the grant.

**Guest.** Open the invitation and choose **Join room**, or paste it under **Invite link or code** and choose **Join**. If asked to sign in, keep the invite tab open and return there to finish.

1. Choose **Open and sync**. If the shared video is already in your current tab and SameCouch has access, choose **Sync this tab**. Both use the room’s position.
2. If you see **Site access needed**, pick one option. To remember this site, choose **Always allow on…** and confirm in Chrome. For this tab only, let the video page load and click SameCouch in Chrome’s toolbar. If you clicked too early, the panel tells you when to try again. The same tab connects automatically.
3. **Synced** means your player has joined the room. If the room is playing, your copy catches up. If it’s paused, press Play on the video itself or in the panel. Either person can play or pause unless the host turned on **Host-only controls**. Respond to **Click to play** or **Click to unmute** on the affected video if needed.

The green dot by **Copy invite** shows your room connection. You can chat while your player loads. If you press Play while the selected video is still loading, SameCouch waits for it to reach the shared position and start moving before starting the other player.

### Pair with a code instead

The inviter chooses **Code → Create one-time code**. The guest enters it under **Invite link or code** and chooses **Join**. The guest reads the comparison string back over a trusted channel. Check every group before selecting **Approve**. Cancel and start over if they differ. The code works once for two minutes. Both people still need access to the service.

## Choose a video

If the page reloads while SameCouch is finding your video, it keeps looking for that video on the same tab. If the player changes or more than one video matches, pick the one you want.

If several videos look alike, select the one you want. To use a different copy, switch to its tab and choose **Sync this tab** or **Sync this tab instead**. When you have a player, **Switch video** opens the list of accessible tabs. In an empty room, use **Other tabs**. Click a tab title to see its videos or collapse it. If a tab is missing, click SameCouch in that tab’s toolbar.

If your player is missing, start the video on its page. **Video missing?** lists embedded sites that SameCouch cannot inspect yet. Some may only provide widgets. Choose **Always allow on…** only for a site you recognize as the player. Chrome remembers this permission. SameCouch checks the original tab again. If your video is already listed, skip this step.

Each row shows the site, dimensions, play state and time. Hover over a row or focus it with the keyboard to outline the video on its page. The checkmark shows your current player. To leave it as it is, choose **Cancel** or press Escape inside the picker.

Suppose the room is at 12:00 and the video you found is at 2:00. Choose what should happen, then click a video row.

- **Set room video** starts the room on the selected video at 2:00. Everyone gets its title, link and play state. On 0.2.0 this is **Share with room**.
- **Match room time** moves just your player to 12:00, adjusted for your offset. Use it to watch another copy of the same episode. On 0.2.0 this is **Sync my copy**.

When joining a shared video, selecting a row syncs only your copy. The two choices above are available when switching a connected player and you’re allowed to change the room video.

## When the host changes videos

Play, pause and seek sync once you connect a player. The **Auto-open new videos from the host** switch controls what happens when the host shares a different video.

1. **Guest** — Connect a video. To switch automatically, turn on **Auto-open new videos from the host** under your player. It starts off. Your choice lasts for this room until you switch it off or leave.
2. **Host** — Try links, refresh or go back. Your previews stay private. When you decide, click **Share new video**. If you kept your original player open and switched tabs, choose **Set room video** on the new tab. The new video keeps its own position and play state.
3. **Guest** — With automatic opening on, a recognized video opens in the connected tab. With it off, your old player pauses and stays on its page. Check the site above **Open and sync** and click to open it, or use **Sync this tab instead** for your own copy.

While the guest sees **Looking for the video…**, SameCouch keeps checking for a player for up to one minute. If the site waits for a click, start the video on the page. **Cancel** stops the search and leaves the tab open.

If you are browsing in the host’s connected tab, **Couch mode** gives the player two seconds to recover. Then the guest sees **Waiting for** your name. After another 30 seconds the old video resumes if it was playing. Another preview or refresh does not restart that wait. A deliberate pause stays paused. Browse in a separate tab to keep the original playing uninterrupted.

Automatic switching recognizes YouTube, Bilibili, Kubb and matching player paths on the same HTTPS site. Chrome may need one click on the SameCouch toolbar icon after a site change. If the guest closed their player, navigated away or the link is unfamiliar, use **Open and sync**. SameCouch does not reopen a closed tab on its own. If several players look alike, choose one.

**Follow this series** is separate. It can suggest the next episode when a player finishes. The host can preview a numbered episode and still choose a different video or tab. The confirmation stays on the preview tab. **Share new video** switches immediately, while **Confirm next episode** waits for agreement.

## Try it with a friend

Use two profiles or two computers. Start with the default settings. **Host-only controls** determines who can control playback. **Couch mode** determines whether people wait through interruptions.

| Try this                                                                    | What the other person sees                                                                                                                                                                                       |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start playing, then invite a guest                                          | The guest connects a player once and catches up to the current scene. No ongoing follow button is needed.                                                                                                        |
| As the guest, open the room video and press Play on the page while it loads | With site access and a player selected, your video reaches the shared time and both players start. Press Pause on the page and check both videos stop.                                                           |
| Pause, play or seek from either player                                      | Both players respond. A deliberate pause lasts until someone with control presses play.                                                                                                                          |
| Turn on **Host-only controls**                                              | The guest’s room controls are disabled. The guest’s player follows the host. Local changes cannot move the host.                                                                                                 |
| Close the host’s tab with **Host-only controls** on                         | With Couch mode on, the guest waits. Only the host can choose **Continue now**. Reopening the same video during the wait resumes both players if the room was playing. Closing a tab keeps the host in the room. |
| Close the video tab while playing                                           | For two seconds the room allows for recovery. In Couch mode, the other player then waits up to 30 seconds. Anyone with control can choose **Continue now**. A deliberate pause still applies.                    |
| Turn off **Couch mode**, then close a video tab                             | The other person keeps watching. Reconnecting catches up to the new position. Deliberate pauses still apply to both.                                                                                             |
| Select **Exit SameCouch**                                                   | The remaining viewer can keep watching. If the host leaves, shared controls return immediately.                                                                                                                  |
| Reach the end of a shorter copy                                             | Someone with a longer cut can finish it. Advancing together requires agreement on the next episode.                                                                                                              |
| Share another video                                                         | With automatic opening off, the guest sees **Open and sync**. Turn it on with a player connected and try again. A supported video switches in the same tab.                                                      |

## While watching

| Goal                    | What to do                                                                                                                                                                                                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wait for a friend       | Leave **Couch mode** on. Buffering and detected ads pause the room. A deliberate pause stays in effect after the wait. **Continue now** releases current waits.                                                                                                              |
| Let others keep playing | Turn **Couch mode** off for solo catch-up. This changes the setting for the whole room.                                                                                                                                                                                      |
| Change only your player | Open another copy, click the toolbar icon and choose **Sync this tab** or **Sync this tab instead**. **Detach** lets you stay in the room without a player.                                                                                                                  |
| Change the shared video | Choose **Set room video** on the new tab or in **Switch video**. If you have no connected player, choose **Share current video** or **Share new video**.                                                                                                                     |
| Follow a series         | Each viewer can enable **Follow this series** to share the next title and link. A recognized next episode waits for everyone to finish or agree. Confirm ambiguous matches. **Player settings → Always allow access to…** grants browser access to that site separately.     |
| End your participation  | **Exit SameCouch** at the top leaves all rooms in this Chrome profile, cancels any pending invitation and closes this panel. It leaves the video tabs open and keeps you signed in. With several rooms open, **Leave this room** at the bottom leaves just the selected one. |

### Taking a break

Hiding the panel keeps you connected. Normal playback has no time limit. If everyone pauses, finishes or gets stuck waiting, the room closes after **60 minutes** with no shared activity. Playing, seeking, changing a room setting, sending a message or reacting counts. Reopening the panel or receiving automatic player updates does not extend the break.

In the final minute the toolbar icon shows **!**. Open SameCouch and choose **Stay in room** to give everyone another hour without starting playback. Even a guest with host-only controls can do this. Each room has its own deadline.

If nobody has a video connected, the room closes after **10 minutes**, even if the panel is open. If you lose your connection, SameCouch stops retrying in this profile after an hour, or after ten minutes without a player. Your friends can keep watching. If everyone goes offline for ten minutes, start a fresh room. [Sign out](access.md#sign-in) separately on a shared computer.

### When your video falls behind

**Playback is slow** means your video is still running but struggling to keep up. SameCouch stops speeding it up or jumping ahead to catch up. You can keep watching. Your friends keep playing too. If the site offers a lower quality setting, it may help.

If you pause while behind, your friends stop too, provided you have playback control. They keep their place. You may see different frames.

When playback settles, a small gap closes gradually. If catching up would mean jumping, choose **Match room time** to move only your video to the room’s current position. You may miss a scene. If you prefer to finish it first, leave the button alone. A complete stall still follows the room’s **Couch mode** setting.

### Tighter sync

Leave **Player settings → Tighter sync** off for steadier playback. Turn it on if you notice a small timing gap between players. Your player will speed up or slow down more often. This affects only you. The info button explains the setting without changing it. Press Escape to close the explanation.

### Different intros and ads

If the same scene is at **02:15** in your video and **02:00** for the room, click the number beside **My offset**, enter **+15** and press Enter. Only your player changes. If you don't know the difference, pause on the same scene as everyone else and choose **Align from here**.

**Ad detected** means the extension is already handling the break. Let the ad play. If a break goes undetected, choose **Hold for ad**. In Couch mode your friends wait while your ad continues. **End hold** keeps your offset. If the ad changed your timeline, use **Align from here** or edit the offset. You can press the button late. The interval between clicks is never used to calculate alignment. Recheck the scene if you rewind across an unmarked edit.

## What friends receive

Other participants see your nickname, playback status, messages and reactions. Sharing a video sends the page title, a cleaned link and playback details. A title or link can still reveal private information. **Follow this series** can share the next episode automatically. Your setting for automatically opening the host’s videos stays in your browser. Opening a shared video contacts that site using your own browser session.

Your Google email stays out of room messages. The service owner can see it in Members. The extension never streams your screen, video or microphone. Use Chrome’s extension settings to remove optional site permissions. Open **Privacy** from the extension's welcome screen for the full notice.

## When something goes wrong

| What you see                             | First action                                                                                                                                                                                                       |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Invitation required**                  | Check the exact Google address with the owner. A room invitation alone cannot enroll a member.                                                                                                                     |
| Incomplete link or no **Join room**      | Confirm the extension is enabled in this profile. Paste the original full invitation into the panel or request a new code. A link copied from the address bar after joining is missing its key.                    |
| No player or the wrong one               | Click the toolbar icon on the video tab. Use [Switch video](#choose-a-video) to pick a player. If the player is embedded, allow its specific host when prompted.                                                   |
| **Player blocked** or no sound           | Finish the site's sign-in or start its player locally. Respond to **Click to play** or **Click to unmute**. Check that the site itself can play the target scene.                                                  |
| **Waiting for Ben to check their video** | Ben needs to check the player or a prompt on their own screen. Only Ben sees the details. **Continue now** lets the room play without waiting for Ben.                                                             |
| Refresh, closed tab or multiple copies   | A matching player can reconnect automatically. Use **Reopen and sync** to return to the shared video. When no player remains, the old title and timeline disappear. Switching focus alone never transfers control. |
| Everyone closed their videos             | Reattach and explicitly play. After ten minutes with no players, create a new room and share a fresh invitation. A guest alone cannot revive an empty relay.                                                       |
| The same content stays out of sync       | Check both episode numbers, then align a shared paused scene. For smaller timing gaps, try [Tighter sync](#tighter-sync).                                                                                          |
| An invitation leaked                     | Leave, create a new room and share its fresh invitation privately.                                                                                                                                                 |

See [observed site limitations](live-sites.md) and [how room data is handled](architecture.md#privacy-and-limits). When reporting a problem, include the site, Chrome and extension versions, steps and the panel status. Leave out private links, account details, messages and screenshots containing them.
