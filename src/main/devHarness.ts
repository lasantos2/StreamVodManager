/**
 * Developer harness, inactive in packaged builds. Two modes:
 *
 *   SVM_MOCK=1 SVM_SHOT=<folder>       drive the mock UI and write screenshots
 *   SVM_SELFTEST=<twitch vod url>      drive the real UI end to end (add VOD by link,
 *                                      add a marker, export, wait for the job to finish)
 *
 * Both quit the app when done, so they can run unattended in CI or a terminal.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { app } from 'electron'
import type { Store } from './store'

interface HarnessDeps {
  store: Store
  /** Where selftest clips should be written (kept out of the user's Videos folder). */
  workDir: string
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export async function attachHarness(win: BrowserWindow, deps: HarnessDeps): Promise<void> {
  const folder = process.env.SVM_SHOT
  const vodUrl = process.env.SVM_SELFTEST

  win.webContents.on('console-message', (event) => {
    if (event.level === 'error') console.log(`[renderer:error] ${event.message}`)
  })

  const run = (expression: string): Promise<unknown> => win.webContents.executeJavaScript(expression)

  const waitFor = async (expression: string, timeoutMs = 60_000): Promise<boolean> => {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
      try {
        if (await run(`Boolean(${expression})`)) return true
      } catch {
        /* page still loading */
      }
      await sleep(250)
    }
    return false
  }

  const clickText = async (text: string): Promise<boolean> => {
    const found = await waitFor(
      `[...document.querySelectorAll('button')].some((b) => b.textContent?.includes(${JSON.stringify(text)}))`,
      15_000
    )
    if (!found) return false
    await run(
      `[...document.querySelectorAll('button')].find((b) => b.textContent?.includes(${JSON.stringify(text)}))?.click()`
    )
    return true
  }

  /** Sets a React-controlled input's value the way a user would. */
  const fill = async (selector: string, value: string): Promise<void> => {
    await run(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return false
      const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
      setter.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    })()`)
  }

  const shot = async (name: string): Promise<void> => {
    if (!folder) return
    await sleep(700)
    const image = await win.webContents.capturePage()
    await writeFile(join(folder, `${name}.png`), image.toPNG())
  }

  await new Promise<void>((resolve) => {
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', () => resolve())
    else resolve()
  })

  if (folder) await mkdir(folder, { recursive: true })

  try {
    await waitFor(`document.querySelector('.topbar')`, 30_000)

    if (vodUrl) {
      await runSelfTest()
    } else {
      await runShots()
    }
  } catch (err) {
    console.error('[harness] failed:', err)
    process.exitCode = 1
  } finally {
    app.quit()
  }

  async function runShots(): Promise<void> {
    if (!folder) return
    const mock = process.env.SVM_MOCK === '1'

    await shot('01-broadcasts')
    console.log('[harness] first marker row: ' + String(await run("document.querySelector('.marker-sub')?.textContent")))

    if (mock) {
      await waitFor(`document.querySelector('.export-bar .btn-primary:not(:disabled)')`, 20_000)
      const clicked = await run(`(() => {
        const btn = document.querySelector('.export-bar .btn-primary')
        if (!btn) return 'no export button'
        if (btn.disabled) return 'export button still disabled'
        btn.click()
        return 'clicked export'
      })()`)
      console.log(`[harness] export click: ${clicked}`)
      await shot('02-queue')
      await sleep(1600)
      await shot('03-queue-progress')
    } else {
      // Real account: refresh the broadcast list, open the newest VOD and report
      // how many markers the API returned vs. how many rows the list shows.
      const refreshed = await run(
        `(() => {
          const button = [...document.querySelectorAll('.list-head button')].find((b) => /Refresh/i.test(b.textContent || ''))
          if (!button) return 'no refresh button'
          button.click()
          return 'refreshed'
        })()`
      )
      console.log(`[harness] broadcast list: ${refreshed}`)
      await waitFor(`document.querySelector('.vod-card')`, 45_000)
      await sleep(1200)
      await run(`document.querySelector('.vod-card')?.click()`)
      await waitFor(`document.querySelectorAll('.marker-row').length > 0`, 45_000)
      await sleep(600)
      const rows = await run(`document.querySelectorAll('.marker-row').length`)
      const badge = await run(`document.querySelector('.markers-head .count')?.textContent`)
      const vodTitle = await run(`document.querySelector('.detail-title h1')?.textContent`)
      console.log(`[harness] newest VOD: ${vodTitle}`)
      console.log(`[harness] marker rows rendered: ${rows} (badge: ${badge})`)
      await shot('02-live-markers')
    }

    // Publish tab: 12 marker clips, TikTok/Instagram skipped, YouTube cap 6.
    await run(`document.querySelector('[data-view="publish"]').click()`)
    await waitFor(`document.querySelector('.platform-card')`, 15_000)

    if (mock) {
      await run(`document.querySelector('.publish-page')?.scrollTo({ top: 0 })`)
      const posting = await run(`document.querySelectorAll('.platform-toggle.is-on').length`)
      const offline = await run(
        `[...document.querySelectorAll('.platform-toggle')].filter((chip) => /not connected/i.test(chip.textContent || '')).length`
      )
      console.log(`[harness] platform chips: ${posting} posting, ${offline} not connected`)
      await shot('04a-publish-platforms')
      await waitFor(`document.querySelectorAll('.clip-row-card').length >= 12`, 20_000)
      const clipCount = await run(`document.querySelectorAll('.clip-row-card').length`)
      console.log(`[harness] clip rows from markers: ${clipCount}`)
      await fill('.publish-page .textarea', 'insane 1v4 clutch on the last round #shorts #valorant')
      await sleep(200)
      for (const platform of ['tiktok', 'instagram']) {
        await run(`document.querySelector('[data-platform="${platform}"]')?.click()`)
      }
      await sleep(300)

      // Give the first clip its own title to exercise per-clip overrides.
      await run(`document.querySelector('.clip-row-card .clip-row-tags button')?.click()`)
      await sleep(300)
      await run(`document.querySelector('.clip-overrides .override-field .toggle input')?.click()`)
      await sleep(200)
      await fill('.clip-overrides .override-field input.input', 'Custom title for clip 1 #shorts')
      await run(`document.querySelector('.clip-row-card')?.scrollIntoView({ block: 'center' })`)
      await shot('04b-publish-selection')
      console.log(`[harness] selection summary: ${await run(`document.querySelector('.publish-bar .muted.small')?.textContent`)}`)
      console.log(`[harness] quota line: ${await run(`document.querySelector('.publish-bar .text-warn')?.textContent`)}`)

      await waitFor(`document.querySelector('.publish-bar .btn-primary:not(:disabled)')`, 10_000)
      await run(`document.querySelector('.publish-bar .btn-primary')?.click()`)

      const logged = await waitFor(`document.querySelectorAll('.batch-log tbody tr').length >= 12`, 60_000)
      console.log(`[harness] batch log rows: ${await run(`document.querySelectorAll('.batch-log tbody tr').length`)} (waited: ${logged})`)
      // Wait until the queue settles: YouTube's cap lets 6 through, the other 6 defer.
      const settled = await waitFor(
        `/6 PUBLISHED/i.test(document.querySelector('.batch-summary')?.innerText || '')`,
        90_000
      )
      await run(`document.querySelector('.batch-card')?.scrollIntoView({ block: 'center' })`)
      await sleep(600)
      console.log(`[harness] batch settled: ${settled}`)
      console.log(`[harness] batch header: ${await run(`document.querySelector('.batch-title')?.innerText`)}`)
      console.log(`[harness] batch summary: ${await run(`document.querySelector('.batch-summary')?.innerText`)}`)
      const posted = await run(`[...document.querySelectorAll('.batch-log tbody tr')].filter((row) => /POSTED/i.test(row.innerText)).length`)
      const waiting = await run(`[...document.querySelectorAll('.batch-log tbody tr')].filter((row) => /RESUMING|CAP REACHED/i.test(row.innerText)).length`)
      const custom = await run(`(document.querySelector('.batch-log tbody tr')?.innerText || '').includes('Custom title for clip 1')`)
      console.log(`[harness] posted rows: ${posted} · waiting rows: ${waiting}`)
      console.log(`[harness] per-clip title used: ${custom}`)
      await shot('05-batch-settled')

      // Verify the published posts against the (mocked) platform.
      await run(`[...document.querySelectorAll('.batch-actions button')].find((b) => /Verify/i.test(b.textContent || ''))?.click()`)
      await waitFor(`/verified/i.test(document.querySelector('.batch-summary')?.innerText || '')`, 20_000)
      await sleep(500)
      console.log(`[harness] after verify: ${await run(`document.querySelector('.batch-summary')?.innerText`)}`)
      await shot('06-batch-verified')

      await clickText('Refresh metrics')
      await sleep(900)
    } else {
      // Real account: the newest broadcast's markers become the selectable clips.
      await waitFor(`document.querySelectorAll('.clip-row-card').length > 0`, 30_000)
      const clips = await run(`document.querySelectorAll('.clip-row-card').length`)
      console.log(`[harness] publish clip rows for the newest broadcast: ${clips}`)
      await shot('04-publish')
    }

    await run(`document.querySelector('[data-view="settings"]').click()`)
    await shot('07-settings')
    await run(`document.querySelector('.page')?.scrollTo({ top: 420 })`)
    await shot('08-settings-clipping')
    await run(`document.querySelector('.platform-settings')?.scrollIntoView({ block: 'start' })`)
    await shot('09-settings-publishing')
    if (!mock) await clickText('Connect')
    await shot('10-connect-panel')

    // Prove the credential shape check surfaces in the UI (an Instagram business account id).
    const filled = await run(`(() => {
      const blocks = [...document.querySelectorAll('.platform-settings-block')]
      const instagram = blocks.find((block) => block.textContent.includes('Instagram'))
      const input = instagram?.querySelector('.platform-credentials input')
      if (!input) return 'no input'
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, '17841400000000000')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.scrollIntoView({ block: 'center' })
      return 'filled'
    })()`)
    console.log(`[harness] credential warning demo: ${filled}`)
    await shot('11-credential-warning')
    await run(`document.querySelector('.instagram-hosting')?.scrollIntoView({ block: 'start' })`)
    await shot('12-meta-endpoint')
    console.log(`[harness] screenshots written to ${folder}`)
  }

  async function runSelfTest(): Promise<void> {
    const outputDir = join(deps.workDir, 'clips')
    await deps.store.saveSettings({ outputDir, quality: '720', defaultLeadSec: 10, defaultTailSec: 20, keepSourceCut: true })
    console.log(`[selftest] adding VOD ${vodUrl}`)

    if (!(await clickText('+ VOD'))) throw new Error('could not find the "+ VOD" button')
    await waitFor(`document.querySelector('.modal input')`, 10_000)
    await fill('.modal input', vodUrl as string)
    await sleep(200)
    await clickText('Add VOD')

    if (!(await waitFor(`document.querySelector('.detail-title h1')`, 90_000))) {
      throw new Error('VOD metadata never arrived')
    }
    const title = await run(`document.querySelector('.detail-title h1')?.textContent`)
    console.log(`[selftest] VOD loaded: ${title}`)

    await fill('.add-marker input', '1:00')
    await fill('.add-marker input:nth-of-type(2)', 'selftest marker')
    if (!(await clickText('Add marker'))) throw new Error('could not add a manual marker')
    if (!(await waitFor(`document.querySelector('.marker-row')`, 20_000))) throw new Error('marker row never appeared')
    console.log('[selftest] marker added')

    if (!(await waitFor(`document.querySelector('.export-bar .btn-primary:not(:disabled)')`, 20_000))) {
      throw new Error('export button never became enabled')
    }
    await run(`document.querySelector('.export-bar .btn-primary').click()`)
    await waitFor(`document.querySelectorAll('.job-row').length > 0`, 20_000)
    await shot('selftest-queue-running')

    const done = await waitFor(`document.querySelector('.job-done') || document.querySelector('.job-failed')`, 300_000)
    if (!done) throw new Error('job did not finish within 5 minutes')
    await sleep(500)
    await shot('selftest-queue-finished')

    const status = await run(`document.querySelector('.job-row')?.className`)
    const text = await run(`document.querySelector('.job-row')?.innerText`)
    const outputs = await run(
      `[...document.querySelectorAll('.job-output-name')].map((el) => el.textContent)`
    )
    console.log(`[selftest] job row: ${status}`)
    console.log(`[selftest] detail: ${String(text).replace(/\\n/g, ' | ')}`)
    console.log(`[selftest] outputs: ${JSON.stringify(outputs)}`)
    if (String(status).includes('job-failed')) throw new Error('clip job failed')
  }
}
