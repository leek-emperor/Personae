import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import { inPage } from './page-world'

type Args = Record<string, unknown>
type BrowserDialog = { type: string; message: string }
type DocumentHelper = {
  frameId: string
  contextId: number
  session?: string
  objectId: Promise<string>
}
type Binding = {
  documents: Map<string, DocumentHelper>
  ready: Promise<void>
  main?: PageWorld
  children: Map<string, string>
  prompt?: { dialog: BrowserDialog; session?: string }
}
const bindings = new WeakMap<WebContents, Binding>()

// One listener per debugger attachment. Electron can detach CDP when DevTools opens.
export function watchDialogs(wc: WebContents): Promise<void> {
  const existing = bindings.get(wc)
  if (existing) return existing.ready
  const dbg = wc.debugger
  if (!dbg.isAttached()) dbg.attach('1.3')
  const binding: Binding = { ready: Promise.resolve(), children: new Map(), documents: new Map() }
  function onMessage(
    _: Electron.Event,
    event: string,
    p: Record<string, string> & { frame?: { id: string; parentId?: string } },
    session?: string
  ): void {
    switch (event) {
      case 'Page.javascriptDialogOpening':
        binding.prompt = {
          dialog: { type: p.type, message: p.message },
          session: session || undefined
        }
        break
      case 'Page.javascriptDialogClosed':
        binding.prompt = undefined
        break
      case 'Page.frameNavigated':
        if (!session && !p.frame?.parentId) {
          binding.main = undefined
          binding.documents.clear()
        } else if (p.frame) binding.documents.delete(p.frame.id)
        break
      case 'Page.frameDetached':
        binding.documents.delete(p.frameId)
        break
      case 'Target.detachedFromTarget':
        for (const [frameId, doc] of binding.documents)
          if (doc.session === p.sessionId) binding.documents.delete(frameId)
        for (const [frameId, id] of binding.children)
          if (id === p.sessionId) binding.children.delete(frameId)
        if (binding.prompt?.session === p.sessionId) binding.prompt = undefined
        break
    }
  }
  function dispose(): void {
    dbg.off('message', onMessage)
    dbg.off('detach', dispose)
    if (bindings.get(wc) === binding) bindings.delete(wc)
  }
  dbg.on('message', onMessage)
  dbg.once('detach', dispose)
  bindings.set(wc, binding)
  binding.ready = dbg.sendCommand('Page.enable').catch((error) => {
    dispose()
    throw error
  })
  return binding.ready
}

export function currentDialog(wc: WebContents): BrowserDialog | undefined {
  return bindings.get(wc)?.prompt?.dialog
}

export async function answerDialog(
  wc: WebContents,
  accept: boolean,
  text?: string
): Promise<unknown> {
  const prompt = bindings.get(wc)?.prompt
  if (!prompt) throw Error('NO_DIALOG: the page may have dismissed it already')
  return wc.debugger.sendCommand(
    'Page.handleJavaScriptDialog',
    {
      accept,
      ...(prompt.dialog.type === 'prompt' && accept && text !== undefined
        ? { promptText: text }
        : {})
    },
    prompt.session
  )
}

export class PageWorld {
  // Keep a CDP function handle scoped to the isolated document. A renderer can
  // reuse numeric context IDs after navigation, but never our document token.
  static async open(
    wc: WebContents,
    binding: Binding,
    frameId: string,
    contextId: number,
    session?: string,
    left = 0,
    top = 0
  ): Promise<PageWorld> {
    let doc = binding.documents.get(frameId)
    if (!doc || doc.contextId !== contextId || doc.session !== session) {
      const objectId = wc.debugger
        .sendCommand(
          'Runtime.evaluate',
          {
            expression: '(' + inPage.toString() + ')',
            contextId,
            returnByValue: false
          },
          session
        )
        .then(({ result }) => {
          if (!result?.objectId) throw Error('PAGE_HELPER_UNAVAILABLE')
          return String(result.objectId)
        })
      doc = { frameId, contextId, session, objectId }
      binding.documents.set(frameId, doc)
    }
    try {
      const id = await doc.objectId
      const ctx = new PageWorld(wc, doc, id, left, top)
      ctx.check()
      return ctx
    } catch (err) {
      if (binding.documents.get(frameId) === doc) binding.documents.delete(frameId)
      throw err
    }
  }
  private constructor(
    private readonly wc: WebContents,
    private readonly doc: DocumentHelper,
    private readonly helper: string,
    readonly left: number,
    readonly top: number
  ) {}
  get current(): boolean {
    return bindings.get(this.wc)?.documents.get(this.doc.frameId) === this.doc
  }
  sameDocument(other: PageWorld): boolean {
    return this.doc === other.doc && this.current
  }
  private check(): void {
    if (!this.current) throw Error('DOCUMENT_CHANGED: observe this page again')
  }
  private send(method: string, args: Args): ReturnType<Electron.Debugger['sendCommand']> {
    return this.wc.debugger.sendCommand(method, args, this.doc.session)
  }
  private async execute(method: string, args: Args, byValue: boolean): Promise<unknown> {
    this.check()
    const { result, exceptionDetails } = await this.send(method, {
      ...args,
      returnByValue: byValue,
      userGesture: true,
      awaitPromise: true
    })
    if (exceptionDetails) {
      const reason =
        exceptionDetails.exception?.description?.split('\n')[0] || exceptionDetails.text
      throw Error(String(reason).replace(/^Error: /, ''))
    }
    return byValue ? result.value : result.objectId
  }
  evaluate(expression: string, byValue = true): Promise<unknown> {
    return this.execute('Runtime.evaluate', { expression, contextId: this.doc.contextId }, byValue)
  }
  run(name: string, args: Args, byValue = true): Promise<unknown> {
    return this.execute(
      'Runtime.callFunctionOn',
      {
        objectId: this.helper,
        functionDeclaration: 'function (...args) { return this(...args) }',
        arguments: [name, args, randomUUID()].map((value) => ({ value }))
      },
      byValue
    )
  }

  // Keep DOM handles scoped to one isolated world; never accept an object ID or
  // CDP target from a client for file uploads or out-of-process frame traversal.
  private async withElement<T>(
    selector: string,
    kind: 'frame' | 'upload',
    fn: (objectId: string) => Promise<T>
  ): Promise<T> {
    const id = await this.run(kind, { selector }, false)
    if (typeof id !== 'string') throw Error('ELEMENT_NOT_FOUND')
    try {
      return await fn(id)
    } finally {
      await this.send('Runtime.releaseObject', { objectId: id }).catch(() => {})
    }
  }
  async upload(selector: string, path: string, guard: () => void): Promise<void> {
    return this.withElement(selector, 'upload', async (objectId) => {
      guard()
      await this.send('DOM.setFileInputFiles', { objectId, files: [path] })
    })
  }
  async child(selector: string, binding: Binding, scroll: boolean): Promise<PageWorld> {
    const { frameId, left, top } = await this.withElement(selector, 'frame', async (objectId) => {
      const { node } = await this.send('DOM.describeNode', { objectId })
      if (!node.frameId) throw Error('FRAME_NOT_FOUND: expected an iframe element')
      const { result } = await this.send('Runtime.callFunctionOn', {
        objectId,
        returnByValue: true,
        arguments: [{ value: scroll }],
        functionDeclaration: `function(scroll){
          if(scroll)this.scrollIntoView({block:'nearest',behavior:'instant'})
          const rect=this.getBoundingClientRect()
          return {left:rect.left+this.clientLeft,top:rect.top+this.clientTop}
        }`
      })
      return {
        frameId: String(node.frameId),
        left: this.left + result.value.left,
        top: this.top + result.value.top
      }
    })
    const dbg = this.wc.debugger
    let session = binding.children.get(frameId) ?? this.doc.session
    const args = { frameId, worldName: 'Personae.Actions' }
    // A cross-site frame can move to another renderer. Its frame owner, never a
    // URL or a globally enumerated target, supplies the only permitted target ID.
    let contextId: number
    try {
      contextId = (await dbg.sendCommand('Page.createIsolatedWorld', args, session))
        .executionContextId
    } catch (err) {
      if (binding.children.has(frameId) || !/frame/i.test(String(err))) throw err
      const attached = await this.send('Target.attachToTarget', {
        targetId: frameId,
        flatten: true
      })
      session = String(attached.sessionId)
      binding.children.set(frameId, session)
      await dbg.sendCommand('Page.enable', {}, session)
      contextId = (await dbg.sendCommand('Page.createIsolatedWorld', args, session))
        .executionContextId
    }
    return PageWorld.open(this.wc, binding, frameId, contextId, session, left, top)
  }
}

export async function world(wc: WebContents, frame?: string, scroll = false): Promise<PageWorld> {
  const binding = bindings.get(wc)
  if (!binding) throw Error('PAGE_DETACHED: re-open this tab and observe it again')
  if (!binding.main?.current) {
    const { frameTree } = await wc.debugger.sendCommand('Page.getFrameTree')
    const { executionContextId } = await wc.debugger.sendCommand('Page.createIsolatedWorld', {
      frameId: frameTree.frame.id,
      worldName: 'Personae.Actions'
    })
    binding.main = await PageWorld.open(wc, binding, frameTree.frame.id, executionContextId)
  }
  let current = binding.main
  if (frame) {
    const selectors = frame.split(/\s+>>\s+/)
    if (selectors.length > 8) throw Error('FRAME_TOO_DEEP: maximum eight selectors')
    for (const selector of selectors) current = await current.child(selector, binding, scroll)
  }
  return current
}
