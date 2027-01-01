# Stream VOD Manager

[![CI](https://github.com/lasantos2/StreamVodManager/actions/workflows/ci.yml/badge.svg)](https://github.com/lasantos2/StreamVodManager/actions/workflows/ci.yml)

Turn the markers you drop during a Twitch stream into ready-to-post short clips — no manual scrubbing
through a four-hour VOD.

The app signs in with your Twitch account, lists your past broadcasts, pulls the **stream markers** you
placed while live, and cuts each marker into a clip straight from the VOD with `yt-dlp` + `ffmpeg`.
Every clip can also be rendered as a 9:16 vertical "shorts" version in the same pass.

- Twitch device-code login (no password, no client secret, token encrypted with Windows DPAPI)
- Past-broadcast list with search, lazy pagination and local cache
- Marker table with editable in/out points, ±1s/±5s nudges, and manual markers for VODs without any
- Sequential export queue with live progress, cancel and retry
- Landscape cut and/or 1080×1920 shorts (blurred background, centre crop or top crop)
- Multi-clip batches with per-clip window, title, description, tags and format — saved per marker
- **Archive** tab: keep whole broadcasts on YouTube before Twitch deletes them, with resumable download and upload
- Uses the VOD's own vertical feed when it has one (portrait stream, or a portrait picture pillarboxed in the frame)
- Everything runs locally: the download only fetches the seconds around each marker

---

## Requirements

- Windows 10/11 (x64)
- For development: Node 20+ (`node --version`); the packaged app does not need Node
- A free Twitch developer application (2 minutes, one time) — see below

`yt-dlp` and `ffmpeg` are downloaded automatically; you do not need to install them yourself.

## Quick start (development)

```bash
npm install
npm run fetch-tools     # downloads yt-dlp + ffmpeg into resources/bin
npm run dev
```

Then in the app: **Settings → Twitch account**, paste your Client ID, save, and click **Connect Twitch account**.

Useful scripts:

| Script | What it does |
| --- | --- |
| `npm run dev` | Electron + Vite with hot reload |
| `npm run build` | Bundles main, preload and renderer into `out/` |
| `npm run typecheck` | Strict TypeScript check of main, preload and renderer |
| `npm run fetch-tools` | Fetches `yt-dlp.exe`, `ffmpeg.exe`, `ffprobe.exe` into `resources/bin` |
| `npm run e2e-cut` | Headless pipeline test: downloads a real public VOD slice, cuts + renders it, probes the result |
| `npm run e2e-publish` | OAuth/PKCE/loopback, chunk plans, request bodies, multipart and composer-validation checks |
| `npm run e2e-batch` | Upload pacing/quota decisions, batch summaries, per-clip field inheritance, the CSV log |
| `npm run e2e-twitch` | Twitch payload handling: the nested Get Stream Markers envelope, duration and VOD-id parsing (fixtures) |
| `npm run e2e-adapters` | YouTube/TikTok/Instagram adapters against a stubbed `fetch`: URLs, headers, resume, polling, analytics parsing |
| `npm run dist` | Builds a Windows installer into `dist/` (run `fetch-tools` first); released builds come from Actions |

`npm run dist` bundles `resources/bin` into the installer (~350 MB of ffmpeg/ffprobe/yt-dlp) so the app
works offline on first run. If you prefer a small installer, empty `resources/bin` before building —
the app then offers **Settings → Tools → Download tools** on first launch.

## Create your Twitch application (once)

1. Open <https://dev.twitch.tv/console/apps> and click **Register Your Application**.
2. Name: anything (e.g. `Stream VOD Manager`). OAuth Redirect URL: `http://localhost`.
   Category: **Application Integration**.
3. Create it, then click **Manage** and copy the **Client ID**.
4. In the app: **Settings → Twitch Client ID**, paste, **Save**, then **Connect Twitch account**.

The client secret is **not** used or needed — the app uses Twitch's
[device code flow](https://dev.twitch.tv/docs/authentication/getting-tokens-oauth/#device-code-grant-flow),
so nothing secret is stored in the app or in the repository.

The only permission requested is `user:read:broadcast`, which is what Twitch requires to read markers.

## How markers work (worth knowing)

Twitch markers are created while you are live (Stream Deck, the Twitch dashboard's "Add marker", or the
stream marker hotkey) and belong to that broadcast. Things that follow from that:

- The API can only return markers for **your own** broadcasts while you are signed in.
- Markers live and die with the VOD: past broadcasts disappear after 14 days (60 for Partners), and the
  markers go with them. Export the clips you care about early.
- If a VOD has no markers, use **Add a marker manually** under the marker list — it works exactly like a
  Twitch marker for clipping purposes, and it is the only option for other people's VODs added by link.

## Using the app

1. **Broadcasts** – pick a past broadcast on the left (or **+ VOD** to add any public Twitch VOD by link).
2. Set the clip window for each marker: the default is the **30 seconds before the marker** — a marker usually
   means "the moment that just happened" — so each marker becomes a 30 s clip that ends at it. Raise the tail in
   Settings if you want the reaction too, or edit in/out per marker (`83`, `1:23` and `1:01:23` all work) and nudge
   by 1s/5s. Untick markers you don't want.
3. Leave **Also render 9:16 shorts** on if you want the vertical version next to the source cut.
   If the VOD already contains a vertical picture (you streamed upright, or a portrait feed sits between
   black bars), the shorts version is cut from that picture — the queue tags it `9:16 native`.
4. **Export** – jobs run through the queue; each one downloads only the marked range, cuts it, optionally
   renders the shorts version, then writes the MP4s to your clips folder.
5. **Queue** – watch progress, cancel a job, retry a failure, or open/reveal the finished files.

Output files use the template in **Settings → Output**, default
`{channel}_{date}_{start}_{desc}.mp4`, with `_shorts` appended for the 9:16 render.

## Publishing to YouTube Shorts, TikTok and Instagram Reels

The **Publish** tab publishes a **batch** of clips from one broadcast:

1. **Where to post** — the platforms for this batch. Only accounts you have actually connected can be switched
   on, and a platform that is switched off gets no job at all. Setting up **just YouTube** therefore means every
   clip is published to YouTube only, with nothing else to configure.
2. **Clips of a broadcast** — pick a past broadcast; every stream marker becomes one selectable clip (a marker
   means “the last 30 s were interesting”, so the clip ends at the marker). Tick the ones you want, or add a
   finished file with **Choose a file…**. Expand any clip to give it its **own** in/out points, title, description,
   tags and format; those edits are **saved per broadcast + marker**, so they survive switching clips, switching
   broadcasts and restarting the app.
3. **Defaults** — one caption, one YouTube title and one tag list for the whole batch; each platform’s options
   (YouTube visibility / made for kids, TikTok privacy / comments / duets / stitches / cover frame, Instagram
   share-to-feed) live with its card in step 1. A clip that has its own value ignores the default for that field.
   **Name several clips at once** fills a common title plus a suffix template — tokens `{n}` (1, 2, 3…), `{time}`
   (marker timecode), `{desc}` (marker text) and free text — with a preview before applying it to the selection.
4. **Per clip overrides** — expand any clip and flip *caption*, *title* and/or *tags* to **Custom**; that field
   then belongs to that clip only, everything else keeps following the defaults. Overridden fields are tagged
   `title custom` in the row.
5. **Publish** — each clip is exported once (9:16, via the clip queue) and uploaded to each selected platform.
   Uploads inside a batch never overlap, but nothing is capped or deliberately slowed down: if a platform
   answers with a quota error the queue pauses that platform and continues after the reset.
6. **Batches & log** — one card per batch with `published / failed / waiting` counts, a per-upload log (clip,
   variant, title,
   title, platform, status, tries, post link, error), **Verify**, **Export CSV**, **Retry failed** and
   **Cancel waiting**. A clip counts as published when the platform returned a post id; *Verify* re-queries the
   platform for every id in the batch and marks each one confirmed or missing.

![Where to post — pick the platforms for the batch](website/assets/screenshot-publish.png)

### Shorts or full videos

Each clip chooses what it becomes:

| Format | What is exported | Notes |
| --- | --- | --- |
| **Shorts 9:16** (default) | the vertical render | one upload per platform |
| **Full video** | the landscape cut straight from the VOD, at source resolution | a normal YouTube/TikTok video; **Instagram only accepts 9:16**, so a full-only clip blocks the batch until you switch it to Shorts/Both or turn Instagram off |
| **Both** | one export that produces the vertical render *and* the landscape cut | two uploads per platform (Instagram gets the short only) |

The clip window is what decides the length: widen the in/out points of a clip (fields or ±1 s/±5 s nudges) and a
“full video” can be a several-minute segment around the marker instead of a short.

Accounts are connected once in **Settings → Publishing accounts**. Each platform needs its own developer
app; the app shows copyable redirect URIs and step-by-step instructions inside each card.

| Platform | What you create | Redirect URI to register | Things to know |
| --- | --- | --- | --- |
| YouTube | Google Cloud project → enable *YouTube Data API v3* + *YouTube Analytics API* → OAuth client of type **Desktop** | any loopback port (Google exempts `127.0.0.1`) | unverified projects can only upload **private** videos; ~6 uploads/day on the default quota; analytics lag 1–2 days |
| TikTok | app on TikTok for Developers with Login Kit + Content Posting API + Display API | `http://127.0.0.1:51235/callback` | direct posting needs TikTok's **audit**; until then posts go to your inbox privately and analytics only cover videos the app created |
| Instagram | Meta app with **Instagram API with Instagram Login**, on a professional account | **must be HTTPS** — see the Instagram section below | Instagram downloads the video from a **public HTTPS URL** — the app uploads the clip to catbox.moe for that (opt-in in Settings, or paste your own link per post) |

### Rate limits and quotas

The app sets **no daily cap and no spacing**: a batch uploads as fast as the platforms accept it. The
only thing that stops the queue is a platform's own answer.

- A quota or rate-limit error (`quotaExceeded`, `429`, `rate_limit`, `spam_risk`, Meta's `(#4)`) fails
  that one upload with the platform's message and pauses the platform until the next local midnight.
  The rest of the batch then continues by itself; queue state survives restarts.
- YouTube's default quota is the limit you are most likely to meet: 10,000 units a day, and one
  `videos.insert` costs 1,600, so roughly 6 uploads. Ask YouTube for a quota increase if you need more.
- Nothing is retried in a tight loop and no upload is started for a platform that is paused, so a batch
  never hammers a platform that has just said no.

Login uses the loopback technique: the app opens your browser, catches the redirect on `127.0.0.1`, and
stores the token encrypted with DPAPI next to your settings. If the browser cannot reach the local
callback (a busy port, for example), copy the URL from the address bar and paste it into the connect
panel — the app accepts that too.

**Privacy note:** catbox.moe is a free public file host. Nothing is uploaded there unless you turn it on
for Instagram, the link is only used to let Instagram fetch that one clip, and the app never sends
YouTube or TikTok uploads through it.

### Instagram (Meta) setup — the HTTPS redirect URI

Meta will not accept `http://127.0.0.1:…` as a redirect URI for the Instagram login, so the app has two
ways to receive the callback. Both end up in **Settings → Publishing accounts → Instagram → OAuth redirect
URI**, and the same string must be registered in the Meta app (**Instagram → API setup with Instagram
login → Business login settings → Valid OAuth Redirect URIs**).

**A. Tunnel to this PC** (nothing to host, but the URL changes per run)

```bash
# cloudflared: no account needed for quick tunnels
cloudflared tunnel --url http://127.0.0.1:51236
# prints e.g. https://tidy-otter-abc.trycloudflare.com
```

Register `https://tidy-otter-abc.trycloudflare.com/callback` in Meta and paste the same URL into the
app's OAuth redirect URI field. Leave the tunnel running while you click **Connect**. Meta keeps a list
of redirect URIs, so you can add the new one each session (or use a named Cloudflare tunnel with your own
domain to keep it stable).

**B. Hosted callback page** (stable URL, one-time setup)

Publish [`docs/oauth-callback.html`](docs/oauth-callback.html) anywhere that serves HTTPS — GitHub Pages,
Cloudflare Pages, Netlify, Vercel, or your own server — and use that URL, e.g.
`https://your-site.example/oauth-callback.html`. The page hands `?code=…&state=…` straight to the app
through the `streamvodmanager://` protocol, and shows the link to copy if the browser blocks the hand-off
(use the “If the browser could not reach the app” field in the connect panel).

**Which field is which in the Meta dashboard**

| Meta field | What to put there |
| --- | --- |
| Valid OAuth Redirect URIs | The tunnel or hosted-page URL from above — exactly the same string as in the app, including the trailing `/callback` or `/oauth-callback.html` |
| Deauthorize callback URL (optional) | The same hosted page is fine: a plain visit just explains what it is and returns 200 |
| Data deletion request URL (optional) | Only needed for App Review / a Live app. A static page cannot answer Meta's signed request, so leave it empty while you are testing with your own account |
| Instagram testers (App roles → Roles) | Not a URL: while the app is in Development mode, add your Instagram account as an **Instagram tester** and accept the invite in Instagram (Settings → Apps and websites → Tester invites), otherwise Meta answers *“The user isn’t a tester”* |

The same “OAuth redirect URI” field exists for YouTube and TikTok. You normally leave those empty — the
app's local listener handles them — but they are there if a provider ever requires HTTPS too.

### The webhook step (optional)

Meta's wizard ends with **Configure webhooks**: a *Callback URL* and a *Verify token*. Neither is needed for
publishing or analytics — webhooks only push event notifications (comments, mentions) — so you can skip that
step and leave it unsubscribed. If you want it green, the two fields mean:

| Field | Value |
| --- | --- |
| Callback URL | `https://<your-tunnel>/webhook` — a **public HTTPS URL** that answers Meta's `hub.challenge` |
| Verify token | Any secret *you invent* (e.g. `svm-7f3a91c2`) — Meta echoes it back and the endpoint compares it |

The two are easy to swap, and nothing on `http://127.0.0.1:51236` is reachable for Meta — that is what the
“couldn’t be validated” error means. The app can answer it for you:
**Settings → Publishing accounts → Instagram → Optional: Meta endpoint**

1. Paste your tunnel’s base URL (`https://your-tunnel.trycloudflare.com`, no path — a bare host gets `/callback` added automatically). The tunnel must point at
   `127.0.0.1:51236`, e.g. `cloudflared tunnel --url http://127.0.0.1:51236`.
2. Click **Generate** for a verify token, then **Start endpoint**.
3. In Meta: Callback URL = the `…/webhook` URL the panel shows, Verify token = the generated token, then
   **Verify and save**. The panel shows both URLs with copy buttons.

The same endpoint receives the login redirect at `…/callback` (Instagram) and `…/callback/tiktok`, so once a
base URL is set the app uses those automatically (unless you typed a different URI). Webhook POSTs are only
accepted when the `X-Hub-Signature-256` header matches your Instagram app secret; events are logged and shown
as toasts, but the app does not act on them yet.

### One stable domain for every callback (recommended)

Quick tunnels change hostname on every restart, so the redirect URIs in Meta/TikTok/Google would need
re-registering each session. If you own a domain you can point it at the app once — for example
`vodman.dazookrew.online`:

1. **Move the domain’s DNS to Cloudflare** (the free plan is enough): cloudflare.com → *Add a site* →
   `dazookrew.online` → Cloudflare shows two nameservers → at Porkbun open the domain → *Details* →
   *Authoritative Nameservers* and replace them with those two. Cloudflare imports the existing records.
2. **Create a named tunnel** (once):
   ```bash
   cloudflared tunnel login
   cloudflared tunnel create vodman
   cloudflared tunnel route dns vodman vodman.dazookrew.online
   cloudflared tunnel run --url http://127.0.0.1:51236 vodman
   ```
3. **In the app**: Settings → Publishing accounts → Instagram → *Optional: public endpoint* → set the
   public base URL to `https://vodman.dazookrew.online`, click **Generate** once for the verify token, then
   **Start endpoint**. With a base URL saved it also starts by itself at launch.
4. **Register the URLs the panel shows** (each has a copy button):

| Provider | URL to register |
| --- | --- |
| Instagram (both login methods) | `https://vodman.dazookrew.online/callback` |
| TikTok | `https://vodman.dazookrew.online/callback/tiktok` |
| Meta webhook (optional) | `https://vodman.dazookrew.online/webhook` |
| YouTube | `https://vodman.dazookrew.online/callback/youtube` — only for a **Web application** OAuth client; Google **Desktop** clients accept loopback only, which is what the app uses by default |

The tunnel has to be running while you connect an account, but the URIs never change again. To keep it
available without a terminal, install it as a service: `cloudflared service install` (after `tunnel login`).

### TikTok: sandbox vs production

- **Sandbox credentials are separate.** A sandbox app has its own Client key and Client secret — paste the
  **sandbox** values (TikTok for Developers → your app → Sandbox) into Settings, not the production ones.
- **The sandbox only accepts loopback redirects:** `http://127.0.0.1:<port>/callback` or
  `http://localhost:<port>/callback`. Leave the app's TikTok **OAuth redirect URI** empty — it then sends
  `http://127.0.0.1:51235/callback`. Register exactly that string in Login Kit. (A public base URL no longer
  changes the TikTok redirect; it is only used for Instagram.)
- **Add testers:** the TikTok accounts you log in with must be listed as sandbox testers.
- **Production** apps need an HTTPS redirect — paste e.g. `https://your-domain/callback/tiktok` (served by
  the public endpoint) into the TikTok field — and TikTok's Content Posting API audit before posts can be
  public.

Sandbox errors worth knowing: *“Redirect Uri host should be {localhost}:{port} or {127.0.0.1}:{port}”* means
the URI in the portal is not a loopback one; *“invalid redirect URI”* means the app and the portal disagree
by a character. The app echoes the URI it sent in the error message.

**Two ways Meta lets an app log in to Instagram** — the app supports both; pick one in
Settings → Instagram → *Login method*:

| Method | Developer app you create | What you paste into the app |
| --- | --- | --- |
| **Instagram login** | product “Instagram API with **Instagram login**” | Instagram App ID + Instagram App secret |
| **Facebook Login for Business** (Page-linked, “Instagram API (Unified Login)”) | “Facebook Login for Business” with a configuration whose assets include the Instagram account (`config_id=…` appears in the Login URL Meta shows you) | Facebook App ID + Facebook App secret + the login **configuration ID** |

In the Facebook-login mode the app opens `facebook.com/dialog/oauth?client_id=…&config_id=…`, exchanges the
code at `graph.facebook.com` and upgrades it to a 60-day token. It then looks for the Instagram account in
three places, in order:

1. the **Instagram graph** (`graph.instagram.com/me`) — configurations marked *Instagram Login Compatible*
   hand back a token that works there, so no Facebook Page is needed;
2. your **Facebook Pages** (`/me/accounts?fields=instagram_business_account`);
3. your **Business portfolios** (`/me/businesses` → `/{id}/instagram_accounts`).

Whichever answers first also decides which Graph host is used for publishing and insights. If none of them
does, the error lists what each route returned — that usually means the Instagram account is not a
professional account, is not linked to a Page/portfolio, or the login configuration does not include it, and
switching *Login method* to **Instagram login** is the cleaner path.

**Common Meta errors**

| Error | Fix |
| --- | --- |
| *The callback URL or verify token couldn’t be validated* (webhook step) | The two fields are usually swapped: **Callback URL** = your public HTTPS URL ending in `/webhook`, **Verify token** = a secret string you invent. Something must answer that URL with Meta’s `hub.challenge` — the app’s optional endpoint does (below), or skip the whole step since webhooks are not needed for publishing |
| *The request is invalid because the app is configured as a desktop app* | Meta refuses a browser login for an app it treats as desktop/native. App settings → Basic: add a **Website** platform with your tunnel host as the site URL. Facebook Login for Business → Settings: turn on **Client OAuth login** and **Web OAuth login**, and list `https://<your-tunnel>/callback` under the valid OAuth redirect URIs. Then click Connect again |
| *No Instagram account could be found behind this login* (with `graph.instagram.com/me: [190] Cannot parse access token` and `/me/accounts returned 0 page(s)`) | That is a Facebook token and your Facebook user has **no Pages** — a Facebook Login configuration can only reach an Instagram account through a Page. Either link the Instagram account to a Facebook Page and add that Page to the configuration, or switch *Login method* to **Instagram login**, which needs no Page. `/me/businesses: [100] Missing Permission` simply means `business_management` is not granted, so the portfolio route is unavailable |
| *The request is invalid because the app is configured as a desktop app* while pasting a code | Same cause as above — the code is fine, the token exchange is what Meta rejects. Fix the app platform, then run the login again; a used code cannot be re-exchanged |
| TikTok: *Redirect Uri host should be {localhost}:{port} or {127.0.0.1}:{port}* | TikTok’s sandbox only accepts loopback redirects. Clear the app’s TikTok OAuth redirect URI so it sends http://127.0.0.1:51235/callback, and register that same string in the sandbox Login Kit |
| TikTok sandbox: *Enter a valid redirect uri (localhost is not supported)* | TikTok’s portal rejects the “localhost” spelling even though its docs mention it — use the IP form `http://127.0.0.1:51235/callback` in the sandbox field (the app sends exactly that, and also answers on `localhost` if you ever register that form) |
| *URL blocked: redirect URI is not whitelisted* | The URI in the dashboard and the one in Settings differ — compare them character by character (scheme, host, port, path, trailing slash) |
| *Invalid Request: Request parameters are invalid: Invalid platform app* | The client id is not an **Instagram app id**. Use Instagram → API setup with Instagram login → Business login settings → Instagram App ID / App Secret. The Facebook App ID (App settings → Basic), the Instagram business account id (`178414…`) and any non-numeric value all fail this way. Also make sure the app actually has the “Instagram API with Instagram login” use case added — the app now rejects these shapes before it even opens the browser and tells you which one it looks like |
| *Invalid platform app* appears only *after* you log in | The id is an Instagram app id but the app has the wrong product/use case: recreate or reconfigure the app with “Instagram API with Instagram login”, or switch *Login method* to **Facebook Login for Business** if your app uses a `config_id` login configuration |
| *Invalid platform app* / *App not active* | The app is in Development mode and the Instagram account is not an admin/developer/tester of the app |
| *The user isn’t a tester* | Add and accept the Instagram tester role as described above |
| Callback page opens but the app does not | Windows may ask which app to use for `streamvodmanager://` — pick Stream VOD Manager once; otherwise copy the link the page shows into the connect panel |

**Verify your setup** before posting for real: Settings → Publishing accounts → **Test connection** (itcalls the profile endpoint), then post one clip as **private/unlisted**. If something is wrong, the
platform's message is shown in the job row and as a toast.

## Archiving whole broadcasts to YouTube

Twitch only keeps VODs for a limited time. The **Archive** tab saves the full stream to your YouTube
channel so the broadcast survives — no re-recording, no manual export.

1. Open **Archive** (or press **Archive to YouTube** on a broadcast in the Broadcasts tab).
2. Pick the broadcast, check the title, description, tags and visibility.
3. **Archive this broadcast.** The app downloads the whole VOD, uploads it, and only then deletes the
   local copy.

- **Metadata is filled in for you**: title = stream title + date, description with channel, stream
  date, duration and the original Twitch link, tags from the stream. Everything stays editable.
- **Public by default**; switch to unlisted or private per broadcast.
- **Delete after upload**: the download is removed once YouTube confirms the video and its id. Turn
  *Keep the downloaded file* on to keep the MP4 in the archive folder instead.
- **Resumable**: an interrupted download continues from the `.part` file (`yt-dlp --continue`), and an
  interrupted upload continues from the byte YouTube already accepted. Retry after a failure, a crash
  or a closed app picks up where it stopped.
- **No cap of its own**: archives queue behind nothing and upload straight away; if YouTube answers with
  a quota error the archive pauses until local midnight and starts again on its own.
- **Check it is still there** asks YouTube for the video and records the answer next to the job.

Broadcasts longer than 12 hours are refused — that is YouTube's own limit. The archive folder lives in
**Settings → Output → Archive folder** (default next to your clips, one subfolder per VOD).

---

## Settings reference

| Setting | Meaning |
| --- | --- |
| Twitch Client ID | From your Twitch app; required for login |
| Tools / yt-dlp, ffmpeg | Auto-detected from `resources/bin`, `%APPDATA%\Stream VOD Manager\bin`, or `PATH`. **Choose…** to point at your own copies, **Download tools** to fetch them |
| Clips folder | Where finished MP4s go (default `%USERPROFILE%\Videos\Stream VOD Manager`) |
| Archive folder | Where a full broadcast is downloaded while it uploads, then deleted (one folder per VOD) |
| File name template | Tokens: `{channel} {date} {start} {desc} {vodid} {marker} {title}` |
| Lead-in / tail | Default clip window around each marker: 30 s before it, 0 s after, so a marker becomes a 30 s clip ending at the marker. Raise the tail to include the reaction after it |
| Download quality | `best`, `1080p max` or `720p max` (lower is much faster) |
| 9:16 framing | `blur` (full frame, blurred bars), `crop` (centre), `top` (keeps HUD/game UI) |
| Use the VOD's own vertical feed | When the VOD already carries a vertical picture — a portrait stream, or a portrait feed with black bars left and right — the shorts version is taken from that picture instead of being reframed. Detection looks for black bars (a blurred pillarbox falls back to the framing mode above) |
| Clips rendered at once | 1–4 parallel jobs |
| Exact cuts | Off = keyframe copy (fast, can be ~1s off). On = frame-accurate re-encode |
| Instagram hosting | Auto-upload to catbox.moe (plus the consent toggle) or “I paste a public link” |
| Keep the landscape file | Off = the shorts render replaces the source cut |
| Cookies file | Optional `cookies.txt` for subscriber-only/restricted VODs |

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| “Add your Twitch Client ID in Settings first” | Paste the Client ID from <https://dev.twitch.tv/console/apps> |
| Login says the code expired / access denied | Click **Connect** again; approve the code within ~15 minutes |
| “Twitch only exposes markers of your own broadcasts” | That VOD belongs to another channel — add markers manually |
| Markers list is empty | The stream had no markers, or the markers were older than the VOD retention |
| Clip fails with “subscriber-only, private or deleted” | Set a cookies file in Settings, or the VOD has expired |
| ffmpeg/yt-dlp missing | Settings → Tools → **Download tools** (writes to `%APPDATA%\Stream VOD Manager\bin`) |
| Cuts are a second off | Enable **Exact cuts** in Settings |
| Download is slow | Set quality to 720p; the app only downloads the marked range, but Twitch throttles some regions |

## Project layout

```
src/core/      electron-free pipeline: yt-dlp downloader, ffmpeg exporter, filenames, tool bootstrap
src/main/      Electron main: Twitch auth + Helix client, job queue, settings store, IPC
src/main/publish/  YouTube / TikTok / Instagram adapters, account manager, publish queue
               (devHarness.ts is a dev-only screenshot/selftest driver)
src/preload/   typed contextBridge API (no Node in the renderer)
src/renderer/  React UI (broadcasts, marker editor, queue, settings)
scripts/       fetch-tools.mjs, e2e-cut.mts (headless pipeline test)
```

The pipeline modules are deliberately free of Electron imports, so `npm run e2e-cut` can run them under
plain Node (type stripping) and prove the whole download → cut → 9:16 → probe path works without a login.

### Unattended UI / end-to-end checks

The main process has a dev-only harness (inactive in packaged builds). From Git Bash, after `npm run build`:

```bash
# Screenshots of every view with fake data, then quit
SVM_MOCK=1 SVM_SHOT=C:/tmp/shots ./node_modules/electron/dist/electron.exe .

# Drive the real UI against a public VOD: add it by link, add a marker,
# export it, wait for the job to finish, screenshot the queue
SVM_USER_DATA=C:/tmp/svm-profile SVM_SELFTEST=https://www.twitch.tv/videos/<id> \
  SVM_SHOT=C:/tmp/shots ./node_modules/electron/dist/electron.exe .
```

PowerShell equivalent: `$env:SVM_MOCK=1; $env:SVM_SHOT='C:/tmp/shots'; ./node_modules/electron/dist/electron.exe .`

`SVM_ARCHIVE=1 SVM_ONLY_ARCHIVE=1` runs just the Archive pass: pick a broadcast, archive it with the
mock downloader, and screenshot the form, the progress card and the finished job.

`SVM_UPDATE=1` runs the update pass at the end (check → chip → download → ready, never the restart),
and `SVM_UPDATE=1 SVM_UPDATE_ONLY=1` runs only that. With `SVM_MOCK=1` the mock feed offers 0.2.1. Add
`SVM_UPDATE_FEED=http://127.0.0.1:<port>` (dev runs only) to point the real updater at any static folder
that holds a `latest.yml` and an installer — electron-updater writes `dev-app-update.yml` for that run.

`SVM_MOCK_AUTH=off` renders the signed-out screens, and `SVM_USER_DATA` points the app at a throwaway
profile so your real settings stay untouched.

## Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request, on **Ubuntu and Windows** with Node 24:

| Step | What it proves |
| --- | --- |
| `npm ci` | the lockfile installs cleanly |
| `npm run typecheck` | both TypeScript projects compile |
| `npm run build` | main, preload and renderer bundle |
| `npm run e2e-twitch` / `e2e-publish` / `e2e-adapters` / `e2e-batch` / `e2e-archive` / `e2e-update` | the logic suites — no network, no ffmpeg, no login (500 checks) |

Electron's ~100 MB binary download is skipped (`ELECTRON_SKIP_BINARY_DOWNLOAD=1`) because the checks never
launch the app.

The real clip pipeline needs the network, so it is a manual run: **Actions → CI → Run workflow** with
*network-checks* ticked. That job downloads yt-dlp and ffmpeg, cuts a 20 s slice of a public Twitch VOD,
renders the 9:16 version, probes both files and uploads the frames as an artifact.

### Releases

`.github/workflows/release.yml` turns a green **main** into a download. It calls the same CI workflow
first, so nothing is published unless every check passes, and then on `windows-latest` it:

1. installs dependencies and fetches the yt-dlp/ffmpeg the installer bundles,
2. reads the version from `package.json` and builds `StreamVodManager-<version>-setup.exe` with
   electron-builder (`--publish never`),
3. writes `SHA256SUMS.txt` and release notes (version, size, SHA-256, commit, run link),
4. keeps the files as a workflow artifact and creates or updates the GitHub release tagged
   `v<version>` — installer, `.blockmap`, `latest.yml` and `SHA256SUMS.txt`.

Push to `main` to release. Bump `version` in `package.json` first if you want a new tag; re-running with
the same version replaces that release's files. **Actions → Release → Run workflow** builds the same
installer on demand — tick *dry-run* to get only the artifact, without touching the releases page.
The download button on the website points at `/releases/latest`, so it always serves the newest one.

### Updates

An installed app updates itself from those releases (`electron-updater`, fed by `latest.yml`):

- **On start** — 8 seconds after the window opens, a quiet check asks GitHub for the latest release.
  Nothing is shown when it is up to date, and a failed check is silent (the state stays in Settings).
- **When there is a newer version** — a chip appears in the top bar (**Update v0.3.0**) and a toast
  says so once. Click the chip, or **Settings → About & updates → Download update**, to fetch it with
  progress (**Downloading 42%**), then **Restart to update** quits, installs and reopens the app.
  A downloaded update also installs when you close the app normally. Nothing is downloaded or
  restarted without that click.
- **Settings → About & updates** shows the running version, the status line (up to date and when it
  last checked, update available, downloading, ready, or the error in plain words), **Check for
  updates**, **Skip this version** and the **Check for updates when the app starts** toggle.
- **Skip this version** remembers that version: the chip and toast stay quiet until a newer release
  appears. A manual **Check for updates** clears the skip.
- Only stable releases are offered, and never a downgrade.

0.2.0 is the first build that can update itself — install it once by hand from the releases page;
every later release arrives through the chip. The installer is not code-signed, so that first manual
install still shows the SmartScreen warning.

## Website (for app review and downloads)

The site is live at **https://streamvodmanager.dazookrew.online/** (Vercel). It is operated by Dazookrew,
the name the Terms of Service use for "we", "us" and "our". `website/` is a self-contained static site — no
build step, no framework — with the pages platforms review ask for:

| Page | What it is for |
| --- | --- |
| `index.html` | Landing page: what the app does, how it works, screenshots |
| `tiktok.html` | The TikTok integration in detail: each scope and why, the posting flow, where data lives, how to revoke |
| `download.html` | Download button, version, size, SHA-256, requirements and install steps |
| `privacy.html` / `terms.html` | The policy pages TikTok and Meta both require URLs for |
| `support.html` | FAQ (Twitch client id, sandbox quirks, Instagram hosting, deleting data) and contact |

```bash
python -m http.server 8080 --directory website   # preview at http://localhost:8080
npx vercel --prod website                        # deploy; vercel.json is included
```

The TikTok review also needs a demo video: the recording kit (shot list, narration, prerequisites, upload steps)
is in `docs/demo-video.md`, and its link goes into `website/tiktok.html`.

Read `website/README.md` before publishing: it lists the placeholders to replace (support email, the download
URL — put the installer on GitHub Releases rather than Vercel — the version/size/SHA-256, and the domain in
`robots.txt`/`sitemap.xml`) and maps each TikTok developer-portal field to the page to paste into it.

## Licensing

The app itself is your own project. The tools it runs are separate programs:

- [yt-dlp](https://github.com/yt-dlp/yt-dlp) — Unlicense
- [ffmpeg](https://ffmpeg.org) — GPL builds from
  [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds) (fallback: gyan.dev); distribute it
  together with its source link

## Not in this version

Kick (no official public API and no marker system), live-stream clipping, in-app clip previews,
chat-based highlight detection, burned-in captions, automatic subject tracking, scheduled posting,
multiple accounts per platform, and Stories/carousels. The Twitch integration lives in
`src/main/twitch/`, so a second video platform can be added beside it.
