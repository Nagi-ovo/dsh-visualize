/**
 * The route a native client asks for a card's frame document: it posts the
 * `visualize` meta a tool result carries and gets back the same document the
 * web card puts in its iframe, with the stored images already embedded. The
 * client shows it in a web view, so the stylesheet, the helper script and the
 * image handling stay in this package and a client never copies them.
 *
 * The document comes back inside JSON, never as `text/html`: opening the
 * response in a browser must not run a fragment's script on the host's origin.
 *
 * @module @nagi-ovo/dsh-visualize/frame-route
 */

import { visualizeMetaFrom } from './fragment.ts'
import { dataUrlOf, embedImages } from './image-embed.ts'
import { buildFrameDoc } from './shell.ts'
import { readStoredImage } from './storage.ts'

/** Path of the frame route on the host's authenticated `/api` channel. */
export const FRAME_ROUTE_PATH = '/api/dsh-visualize/frame'

/** Largest request body the route reads, in characters: a full-size fragment with room for its JSON escaping. */
export const MAX_FRAME_REQUEST_CHARS = 4 * 1024 * 1024

/** The `reportToken` of a frame document built for a native client. */
export const NATIVE_REPORT_TOKEN = 'native'

/** A palette entry name as the frame stylesheet reads it after `--dsh-viz-`. */
const THEME_VAR_NAME = /^[a-z][a-z0-9-]{0,40}$/u

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

/**
 * The client's palette as `buildFrameDoc` takes it. A name that is not a plain
 * token name is dropped: it is written into a style block as a property name.
 * @param raw - the request's `themeVars`.
 * @returns the well-formed entries.
 */
function themeVarsFrom(raw: unknown): Record<string, string> {
  if (typeof raw !== 'object' || raw === null) return {}
  const vars: Record<string, string> = {}
  for (const [name, value] of Object.entries(raw)) {
    if (THEME_VAR_NAME.test(name) && typeof value === 'string') vars[name] = value
  }
  return vars
}

/**
 * Answer one request on the frame route: `POST { meta, colorScheme?, themeVars? }`,
 * where `meta` is the `visualize` meta of a tool result. The host channel has
 * already authenticated the caller as the owner.
 * @param root - absolute card store root, undefined on a host without one; images then keep their placeholder.
 * @param request - the request.
 * @returns `{ html }`, the frame document for a web view, or `{ error, message? }` with an error code.
 */
export async function handleFrameRequest(root: string | undefined, request: Request): Promise<Response> {
  if (request.method !== 'POST') return json(405, { error: 'method-not-allowed' })
  const text = await request.text()
  if (text.length > MAX_FRAME_REQUEST_CHARS) {
    return json(413, { error: 'too-large', message: `the request is ${text.length} characters; the limit is ${MAX_FRAME_REQUEST_CHARS}` })
  }
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return json(400, { error: 'invalid-json' })
  }
  const record = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
  const given = record['meta']
  // A native client may not keep the card's path; the document does not use it.
  const meta = typeof given === 'object' && given !== null ? visualizeMetaFrom({ path: '', ...given, kind: 'visualize' }) : undefined
  if (meta === undefined) {
    return json(400, { error: 'invalid-meta', message: '`meta` must be the visualize meta of a tool result: fragment, title and mode' })
  }

  const urls = new Map<string, string>()
  for (const image of meta.images ?? []) {
    const data = await readStoredImage(root, image.id)
    if (data !== undefined) urls.set(image.src, dataUrlOf(image.type, data))
  }
  const html = buildFrameDoc({
    fragment: embedImages(meta.fragment, urls),
    title: meta.title,
    themeVars: themeVarsFrom(record['themeVars']),
    colorScheme: record['colorScheme'] === 'dark' ? 'dark' : 'light',
    reportToken: NATIVE_REPORT_TOKEN,
    variant: meta.mode === 'page' ? 'page' : 'card',
    style: meta.style,
  })
  return json(200, { html })
}
