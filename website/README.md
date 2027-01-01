# Stream VOD Manager — website

A plain static site (no build step, no framework, no third-party requests) that describes what the app is and
does. It exists so the app has a real homepage, an app-reviewable TikTok integration page, and the policy pages
platforms require.

## Pages

| File | Purpose |
| --- | --- |
| `index.html` | Landing page: what the app does, how it works, screenshots, links |
| `tiktok.html` | The TikTok integration in detail — permissions, posting flow, data handling, revocation. This is the page to give a reviewer |
| `download.html` | Download button, version, size, SHA-256, requirements, install steps |
| `privacy.html` | Privacy policy (local-first, tokens encrypted, third-party platforms) |
| `terms.html` | Terms of service |
| `support.html` | FAQ and contact |
| `assets/` | Stylesheet, app icon and app screenshots |

`robots.txt`, `sitemap.xml` and `vercel.json` are included for hosting. The site works from `file://` as well —
every link is relative.

## Preview locally

```bash
# any static server works; this one needs no install
python -m http.server 8080 --directory website
# then open http://localhost:8080
```

## Deploy

**Vercel** (what this folder is set up for):

```bash
npx vercel --prod website      # or: drag the folder onto vercel.com/new
```

`vercel.json` turns on clean URLs and adds a few security headers. There is no build step, so no framework
preset is needed.

Any other static host works the same way: Netlify drop, GitHub Pages, Cloudflare Pages, or a normal web
server. Just serve this folder as the document root.

## Live site

The site is deployed at **https://streamvodmanager.dazookrew.online/** (Vercel). `robots.txt`, `sitemap.xml`
and the policy pages name that URL; change them together if you ever move it. The separate host
`vodman.dazookrew.online` used in the app's optional callback-endpoint docs is a different thing (the OAuth
tunnel), not this website.

## Still to fill in

1. **Contact email** — `support@dazookrew.online` appears in the footer of every page, in `privacy.html`,
   `terms.html`, `tiktok.html` and `support.html`. Use a mailbox you actually monitor: platform reviewers do
   write to it.
2. **Version and size** on `download.html` when you cut a new build. The download button points at
   `/releases/latest` and the checksum link at that release's `SHA256SUMS.txt`, so neither needs editing; only the
   `Version 0.x.y` heading, the installer name and the size text do.
3. **Demo video (required for the TikTok review)** — `tiktok.html` links to
   `https://youtu.be/REPLACE-WITH-DEMO-VIDEO` in the "Watch the demo" card. Record the flow with
   `docs/demo-video.md` (shot list, narration, prerequisites), upload it to YouTube as **Unlisted**, then replace
   that `href`. The same file shows the `<video>` snippet if you would rather host the MP4 next to the site.
4. **Governing law** in `terms.html` §12 — it names Dazookrew as the operator; add the jurisdiction if you have
   one.

## The app icon

One file is the icon everywhere: **`website/assets/icon.png`** (1024×1024 PNG, white tile with black markers and
a play triangle). The exact same bytes are `build/icon.png`, which electron-builder turns into the Windows exe
and installer icon, and every page uses it as the favicon and the header/footer logo. Upload that same file as
the **App icon** in the TikTok developer portal's Basic Info so Basic Info, the website and the browser tab all
show one icon. If the icon ever changes, change it in both places (`build/icon.png` and `website/assets/icon.png`)
and bump the version.

## What to paste into the TikTok developer portal

The site is live at `https://streamvodmanager.dazookrew.online/` (Vercel's clean URLs mean `/terms` and
`/privacy` work as well as the `.html` paths):

| Field | Value |
| --- | --- |
| App name | `Stream VOD Manager` |
| App icon | the file `website/assets/icon.png` (same as `build/icon.png` and the favicon) |
| App website / Website URL | `https://streamvodmanager.dazookrew.online/` |
| Privacy policy URL | `https://streamvodmanager.dazookrew.online/privacy` |
| Terms of service URL | `https://streamvodmanager.dazookrew.online/terms` |
| Support email | `support@dazookrew.online` |
| Additional details / reviewer notes | `https://streamvodmanager.dazookrew.online/tiktok` — explains each scope, the posting flow and the data handling |

**App description** (paste as-is; it says what the app and the website are and how the TikTok part works):

> Stream VOD Manager is a Windows desktop app, with an information website at
> https://streamvodmanager.dazookrew.online, for Twitch streamers who mark highlights while they are live. How it
> works: you sign in with your own Twitch account, and the app lists your past broadcasts and the stream markers
> on them. It downloads only the seconds around a marker and cuts each one into a short clip on your own PC
> using yt-dlp and ffmpeg, optionally rendering a 9:16 version. From the app you can publish a finished clip to
> platforms you have connected with your own accounts. For TikTok it uses the Content Posting API: you authorise
> the app through TikTok's login (user.info.basic, video.upload and video.publish), the app uploads the clip
> directly to your TikTok account, and with video.list it reads the views, likes and comments of your own
> TikTok videos. Nothing is uploaded until you press Post, tokens are stored encrypted on your PC, and the
> website itself has no login and stores nothing.

Reviewers should be able to open every page without an account, in English, on HTTPS. The site has no login,
no cookies and no tracking, which is exactly what the review checks for.

## Editing

Everything is hand-written HTML sharing `assets/style.css`. Colours and spacing are CSS variables at the top of
that file. To refresh the screenshots, run the app in mock mode and copy the PNGs from
`SVM_SHOT` output into `assets/` (keep the same file names).
