import { accessSync, constants } from 'node:fs'
import puppeteer, { type Browser } from 'puppeteer-core'

/**
 * A headless Chrome, found the way Doop's renderer finds one (its `findBrowserPath` in server/screenshot.ts):
 * `CHROME_PATH`, else the usual install places.
 */

const CHROME_PATHS = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter((candidate): candidate is string => !!candidate)

export function findBrowserPath(): string | null {
  for (const candidate of CHROME_PATHS) {
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {
      /* keep looking */
    }
  }
  return null
}

export function launchChrome(): Promise<Browser> {
  const executablePath = findBrowserPath()
  if (!executablePath) throw new Error('No Chrome or Chromium found: set CHROME_PATH')
  return puppeteer.launch({
    executablePath,
    headless: true,
    timeout: 120_000,
    args: ['--no-first-run', '--disable-extensions', '--hide-scrollbars', '--mute-audio', '--window-size=1500,950'],
  })
}
