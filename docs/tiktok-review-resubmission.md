# TikTok review — what changed and how to resubmit

The review asked for four fields to be updated and gave these reasons:

| Reviewer note | What was wrong |
| --- | --- |
| **App icon** | The icon in Basic Info did not match the website or the browser-tab favicon |
| **App description** | Did not clearly and accurately explain what the app or website does and how it works |
| **Demo video** | Did not clearly show the complete website interface or the full website URL during the user flow |
| **Terms of Service** | Did not mention the app name or identify who "we", "us" and "our" refer to |

The website lives at **https://streamvodmanager.dazookrew.online/** and is operated by **Dazookrew**.

---

## 1. Terms of Service

**URL to submit:** `https://streamvodmanager.dazookrew.online/terms` (the `.html` path works too)

What changed in `website/terms.html`:

- The page now opens with **§1 "Who we are — and what 'we' and 'you' mean"**, which names
  **Stream VOD Manager** and **Dazookrew** and defines every term used in the document:
  - **"Stream VOD Manager" / "the app"** — the Stream VOD Manager desktop application for Windows, including updates;
  - **"the website"** — https://streamvodmanager.dazookrew.online/ ;
  - **"we", "us", "our"** — **Dazookrew**, the operator of Stream VOD Manager and the website;
  - **"you", "your"** — the person who downloads, installs or uses the app, or visits the website.
- It states these Terms are an agreement between you and Dazookrew, and that they apply to the app **and** the website.
- §2 now says what the app does and what the website is (an information site with no login or user accounts).
- §8 (liability), §12 (governing law) and §13 (contact) name Dazookrew explicitly.
- The short-version box at the top says "Stream VOD Manager is operated by Dazookrew".
- The privacy policy's §1 ("Who is responsible") was updated the same way, so the two pages agree.
- Every page's footer now reads "© 2026 Dazookrew — Stream VOD Manager. All rights reserved."

## 2. App icon

One file is the icon everywhere: **`website/assets/icon.png`** — 1024×1024 PNG, white tile with three black
markers feeding a black play triangle, SHA-256
`06dbfeff3bf375a34062a13fdfeeaf1c4e34ee311887e65dbd65047f916b82ac`.

- **Upload this exact file** as the app icon in the TikTok developer portal's **Basic Info**.
- The same bytes are `build/icon.png`, which electron-builder turns into the Windows `.exe` and installer icon, so
  the installed app matches too (release 0.2.1 carries the new icon; 0.2.0 was built with the old one).
- Every page on the website uses `assets/icon.png` as its **favicon** (`<link rel="icon">`) and as the header and
  footer logo, so the browser tab, the website header and Basic Info show the same icon.
- The site must be redeployed with this change before you resubmit. To check: open the site in a private window,
  hard-refresh (Ctrl+F5), and compare the tab icon and the header logo with the file you uploaded.

## 3. App description

Paste this into **Basic Info → App description** (it explains what the app is, what the website is, and how the
TikTok part works):

> Stream VOD Manager is a Windows desktop app, with an information website at
> https://streamvodmanager.dazookrew.online, for Twitch streamers who mark highlights while they are live. How it
> works: you sign in with your own Twitch account, and the app lists your past broadcasts and the stream markers
> on them. It downloads only the seconds around a marker and cuts each one into a short clip on your own PC using
> yt-dlp and ffmpeg, optionally rendering a 9:16 version. From the app you can publish a finished clip to platforms
> you have connected with your own accounts. For TikTok it uses the Content Posting API: you authorise the app
> through TikTok's login (user.info.basic, video.upload and video.publish), the app uploads the clip directly to
> your TikTok account, and with video.list it reads the views, likes and comments of your own TikTok videos.
> Nothing is uploaded until you press Post, tokens are stored encrypted on your PC, and the website itself has no
> login and stores nothing.

Keep the other Basic Info fields consistent with it:

| Field | Value |
| --- | --- |
| App name | `Stream VOD Manager` |
| App website / Website URL | `https://streamvodmanager.dazookrew.online/` |
| Privacy policy URL | `https://streamvodmanager.dazookrew.online/privacy` |
| Terms of service URL | `https://streamvodmanager.dazookrew.online/terms` |
| Support email | `support@dazookrew.online` |
| Additional details | `https://streamvodmanager.dazookrew.online/tiktok` — each scope, the posting flow, data handling, revocation |

The website says the same thing on its home page (hero, "What it does", "How it works") and on
`https://streamvodmanager.dazookrew.online/tiktok`.

## 4. Demo video

Record it with **`docs/demo-video.md`**. In short, the new video must:

- be a **full-screen, 16:9 (1920×1080) screen recording** of the whole display — not a cropped window;
- show the **browser maximised with the address bar visible**, the full URL
  `https://streamvodmanager.dazookrew.online/…` readable, and the tab favicon in view;
- walk through the **complete website**: Home (hero, features, how it works), TikTok integration, Privacy policy,
  Terms of service, Download, Support — each page scrolled, URL visible;
- then show the **real TikTok flow in the app**: Connect → TikTok consent screen (app name and permissions
  readable, uncut) → approve → caption and options → Post → upload progress → the published post → Refresh
  metrics → Disconnect / revoke → back to the website with the URL visible.

Upload it to YouTube as **Unlisted**, put the link into `website/tiktok.html` (replacing `REPLACE-WITH-DEMO-VIDEO`),
redeploy, and give the link in the resubmission note / Additional details.

---

## Before you press "Resubmit"

- [ ] `website/` with these changes is deployed and `https://streamvodmanager.dazookrew.online/terms` shows
      "1. Who we are" and Dazookrew.
- [ ] The site's favicon and header logo are the new icon (private window, hard refresh).
- [ ] Basic Info: App icon = `website/assets/icon.png`; App description = the text above; Terms URL and Privacy
      URL = the `streamvodmanager.dazookrew.online` links; Website URL = `https://streamvodmanager.dazookrew.online/`.
- [ ] Demo video uploaded (Unlisted) and linked from the website's TikTok page.
- [ ] Every page opens without a login, in English, over HTTPS.
