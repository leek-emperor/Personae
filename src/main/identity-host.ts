import { View, type BrowserWindow } from 'electron'

const TITLE_BAR = 42

/** One movable native view per identity. Its children stay mounted across window changes. */
export class IdentityHost {
  readonly contentView = new View()

  constructor(
    public window: BrowserWindow,
    readonly close: () => void
  ) {
    window.contentView.addChildView(this.contentView)
    this.contentView.setVisible(false)
  }

  moveTo(next: BrowserWindow): void {
    this.window.contentView.removeChildView(this.contentView)
    this.window = next
    next.contentView.addChildView(this.contentView)
  }

  layout(): void {
    if (this.window.isDestroyed() || !this.contentView.getVisible()) return
    const { width, height } = this.window.getContentBounds()
    this.contentView.setBounds({
      x: 0,
      y: TITLE_BAR,
      width,
      height: Math.max(0, height - TITLE_BAR)
    })
  }

  show(): void {
    this.contentView.setVisible(true)
    this.layout()
    if (this.window.isMinimized()) this.window.restore()
    this.window.show()
    this.window.focus()
  }

  unmount(): void {
    if (!this.window.isDestroyed()) this.window.contentView.removeChildView(this.contentView)
  }
}
