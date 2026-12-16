// The shell's icons, drawn for JungleFlasherWeb as SVG (32 x 32, drawn smaller where needed): not Windows' own
// artwork (docs/PLAN.md, decision 12). JungleFlasher's own icon is its form's (`$this.Icon`).

function svg(body: string): string {
  return `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">${body}</svg>`,
  )}`;
}

/** A writing pad with a blue binding: Notepad. */
export const NOTEPAD_ICON = svg(
  '<defs><linearGradient id="p" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#dde6f3"/></linearGradient>' +
    '<linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6fa3f7"/><stop offset="1" stop-color="#1f5fc9"/></linearGradient></defs>' +
    '<rect x="5.5" y="5.5" width="21" height="24" rx="1" fill="url(#p)" stroke="#5a6f91"/>' +
    '<path d="M9 13h14M9 16.5h14M9 20h14M9 23.5h10" stroke="#8fa6c8"/>' +
    '<rect x="5.5" y="3.5" width="21" height="5" rx="1" fill="url(#b)" stroke="#1b4a99"/>' +
    '<path d="M9 2.5v4M13 2.5v4M17 2.5v4M21 2.5v4" stroke="#4d4d4d" stroke-width="1.5" stroke-linecap="round"/>',
);

/** A page of text with Notepad's blue binding: a text document (the session log). */
export const TEXT_DOCUMENT_ICON = svg(
  '<path d="M7.5 2.5h12l5 5v22h-17z" fill="#fff" stroke="#6a7b96"/>' +
    '<path d="M19.5 2.5v5h5" fill="#e3eaf5" stroke="#6a7b96"/>' +
    '<path d="M10 11h8M10 14h11M10 17h11M10 20h11M10 23h7" stroke="#7d93b8"/>' +
    '<rect x="2.5" y="18.5" width="11" height="11" rx="1" fill="#2a6ad8" stroke="#163f8a"/>' +
    '<path d="M5 22h6M5 24.5h6M5 27h4" stroke="#fff"/>',
);

/** A globe with a shortcut's arrow: a link to a web page. */
export const WEB_LINK_ICON = svg(
  '<defs><radialGradient id="g" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#bfe3ff"/><stop offset=".6" stop-color="#3b8ee8"/><stop offset="1" stop-color="#1650a8"/></radialGradient></defs>' +
    '<circle cx="17" cy="14" r="11.5" fill="url(#g)" stroke="#123f87"/>' +
    '<path d="M11 6.5c3 1.5 2 4 5 4.5s2.5 3 0 4-1 4.5-3.5 5.5M20 4c-1 2 1 3 3 3.5s3 2.5 1.5 4.5-3.5 1.5-4 4 1.5 3 0 5.5" fill="none" stroke="#5bbf4a" stroke-width="2.4" stroke-linecap="round"/>' +
    '<rect x="2.5" y="19.5" width="10" height="10" fill="#fff" stroke="#3d3d3d"/>' +
    '<path d="M5 27c0-4 2-6 5.5-6M8 19.7l2.7 1.4-1.6 2.6" fill="none" stroke="#1d5fc9" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
);

/** A window with a blue caption: a window that has no icon of its own (a taskbar button). */
export const WINDOW_ICON = svg(
  '<rect x="3.5" y="5.5" width="25" height="21" rx="1.5" fill="#fff" stroke="#28509c"/>' +
    '<rect x="3.5" y="5.5" width="25" height="6" rx="1.5" fill="#2f6ee0" stroke="#28509c"/>' +
    '<rect x="21" y="7.5" width="5" height="2.5" rx=".5" fill="#e4572e"/>',
);
