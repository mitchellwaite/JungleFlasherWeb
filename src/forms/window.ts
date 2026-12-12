// A form's window: its frame, caption and client area, drawn as a Windows XP (Luna) window. Phase 1
// builds the forms runtime on it; for now it is the empty main window.

/** The caption buttons' white glyphs, on Luna's 21 x 21 buttons (19 x 19 inside their border). */
const GLYPHS: Record<string, string> = {
  minimize: '<rect x="4" y="12" width="7" height="3" fill="#fff"/>',
  maximize: '<path d="M4 4h11v11H4zM5 7v7h9V7z" fill="#fff" fill-rule="evenodd"/>',
  close: '<path d="M5 5l9 9M14 5l-9 9" stroke="#fff" stroke-width="2"/>',
};

export interface WindowOptions {
  readonly title: string;
  /** The caption's icon: a form's `$this.Icon`. */
  readonly icon?: string;
  /** The client area's size, as the form's ClientSize. */
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly minimizeBox?: boolean;
  readonly maximizeBox?: boolean;
}

export interface FormWindow {
  readonly element: HTMLElement;
  /** Where the form's controls go: positioned in client coordinates, as WinForms' Location. */
  readonly client: HTMLElement;
  setTitle(title: string): void;
}

export function createWindow(options: WindowOptions): FormWindow {
  const element = document.createElement('div');
  element.className = 'jf-window';
  element.setAttribute('role', 'application');
  element.setAttribute('aria-label', options.title);

  const caption = document.createElement('div');
  caption.className = 'jf-caption';
  if (options.icon) {
    const icon = document.createElement('img');
    icon.className = 'jf-caption-icon';
    icon.src = options.icon;
    icon.alt = '';
    icon.width = 16;
    icon.height = 16;
    caption.append(icon);
  }
  const text = document.createElement('span');
  text.className = 'jf-caption-text';
  text.textContent = options.title;
  caption.append(text);

  // The caption buttons are drawn but do nothing: a browser page can't minimise or close itself.
  const buttons = document.createElement('div');
  buttons.className = 'jf-caption-buttons';
  buttons.setAttribute('aria-hidden', 'true');
  const box = (kind: string, enabled: boolean): HTMLElement => {
    const b = document.createElement('span');
    b.className = `jf-caption-button jf-caption-${kind}`;
    if (!enabled) b.classList.add('jf-disabled');
    b.innerHTML = `<svg width="19" height="19" viewBox="0 0 19 19">${GLYPHS[kind] ?? ''}</svg>`;
    return b;
  };
  buttons.append(
    box('minimize', options.minimizeBox ?? true),
    box('maximize', options.maximizeBox ?? true),
    box('close', true),
  );
  caption.append(buttons);

  const client = document.createElement('div');
  client.className = 'jf-client';
  client.style.width = `${options.clientWidth}px`;
  client.style.height = `${options.clientHeight}px`;

  element.append(caption, client);
  return {
    element,
    client,
    setTitle(title: string) {
      text.textContent = title;
      element.setAttribute('aria-label', title);
    },
  };
}
