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

## Replace these placeholders before publishing

1. **Contact email** — `support@dazookrew.online` appears in the footer of every page, in `privacy.html`,
   `terms.html`, `tiktok.html` and `support.html`. Use a mailbox you actually monitor: platform reviewers do
   write to it.
2. **Download link** — `download.html` currently points at
   `https://github.com/REPLACE-WITH-YOUR-ACCOUNT/stream-vod-manager/releases/latest`. Point it at your release
   page, or put the installer in `website/downloads/` and link it relatively. GitHub Releases is the usual home
   for a ~235 MB installer (Vercel should not serve it).
3. **Version, size and SHA-256** on `download.html` when you cut a new build:
   `sha256sum "dist/Stream VOD Manager-0.1.0-setup.exe"`.
4. **Domain** — `robots.txt` and `sitemap.xml` reference `https://vodman.dazookrew.online`; change them if you
   host elsewhere.
5. **Demo video (required for the TikTok review)** — `tiktok.html` links to
   `https://youtu.be/REPLACE-WITH-DEMO-VIDEO` in the "Watch the demo" card. Record the flow with
   `docs/demo-video.md` (shot list, narration, prerequisites), upload it to YouTube as **Unlisted**, then replace
   that `href`. The same file shows the `<video>` snippet if you would rather host the MP4 next to the site.
6. **Governing law** in `terms.html` §12 — replace the generic wording with your jurisdiction if you have one.

## What to paste into the TikTok developer portal

After deploying at, say, `https://vodman.dazookrew.online`:

| Field | Value |
| --- | --- |
| App website / Website URL | `https://vodman.dazookrew.online/` |
| Description / use case | "Desktop tool that turns a streamer's own Twitch stream markers into short vertical clips and publishes them to the creator's own TikTok account, with per-post analytics." |
| Privacy policy URL | `https://vodman.dazookrew.online/privacy.html` |
| Terms of service URL | `https://vodman.dazookrew.online/terms.html` |
| Support email | the address you set in step 1 |
| Additional details / reviewer notes | link `https://vodman.dazookrew.online/tiktok.html` — it explains each scope, the posting flow and the data handling |

Reviewers should be able to open every page without an account, in English, on HTTPS. The site has no login,
no cookies and no tracking, which is exactly what the review checks for.

## Editing

Everything is hand-written HTML sharing `assets/style.css`. Colours and spacing are CSS variables at the top of
that file. To refresh the screenshots, run the app in mock mode and copy the PNGs from
`SVM_SHOT` output into `assets/` (keep the same file names).
