# Watch with friends

[Handbook](README.md) · [Manage access](access.md) · [Try the local demo](../README.md#try-it-locally)

Use Chrome 126 or newer on a computer. Everyone needs a playable copy of the video and an approved Gmail or Google Workspace account for the hosted beta. Check that the video plays normally on each computer first.

## Install and sign in

1. Ask the service owner to [add your Google address](access.md#change-who-can-use-the-service). Use the same Chrome profile for sign-in and playback.
2. If the owner shared an available unlisted Chrome Web Store listing, install from that link. Otherwise [install the public release ZIP](release.md#install-the-github-release). Use one copy of the extension in each profile.
3. On the **video tab**, open SameCouch from the Chrome toolbar. Choose **Sign in** if prompted. Select the Google account the owner invited, then return to the video. Use **Check again** if the panel still asks you to sign in.

A sign-in lasts up to 24 hours across rooms. A room link contains the key to that room. Send it directly to the people you trust.

## Start a room

**Host.** Check the video page title and address before sharing. Open SameCouch, enter a nickname, choose **Create room** and then **Share current video**. Choose **Copy invite** and send the whole link privately. Your browser plays the video locally.

**Guest.** Open the invitation and choose **Join room**. If asked to sign in, leave that tab open and return to it to finish joining. Open your own video or choose **Open shared episode** when offered. Click SameCouch in the video tab and choose **Attach my video**. You can also paste the whole link under **Invite link or code** in the panel and choose **Join**.

Check that both names appear under **People**. Play on one side and pause on the other. If both players respond, you're ready. Everyone can control playback until the host enables **Host-only controls**. Chat and reactions still work with the lock on.

### Pair with a code instead

The inviter chooses **Code → Create one-time code**. The guest enters it under **Invite link or code** and chooses **Join**. The guest reads the comparison string back over a trusted channel. Check every group before selecting **Approve**. Cancel and start over if they differ. The code works once for two minutes. Both people still need access to the service.

## While watching

| Goal                      | What to do                                                                                                                                                                                                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wait for a friend         | Leave **Couch mode** on. Buffering and detected ads pause the room. A deliberate pause stays in effect after the wait. **Continue now** releases current waits.                                                                                                        |
| Let others keep playing   | Turn **Couch mode** off for solo catch-up. This changes the setting for the whole room.                                                                                                                                                                                |
| Change only your player   | Open another copy of this episode, click the toolbar icon and choose **Use current tab**. **Detach** lets you stay in the room without a player.                                                                                                                       |
| Change the shared episode | With a player attached, use **Player settings → Share as a new episode**. This changes the room for everyone.                                                                                                                                                          |
| Follow a series           | Each viewer can enable **Follow this series** to share the next title and link. A recognized next episode waits for everyone to finish or agree. Confirm ambiguous matches. **Player settings → Allow auto-follow on…** grants browser access to that site separately. |
| End your participation    | **Leave room** clears this room from your profile. Closing a tab or the panel keeps you in the room. [Sign out](access.md#sign-in) ends your account session in this profile.                                                                                          |

### Different intros and ads

If the same scene is at **02:15** in your video and **02:00** for the room, click the number beside **My offset**, enter **+15** and press Enter. Only your player changes. If you don't know the difference, pause on the same scene as everyone else and choose **Align from here**.

**Ad detected** means the extension is already handling the break. Let the ad play. If a break goes undetected, choose **Hold for ad**. In Couch mode your friends wait while your ad continues. **End hold** keeps your offset. If the ad changed your timeline, use **Align from here** or edit the offset. You can press the button late. The interval between clicks is never used to calculate alignment. Recheck the scene if you rewind across an unmarked edit.

## What friends receive

Other participants see your nickname, playback status, messages and reactions. Sharing a video sends the page title, a cleaned link and playback details. A title or link can still reveal private information. **Follow this series** can share the next episode automatically.

Your Google email stays out of room messages. The service owner can see it in Members. The extension never streams your screen, video or microphone. Use Chrome’s extension settings to remove optional site permissions. Open **Privacy** from the extension's welcome screen for the full notice.

## When something goes wrong

| What you see                           | First action                                                                                                                                                                                        |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Invitation required**                | Check the exact Google address with the owner. A room invitation alone cannot enroll a member.                                                                                                      |
| Incomplete link or no **Join room**    | Confirm the extension is enabled in this profile. Paste the original full invitation into the panel or request a new code. A link copied from the address bar after joining is missing its key.     |
| No player or the wrong one             | Click the toolbar icon on the video tab. Use **Choose a video manually**. If the player is embedded, allow its specific host when prompted.                                                         |
| **Player blocked** or no sound         | Finish the site's sign-in or start its player locally. Respond to **Click to play** or **Click to unmute**. Check that the site itself can play the target scene.                                   |
| Refresh, closed tab or multiple copies | Give the selected player time to reconnect. Reopen the video yourself if you closed it. Choose **Attach my video** or **Use current tab** if needed. Switching focus alone never transfers control. |
| Everyone closed their videos           | Reattach and explicitly play. After ten minutes with no players, create a new room and share a fresh invitation. A guest alone cannot revive an empty relay.                                        |
| The same content stays out of sync     | Check both episode numbers, then align a shared paused scene. **Player settings → Tighter sync** corrects smaller differences more often.                                                           |
| An invitation leaked                   | Leave, create a new room and share its fresh invitation privately.                                                                                                                                  |

See [observed site limitations](live-sites.md) and [how room data is handled](architecture.md#privacy-and-limits). When reporting a problem, include the site, Chrome and extension versions, steps and the panel status. Leave out private links, account details, messages and screenshots containing them.
