# Demo video for the TikTok review — recording kit

TikTok's reviewers rejected the first video because it **"does not clearly show the complete website interface or
full Website URL"**. They ask for "a full-screen or appropriately oriented recording that clearly shows both
during the user flow". This kit is written for exactly that: one continuous, full-screen recording that starts on
the website (with the whole browser window, address bar and complete URL always visible), walks through the
website, then shows the real TikTok flow in the app, and ends back on the website.

Target length: **2:30–3:00**. One take, no edits inside the consent screen or the upload.

---

## 0. What the reviewer must be able to read on screen

- [ ] The **complete browser window**, full width, **address bar visible** with the full URL —
      `https://streamvodmanager.dazookrew.online/…` — not a cropped tab, not a phone-shaped window.
- [ ] The **complete website pages**, scrolled top to bottom: home (hero, features, how it works), the TikTok
      integration page, privacy policy, terms of service, download, support.
- [ ] The browser **tab showing the site's favicon** (the same icon as the TikTok app icon and the Windows app).
- [ ] The TikTok **consent screen** with the app name *Stream VOD Manager* and the permission list.
- [ ] A **real clip** published to TikTok, the upload progress, and the resulting post.
- [ ] Analytics read from TikTok, and access revoked at the end.

## 1. Before you press record

| # | Do this | Why |
| --- | --- | --- |
| 1 | Check `https://streamvodmanager.dazookrew.online/` opens in a normal browser window and every nav link works (Home, Features, TikTok integration, Support, Download, Privacy, Terms) | The reviewer opens the same site; it must be up while recording and while they review. The old `vodman.` host is **not** the website |
| 2 | Deploy the latest `website/` first, so the video shows the current Terms (Dazookrew as operator) and the new icon | The video is compared with the Basic Info fields you resubmit |
| 3 | Browser: **maximise the window** on a 1920×1080 screen, zoom **100 %**, address bar **shown** with the full URL (not "Search or type URL" shortened), bookmarks bar hidden, one tab open: `https://streamvodmanager.dazookrew.online/` | "Full Website URL" must be readable |
| 4 | Screen resolution 1920×1080 (16:9). If the screen is larger, still record at 1080p | "appropriately oriented", full-screen |
| 5 | Recorder: OBS **Display Capture** of the whole screen at 1920×1080 / 30 fps, or Windows **Win + Alt + R** (Game Bar). **Do not** use a window capture of a resized window | A full-screen capture is what they asked for |
| 6 | TikTok developer portal: sandbox redirect is `http://127.0.0.1:51235/callback`; the account you log in with is a sandbox tester; the app icon in Basic Info is `website/assets/icon.png` | The recording must show a successful login |
| 7 | Stream VOD Manager: **Settings → Publishing accounts → TikTok** — sandbox client key + secret pasted, **OAuth redirect URI empty**, saved. Connect once before recording to check it works, then **Disconnect** | The video shows the connection happening |
| 8 | Have one finished clip ready in the **Publish** tab (export one from any broadcast first if needed) | The video goes straight to publishing |
| 9 | Close notifications (Focus assist), Discord, Slack and anything private. Log the browser in to TikTok as the tester account in a **second tab**, then return to the website tab | Clean capture |
| 10 | The app window at 1280×800 or larger, sitting next to / behind the browser so you can switch with Alt+Tab | Shows the app is a real desktop program |

---

## 2. Shot list and narration

The first 50 seconds are **the website, in the browser, with the URL visible**. Keep the browser maximised and the
address bar in frame for every website shot.

| Time | On screen | Say |
| --- | --- | --- |
| 0:00–0:10 | Browser, full screen, at `https://streamvodmanager.dazookrew.online/`. Point at the address bar so the URL is readable. The tab favicon is visible | "This is the website for Stream VOD Manager, a Windows desktop app for Twitch streamers. The full address is in the address bar: streamvodmanager.dazookrew.online." |
| 0:10–0:25 | Scroll the home page slowly: hero, the five feature cards, the "how it works" steps (markers → cut locally → 9:16 → publish → archive), the screenshots | "The website explains what the app is and how it works: it reads the stream markers you place during a Twitch stream, cuts each one into a short clip on your own PC with yt-dlp and ffmpeg, can render a 9:16 version, and publishes it to YouTube Shorts, TikTok and Instagram Reels." |
| 0:25–0:35 | Click **TikTok integration** in the nav (URL `…/tiktok.html`). Scroll: what the app is, login and permissions, how posting works, analytics | "This page describes the TikTok part in detail: the permissions it asks for, how a clip is uploaded through the Content Posting API, and what analytics it reads." |
| 0:35–0:45 | Click **Privacy policy** (URL `…/privacy.html`), then **Terms of service** (URL `…/terms.html`). Pause on the opening of the Terms: "operated by Dazookrew" and the definitions | "The privacy policy and terms are on the same site. The terms name Dazookrew as the operator — that's the 'we' in the policy — and define what the app and the website are." |
| 0:45–0:55 | Click **Download** (URL `…/download.html`). Show version, size, requirements, install steps, then the button leading to the GitHub release | "The download page has the current installer, its checksum and the install steps. The app ships as a normal Windows installer." |
| 0:55–1:05 | Alt+Tab to **Stream VOD Manager** (desktop app, full window). Publish tab, a clip selected, the 9:16 tag and the platform chips | "Here is the app itself. Each Twitch stream marker becomes a clip; the queue exports and uploads them one after another." |
| 1:05–1:15 | Settings → Publishing accounts → TikTok card | "TikTok is connected with my own TikTok developer app: client key and secret, and a loopback redirect URI." |
| 1:15–1:35 | Click **Connect**. Alt+Tab to the browser: `https://www.tiktok.com/…` consent screen. Hold on it; do not cut. The app name and permissions must be readable | "Connecting opens TikTok's login on tiktok.com. The app asks for basic profile, video upload and publish, and the list of my own videos. Nothing else." |
| 1:35–1:45 | Approve; browser shows the page receiving the code; back to the app, the TikTok chip shows the account name | "After approval the app receives the code on localhost and stores the token encrypted on this PC. There is no server of ours in between." |
| 1:45–2:00 | Publish tab: type the caption, set who can watch and the interaction options | "I write the caption and choose the audience and interaction settings before anything is uploaded." |
| 2:00–2:15 | Press **Post to 1 platform**; uploads panel showing progress; job turns **posted** | "Pressing Post uploads the clip straight from this PC to TikTok's Content Posting API." |
| 2:15–2:30 | Click **open post** → the TikTok post in the browser (URL visible: tiktok.com/@…/video/…); back to the app, **Publish** / published posts → **Refresh metrics** | "Here is the published video on my account, and the views, likes, comments and shares the app reads for my own posts." |
| 2:30–2:45 | Settings → TikTok → **Disconnect**; then in the browser, TikTok → Settings → Manage app permissions, revoke | "Disconnecting deletes the token from the PC immediately, and access can be revoked on TikTok's side too." |
| 2:45–2:55 | Back to the browser tab on `https://streamvodmanager.dazookrew.online/` so the closing frame shows the site and the full URL again | "That's the whole flow on the website and in the app: authorise, publish, measure, revoke." |

### Don'ts

- Do not record a cropped browser, a narrow window or a region — record the **whole screen**, browser maximised.
- Do not hide the address bar, and do not use `localhost` or a temporary tunnel URL in the video: the URL on
  screen must be `https://streamvodmanager.dazookrew.online/`.
- Do not speed up or cut the consent screen or the upload, and do not use mock/demo data — it should be a real
  end-to-end run.
- Do not show other people's accounts, emails, tokens or the developer portal's secrets.
- If your TikTok app is **not yet audited**, a post lands privately; say so on camera ("posts are private until
  TikTok's audit") and show it there. That is expected and honest.

---

## 3. Upload and link it

1. Upload to **YouTube as Unlisted** (not Private — reviewers need the link to open without approval).
   - Title: `Stream VOD Manager — website and TikTok integration demo (end-to-end)`
   - Description: one paragraph on what the app does, then the site (`https://streamvodmanager.dazookrew.online/`),
     the TikTok page (`…/tiktok.html`), the privacy policy and the terms.
2. Replace `REPLACE-WITH-DEMO-VIDEO` in `website/tiktok.html` with the YouTube link, deploy the site, and check
   the button opens the video in a private window.
3. Resubmit with the same link in **Additional details** if the portal offers the field, and mention it in the
   resubmission note (`docs/tiktok-review-resubmission.md`).

### If you would rather host the file yourself

Put the MP4 next to the site (for example `website/assets/demo.mp4`) and replace the button with:

```html
<video controls preload="metadata" poster="assets/screenshot-publish.png" style="width: 100%; border-radius: 12px">
  <source src="assets/demo.mp4" type="video/mp4" />
  Your browser cannot play this video — <a href="assets/demo.mp4">download it instead</a>.
</video>
```

Keep it under ~100 MB for static hosts (a 2.5-minute 1080p screen recording is typically 30–80 MB). Vercel should
not serve a large file; GitHub Releases or YouTube are better.

---

## 4. After the video is live

Reply to the review with the link, or add it to **Additional details** in the developer portal. Mention:

- the app is a Windows desktop program, downloaded from the website shown in the video,
- the website is `https://streamvodmanager.dazookrew.online/` (Home, TikTok integration, Privacy, Terms, Download),
  operated by Dazookrew, with no login and no tracking,
- the app uses the Content Posting API directly from the user's PC,
- the demo account is a sandbox tester,
- the contact address in the portal is monitored.
