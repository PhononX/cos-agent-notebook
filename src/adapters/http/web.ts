// The Today page's files (web/ at the package root). They hold no notebook content, so they need
// no token; the page itself calls the API with one.

import { readFileSync } from 'node:fs'

export interface WebFile {
  type: string
  body: Buffer
}

/** Only this server's own scripts and styles run, and the page talks only to this server, so
 * text in a notebook can't load or send anything. */
export const PAGE_HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
}

const FILES: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
}

export function webFiles(): Map<string, WebFile> {
  return new Map(
    Object.entries(FILES).map(([path, { file, type }]) => [
      path,
      // The same place from src/adapters/http and dist/adapters/http.
      { type, body: readFileSync(new URL(`../../../web/${file}`, import.meta.url)) },
    ]),
  )
}
