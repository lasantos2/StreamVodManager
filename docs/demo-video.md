# Demo video for the TikTok review — recording kit

TikTok's review asks for a video showing the **complete end-to-end flow** of the integration: the consent screen,
the publish, and the result. This kit is a shot list with word-for-word narration so the recording takes one take.
Total length target: **2 minutes** (anything under 3 is fine; longer invites questions).

Two things only you can do: log in to your TikTok account, and upload the finished file. Everything else is
staged below.

---

## 1. Before you press record

| # | Do this | Why |
| --- | --- | --- |
| 1 | In the TikTok developer portal, make sure the **sandbox redirect** is `http://127.0.0.1:51235/callback` and the account you will log in with is a **sandbox tester** | The recording must show a successful login |
| 2 | In Stream VOD Manager: **Settings → Publishing accounts → TikTok** — sandbox client key + secret pasted, **OAuth redirect URI empty**, saved | Uses the loopback callback shown in the video |
| 3 | Connect TikTok once *before* recording to make sure it works, then **Disconnect** | The video should show the connection happening, not a pre-connected state |
| 4 | Have one finished clip ready (Publish tab → it lists your exports). If you have none, export one from any broadcast first — about 30 s | The video jumps straight to publishing |
| 5 | Close notifications (Focus assist), Discord, Slack; make the window 1280×800+ and the browser zoom 100% | Clean capture, nothing private on screen |
| 6 | Recorder: Windows **Win + Alt + R** (Game Bar) or OBS at 1080p / 30 fps. Record the **app window** plus the browser tab side by side if you can, or full screen | Game Bar writes an MP4 to `Videos\Captures` |

Have these two windows ready: **Stream VOD Manager** on the Publish tab, and a browser window with
`https://www.tiktok.com` logged in as the tester account (so the final step can show the post).

---

## 2. Shot list and narration

Timings are approximate; keep them close, silence is fine.

| Time | On screen | Say (or caption) |
| --- | --- | --- |
| 0:00–0:10 | App, Publish tab, a clip selected | "This is Stream VOD Manager, a Windows app that turns a streamer's Twitch stream markers into short vertical clips." |
| 0:10–0:20 | Hover the clip + the 9:16 tag, then the platform chips | "Clips are cut locally with yt-dlp and ffmpeg. From here I can publish to YouTube, TikTok or Instagram — in this demo, TikTok only." |
| 0:20–0:30 | Settings → Publishing accounts → TikTok card | "TikTok is connected with my own TikTok developer app: client key and secret, plus a loopback redirect URI." |
| 0:30–0:45 | Click **Connect**, browser opens TikTok's consent page. Hold on the page so the **app name and the requested permissions are readable** | "The app opens TikTok's login. The permissions requested are: basic profile, video upload and publish, and the list of my own videos for analytics. Nothing else." |
| 0:45–0:55 | Approve, browser shows "Sign-in received", back to the app, account chip shows the TikTok name | "After approval the app receives the code on localhost and stores an encrypted token on this PC. No server of ours is involved." |
| 0:55–1:10 | Publish tab: caption typed, TikTok card: who can watch, cover frame, duet/stitch off | "I write the caption and choose the audience and the interaction settings before anything is uploaded." |
| 1:10–1:25 | Press **Post to 1 platform**, uploads panel showing progress | "Pressing Post uploads the file straight to TikTok's Content Posting API, in chunks, from this PC." |
| 1:25–1:40 | Job turns **posted**, click **open post** → the TikTok post page in the browser | "TikTok returns the post id and link; here is the published video on my account." |
| 1:40–1:55 | Back in the app, Published posts → **Refresh metrics** | "Analytics are pulled only when I ask: views, likes, comments, shares for my own posts." |
| 1:55–2:05 | Settings → TikTok → **Disconnect**, then TikTok → Settings → Manage app permissions | "Disconnecting deletes the token from the PC immediately, and access can also be revoked on TikTok's side." |
| 2:05–2:15 | Hold on the app's About/settings | "That's the whole flow: authorise, publish, measure, revoke." |

### What the reviewer must be able to see

- [ ] The TikTok **consent screen** with the app name and the permission list (do not cut it out).
- [ ] A **real clip** being published, with the upload progress visible.
- [ ] The **resulting post** on the account.
- [ ] Analytics coming from TikTok, not typed in.
- [ ] Revoking access.

### Don'ts

- Do not speed up or cut the consent screen or the upload.
- Do not use mock/demo data — the video should be a real end-to-end run.
- Do not show other people's accounts, emails or tokens.
- If your TikTok app is **not yet audited**, the post will land privately in your inbox — say so on camera ("posts are private until TikTok's audit") and show it there; that is honest and expected.

---

## 3. Upload

1. Upload to **YouTube as Unlisted** (not Private — reviewers need the link to work without approval).
   - Title: `Stream VOD Manager — TikTok integration demo (end-to-end)`
   - Description: one paragraph on what the app does, plus links to the site, privacy policy and the
     `tiktok.html` page.
2. Paste the link into two places and redeploy:
   - `website/tiktok.html` — the `href` in the "Watch the demo" card (look for `REPLACE-WITH-DEMO-VIDEO`).
   - Optional: the same link in `website/README.md` so you remember where it lives.
3. Check the page in a private browser window: the button must open the video without a login.

### If you would rather host the file yourself

Put the MP4 next to the site (for example `website/assets/demo.mp4`) and replace the button with:

```html
<video controls preload="metadata" poster="assets/screenshot-publish.png" style="width: 100%; border-radius: 12px">
  <source src="assets/demo.mp4" type="video/mp4" />
  Your browser cannot play this video — <a href="assets/demo.mp4">download it instead</a>.
</video>
```

Keep it under ~100 MB for static hosts (a 2-minute 1080p screen recording is typically 20–60 MB). Vercel should
not serve a large file; GitHub Releases or YouTube are better.

---

## 4. After the video is live

Reply to the review with the link, or add it to the "Additional details" field in the developer portal. Mention:

- the app is a Windows desktop program (download link),
- it uses the Content Posting API directly from the user's PC,
- the demo account is a sandbox tester,
- the contact address in the portal is monitored.
