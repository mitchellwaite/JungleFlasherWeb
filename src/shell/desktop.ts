// The desktop's icons (docs/PLAN.md, decision 12): a column from the top left, as Windows arranges them. A click
// selects one, a double-click (or Enter) opens it.

import type { ShellItem } from './index';
import { runItem } from './taskbar';

export function createDesktopIcons(
  items: readonly ShellItem[],
  report: (error: unknown) => void,
): HTMLElement {
  const layer = document.createElement('div');
  layer.className = 'jf-desktop-icons';
  for (const item of items) {
    const icon = document.createElement('div');
    icon.className = 'jf-desktop-icon';
    icon.tabIndex = -1;
    icon.setAttribute('role', 'button');
    const picture = document.createElement('img');
    picture.alt = '';
    picture.width = 32;
    picture.height = 32;
    picture.src = item.icon;
    picture.draggable = false;
    const label = document.createElement('span');
    label.textContent = item.name;
    icon.append(picture, label);
    icon.addEventListener('mousedown', () => {
      for (const other of layer.children) other.classList.toggle('jf-selected', other === icon);
    });
    icon.addEventListener('dblclick', () => runItem(item, report));
    icon.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') runItem(item, report);
    });
    layer.append(icon);
  }
  // A click on the desktop itself clears the selection.
  layer.addEventListener('mousedown', (e) => {
    if (e.target !== layer) return;
    for (const icon of layer.children) icon.classList.remove('jf-selected');
  });
  return layer;
}
