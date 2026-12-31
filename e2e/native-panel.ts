import { expect, type CDPSession } from '@playwright/test'

type Button =
  | 'sign-in'
  | 'create'
  | 'create-share'
  | 'site-access'
  | 'share'
  | 'share-new'
  | 'choose'
  | 'follow-host'
  | 'reopen'
  | 'play'
  | 'pause'
  | 'leave'
type ClickTarget = Button | 'other-tab' | 'expanded-tab'
type Point = { x: number; y: number }

// Chrome owns this surface. It is absent from BrowserContext.pages(). Attach
// only to our own extension's exact side panel URL through the test pipe.
// Do not dump the panel, room data or invitation into a trace or assertion.
export async function nativePanel(browser: CDPSession, workerUrl: string) {
  const url = new URL('/sidepanel.html', workerUrl).href
  async function findTarget() {
    const { targetInfos } = await browser.send('Target.getTargets')
    return targetInfos.find((t) => t.type === 'page' && t.url === url)?.targetId
  }
  await expect.poll(findTarget).toBeTruthy()
  const targetId = await findTarget()
  if (!targetId) throw new Error('Chrome closed the panel.')
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: false })
  let nextId = 0
  function send(
    method: 'Runtime.evaluate' | 'Input.dispatchMouseEvent' | 'Input.dispatchKeyEvent',
    params: object,
  ) {
    const id = ++nextId
    return new Promise<unknown>((resolve, reject) => {
      const timeout = setTimeout(() => fail(), 5_000)
      function stop() {
        clearTimeout(timeout)
        browser.off('Target.receivedMessageFromTarget', receive)
      }
      function fail() {
        stop()
        reject(new Error('Native panel failed to answer ' + method))
      }
      function receive(event: { sessionId: string; message: string }) {
        if (event.sessionId !== sessionId) return
        const reply = JSON.parse(event.message) as {
          id?: number
          error?: unknown
          result?: unknown
        }
        if (reply.id !== id) return
        if (reply.error) return fail()
        stop()
        resolve(reply.result)
      }
      browser.on('Target.receivedMessageFromTarget', receive)
      const message = JSON.stringify({ id, method, params })
      void browser.send('Target.sendMessageToTarget', { sessionId, message }).catch(fail)
    })
  }
  async function coordinates(id: ClickTarget) {
    const selector =
      id === 'other-tab' || id === 'expanded-tab'
        ? `.tab-choice[aria-expanded="${id === 'expanded-tab'}"]`
        : `[data-testid="${id}"]`
    const answer = (await send('Runtime.evaluate', {
      // CDP doesn't perform Playwright's stability and hit-target checks.
      // Wait for the panel to finish opening before delivering a single click.
      expression: `(async () => {
        const button = document.querySelector('${selector}')
        if (!button || button.disabled || !button.checkVisibility()) return
        button.scrollIntoView({ block: 'nearest' })
        const before = button.getBoundingClientRect()
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        if (button !== document.querySelector('${selector}') || button.disabled || !button.checkVisibility()) return
        const r = button.getBoundingClientRect()
        if (!r.width || !r.height || r.x !== before.x || r.y !== before.y ||
            r.width !== before.width || r.height !== before.height) return
        const x = r.x + r.width / 2, y = r.y + r.height / 2
        if (button.contains(document.elementFromPoint(x, y))) return { x, y }
      })()`,
      awaitPromise: true,
      returnByValue: true,
    })) as { result?: { value?: Point } }
    return answer.result?.value
  }
  async function click(button: ClickTarget) {
    let point: Point | undefined
    await expect
      .poll(async () => (point = await coordinates(button)), { message: 'Panel button ' + button })
      .toBeTruthy()
    if (!point) throw new Error('Lost the ' + button + ' button')
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...point })
    }
  }
  async function visible(id: Button | 'connected' | 'attached') {
    const reply = (await send('Runtime.evaluate', {
      expression: `!!document.querySelector('[data-testid="${id}"]')?.checkVisibility()`,
      returnByValue: true,
    })) as { result?: { value?: boolean } }
    return reply.result?.value === true
  }
  async function pickerState() {
    const reply = (await send('Runtime.evaluate', {
      expression: `(() => {
        const picker = document.querySelector('.picker')
        return {
          tabs: picker?.querySelectorAll('.tab-choice').length ?? 0,
          players: picker?.querySelectorAll('.candidate').length ?? 0,
          tabFocused: document.activeElement.matches('.tab-choice[aria-expanded="true"]'),
          collapsedFocused: document.activeElement.matches('.tab-choice[aria-expanded="false"]'),
          triggerFocused: document.activeElement.matches('[data-testid="choose"][aria-expanded="false"]')
        }
      })()`,
      returnByValue: true,
    })) as {
      result?: {
        value?: {
          tabs: number
          players: number
          collapsedFocused: boolean
          tabFocused: boolean
          triggerFocused: boolean
        }
      }
    }
    return reply.result?.value
  }
  async function escape() {
    for (const type of ['keyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', {
        type,
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
      })
    }
  }
  // Used only for a disposable invitation generated by the release smoke test.
  // Reading this field directly avoids touching the machine's clipboard.
  async function invitation() {
    const reply = (await send('Runtime.evaluate', {
      expression: 'document.querySelector(\'[data-testid="invite"]\')?.value',
      returnByValue: true,
    })) as { result?: { value?: string } }
    const value = reply.result?.value
    if (!value) throw new Error('The host did not create an invitation.')
    return value
  }
  return { click, visible, invitation, pickerState, escape }
}
