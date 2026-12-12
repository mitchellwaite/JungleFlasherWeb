// System.IO.Path's GetFileName and GetDirectoryName on Windows paths, for the paths the original keeps as text (the
// files it saved or loaded). A browser has only a file's name, so these mostly see names without a directory.

/** Path::GetFileName: what follows the last \, / or : ("" for none). */
export function GetFileName(path: string): string {
  const cut = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'), path.lastIndexOf(':'));
  return path.slice(cut + 1);
}

/** Path::GetDirectoryName: the path without its file name ("" where there is none: a bare name or a root). */
export function GetDirectoryName(path: string): string {
  const cut = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  if (cut < 0) return '';
  // "C:\file" is in the root "C:\", which keeps its separator.
  if (cut === 2 && path[1] === ':') return path.slice(0, 3);
  return path.slice(0, cut);
}
