// Writes a FormDesign as a TypeScript module: `export const <Form> = { ... } as const satisfies FormDesign`,
// with its images imported so that Vite bundles them.

import type { DesignValue, FormDesign } from '../src/forms/design.ts';

const WIDTH = 110;
const IDENT = /^[A-Za-z_$][\w$]*$/;

type Node = DesignValue | readonly Node[] | { readonly [key: string]: Node };

/** A leaf value object of the design (a point, a font, a reference...), always written on one line. */
function isLeaf(v: Node): boolean {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && 'kind' in v;
}

const key = (k: string): string => (IDENT.test(k) ? k : JSON.stringify(k));

/** Formats a value, on one line when it fits and has no multi-line parts. */
function format(v: Node, indent: string, urls: Map<string, string>): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (isLeaf(v)) {
    const leaf = v as Exclude<DesignValue, string | number | boolean | null>;
    const parts = Object.entries(leaf).map(([k, x]) => {
      if (leaf.kind === 'resource' && k === 'url') {
        const id = urls.get(leaf.name);
        if (!id) throw new Error(`no import for resource ${leaf.name}`);
        return `url: ${id}`;
      }
      return `${key(k)}: ${format(x as Node, indent, urls)}`;
    });
    return `{ ${parts.join(', ')} }`;
  }
  const inner = indent + '  ';
  const entries = Array.isArray(v)
    ? v.map((x: Node) => format(x, inner, urls))
    : Object.entries(v).map(([k, x]) => `${key(k)}: ${format(x as Node, inner, urls)}`);
  const [open, close] = Array.isArray(v) ? ['[', ']'] : ['{', '}'];
  if (entries.length === 0) return open + close;
  const oneLine = Array.isArray(v) ? `[${entries.join(', ')}]` : `{ ${entries.join(', ')} }`;
  if (!oneLine.includes('\n') && indent.length + oneLine.length <= WIDTH - 20) return oneLine;
  return `${open}\n${entries.map((e) => `${inner}${e},`).join('\n')}\n${indent}${close}`;
}

/**
 * The module for one form. `header` is its comment lines (without `//`); `imports` maps each resource
 * name to its file, relative to the module.
 */
export function emitFormModule(
  form: FormDesign,
  header: readonly string[],
  imports: ReadonlyMap<string, string>,
): string {
  const urls = new Map<string, string>();
  const importLines: string[] = [];
  [...imports].forEach(([name, path], i) => {
    urls.set(name, `res${i}`);
    importLines.push(`import res${i} from ${JSON.stringify(path)};`);
  });
  return [
    ...header.map((l) => `// ${l}`.trimEnd()),
    '',
    "import type { FormDesign } from '../../forms/design';",
    ...importLines,
    '',
    `export const ${form.name} = ${format(form as unknown as Node, '', urls)} as const satisfies FormDesign;`,
    '',
  ].join('\n');
}

export function emitIndexModule(header: readonly string[], forms: readonly string[]): string {
  return [
    ...header.map((l) => `// ${l}`.trimEnd()),
    '',
    ...forms.map((f) => `export { ${f} } from './${f}';`),
    '',
  ].join('\n');
}
