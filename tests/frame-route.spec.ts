/**
 * The frame route: a native client posts a tool result's visualize meta and
 * gets the document the web card would put in its iframe.
 */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FRAME_ROUTE_PATH, MAX_FRAME_REQUEST_CHARS, handleFrameRequest } from '../src/frame-route.ts'
import { FRAME_CSP } from '../src/shell.ts'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
const FRAGMENT = '<div class="card"><h3>Plan</h3><p>Theory at 09:00</p></div>'

let root: string
beforeEach(async () => { root = await realpath(await mkdtemp(join(tmpdir(), 'viz-frame-'))) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

/** Post to the route; `noStore` stands for a host without a card store. */
async function post(body: unknown, noStore = false): Promise<{ status: number; type: string | null; body: { html?: string; error?: string } }> {
  const response = await handleFrameRequest(noStore ? undefined : root, new Request(`http://dsh.test${FRAME_ROUTE_PATH}`, {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }))
  return { status: response.status, type: response.headers.get('content-type'), body: await response.json() as { html?: string; error?: string } }
}

const meta = (extra: Record<string, unknown> = {}) => ({ kind: 'visualize', fragment: FRAGMENT, title: 'Plan <today>', mode: 'inline', path: '~/x.html', style: 'whale', ...extra })

describe('frame route', () => {
  it('returns the card document inside JSON, never as html', async () => {
    const { status, type, body } = await post({ meta: meta(), colorScheme: 'dark' })
    expect(status).toBe(200)
    expect(type).toBe('application/json; charset=utf-8')
    const html = body.html!
    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain(FRAGMENT)
    expect(html).toContain(`content="${FRAME_CSP}"`)
    expect(html).toContain('<title>Plan &lt;today&gt;</title>')
    expect(html).toContain('color-scheme: dark; }')
    expect(html).toContain('.card {')
    expect(html).toContain('body { padding: 4px 2px; }')
  })

  it('defaults to the light scheme and lays a page out as a page', async () => {
    const card = (await post({ meta: meta() })).body.html!
    expect(card).toContain('color-scheme: light; }')
    expect(card).not.toContain('.viz-page-header')
    const page = (await post({ meta: meta({ mode: 'page' }) })).body.html!
    expect(page).toContain('.viz-page-header')
    expect(page).not.toContain('body { padding: 4px 2px; }')
  })

  it('takes a meta without a path, as a client that kept only what it shows would send', async () => {
    const { status, body } = await post({ meta: { fragment: FRAGMENT, title: 'T', mode: 'inline' } })
    expect(status).toBe(200)
    expect(body.html).toContain(FRAGMENT)
  })

  it('embeds stored images and leaves a missing one to its placeholder', async () => {
    const digest = createHash('sha256').update(PNG).digest('hex')
    await mkdir(join(root, 'sessions', 'sess-1', 'images'), { recursive: true })
    await writeFile(join(root, 'sessions', 'sess-1', 'images', `${digest}.png`), PNG)
    const fragment = '<img data-viz-src="figs/a.png" alt="a"><img data-viz-src="figs/gone.png" alt="gone">'
    const images = [
      { src: 'figs/a.png', id: `sess-1/${digest}.png`, type: 'image/png', bytes: PNG.byteLength },
      { src: 'figs/gone.png', id: `sess-1/${'0'.repeat(64)}.png`, type: 'image/png', bytes: 1 },
    ]
    const html = (await post({ meta: meta({ fragment, images }) })).body.html!
    expect(html).toContain(`<img src="data:image/png;base64,${Buffer.from(PNG).toString('base64')}" data-viz-src="figs/a.png" alt="a">`)
    expect(html).toContain('<img data-viz-src="figs/gone.png" alt="gone">')
    // A host without a card store still answers; every image keeps its placeholder.
    const bare = (await post({ meta: meta({ fragment, images }) }, true)).body.html!
    expect(bare).toContain('<img data-viz-src="figs/a.png" alt="a">')
  })

  it('bridges the client palette and drops entries that could break out of the style block', async () => {
    const html = (await post({
      meta: meta(),
      themeVars: { foreground: '#F2F2F3', card: '#111113', 'x; } body { display: none': 'red', border: 'red; } body { display: none }', primary: 7 },
    })).body.html!
    expect(html).toContain('--dsh-viz-foreground: #F2F2F3;')
    expect(html).toContain('--dsh-viz-card: #111113;')
    expect(html).not.toContain('display: none')
    expect(html).not.toContain('--dsh-viz-primary:')
  })

  it('refuses anything that is not a posted visualize meta', async () => {
    const notJson = await post('{not json')
    expect(notJson.status).toBe(400)
    expect(notJson.body.error).toBe('invalid-json')
    for (const bad of [{}, { meta: 'x' }, { meta: { fragment: FRAGMENT } }, { meta: meta({ mode: 'sideways' }) }, { meta: meta({ fragment: 7 }) }]) {
      const { status, body } = await post(bad)
      expect(status).toBe(400)
      expect(body.error).toBe('invalid-meta')
    }
    const big = await post(JSON.stringify({ meta: meta({ fragment: 'x'.repeat(MAX_FRAME_REQUEST_CHARS) }) }))
    expect(big.status).toBe(413)
    expect(big.body.error).toBe('too-large')
    const get = await handleFrameRequest(root, new Request(`http://dsh.test${FRAME_ROUTE_PATH}`))
    expect(get.status).toBe(405)
    expect(await get.json()).toEqual({ error: 'method-not-allowed' })
  })
})
