// Reads a form's InitializeComponent, as the decompilation's C++/CLI designer code writes it (branch
// vs2010), into a FormDesign. Every statement must be one this file knows: anything else is an error,
// so nothing the designer sets is dropped without notice.

import type { DesignCall, DesignValue, FormDesign } from '../src/forms/design.ts';

export class DesignerError extends Error {}

/** InitializeComponent's body: its statements, with the line each starts on (1-based). */
export interface MethodBody {
  readonly start: number;
  readonly end: number;
  readonly statements: readonly { readonly line: number; readonly text: string }[];
}

type MutableForm = {
  name: string;
  props: Record<string, DesignValue>;
  controls: string[];
  events: Record<string, string>;
  calls: DesignCall[];
};
type MutableComponent = {
  type: string;
  namespace: string;
  args: DesignValue[];
  props: Record<string, DesignValue>;
  controls: string[];
  collections: Record<string, DesignValue[]>;
  events: Record<string, string>;
  calls: DesignCall[];
};

/** Layout bookkeeping calls, which change nothing the runtime needs. */
const IGNORED_CALLS = new Set(['SuspendLayout', 'ResumeLayout', 'PerformLayout']);

/** Finds `void InitializeComponent(void)` in a header and splits its body into statements. */
export function extractInitializeComponent(source: string): MethodBody {
  const lines = source.split(/\r?\n/);
  const decl = lines.findIndex((l) => /\bvoid InitializeComponent\(void\)/.test(l));
  if (decl < 0) throw new DesignerError('InitializeComponent not found');
  let depth = 0;
  let opened = false;
  let end = -1;
  for (let i = decl; i < lines.length && end < 0; i++) {
    for (const ch of stripStrings(lines[i] ?? '')) {
      if (ch === '{') {
        depth++;
        opened = true;
      } else if (ch === '}') {
        depth--;
        if (opened && depth === 0) end = i;
      }
    }
  }
  if (end < 0) throw new DesignerError('InitializeComponent has no closing brace');

  const statements: { line: number; text: string }[] = [];
  let acc = '';
  let accLine = 0;
  for (let i = decl + 1; i < end; i++) {
    const t = (lines[i] ?? '').trim();
    if (!acc && (t === '' || t === '{' || t.startsWith('//'))) continue;
    if (!acc) accLine = i + 1;
    acc += (acc ? ' ' : '') + t;
    if (stripStrings(acc).trimEnd().endsWith(';')) {
      statements.push({ line: accLine, text: acc });
      acc = '';
    }
  }
  if (acc) throw new DesignerError(`line ${accLine}: statement without a semicolon: ${acc}`);
  return { start: decl + 1, end: end + 1, statements };
}

/** The text with string literals' contents blanked, for finding braces, commas and semicolons. */
function stripStrings(s: string): string {
  return s.replace(/"(?:[^"\\]|\\.)*"/g, (m) => '"' + ' '.repeat(m.length - 2) + '"');
}

/** Splits an argument list at its top-level commas. */
export function splitArgs(s: string): string[] {
  // `->` is not a closing angle bracket.
  const blanked = stripStrings(s).replace(/->/g, '  ');
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < blanked.length; i++) {
    const ch = blanked[i];
    if (ch === '(' || ch === '<' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === '>' || ch === ']' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) {
      out.push(s.slice(from, i).trim());
      from = i + 1;
    }
  }
  const last = s.slice(from).trim();
  if (last || out.length) out.push(last);
  return out;
}

const ESCAPES: Record<string, string> = {
  n: '\n',
  r: '\r',
  t: '\t',
  '\\': '\\',
  '"': '"',
  "'": "'",
  '0': '\0',
};

/** A C string literal's text (one literal, quotes included). */
export function unescapeC(literal: string): string {
  return literal.slice(1, -1).replace(/\\(x[0-9a-fA-F]{1,2}|.)/g, (_, e: string) => {
    if (e[0] === 'x') return String.fromCharCode(parseInt(e.slice(1), 16));
    const r = ESCAPES[e];
    if (r === undefined) throw new DesignerError(`unknown escape \\${e}`);
    return r;
  });
}

const lastSegment = (path: string): string => path.slice(path.lastIndexOf('::') + 2);
const namespaceOf = (path: string): string => path.slice(0, path.lastIndexOf('::')).replace(/::/g, '.');

/** One value expression of the designer code. */
export function parseValue(text: string): DesignValue {
  const s = text.trim();
  let m: RegExpMatchArray | null;

  if (/^"(?:[^"\\]|\\.)*"(?:\s*"(?:[^"\\]|\\.)*")*$/.test(s)) {
    return [...s.matchAll(/"(?:[^"\\]|\\.)*"/g)].map((l) => unescapeC(l[0])).join('');
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'nullptr') return null;
  if ((m = s.match(/^(-?\d+(?:\.\d+)?)F?$/))) return Number(m[1]);
  if ((m = s.match(/^\((?:System::)?(?:Byte|Int32|Int16|Single)\)\s*(-?\d+(?:\.\d+)?)F?$/)))
    return Number(m[1]);
  if ((m = s.match(/^this->(\w+)$/))) return { kind: 'ref', name: m[1]! };
  if ((m = s.match(/^\(safe_cast<[\w:]+\^\s*>\(resources->GetObject\(("(?:[^"\\]|\\.)*")\)\)\)$/))) {
    return { kind: 'resource', name: unescapeC(m[1]!), url: '' };
  }
  if ((m = s.match(/^([\w:]+)::typeid$/))) return { kind: 'typeof', type: lastSegment(m[1]!) };
  if ((m = s.match(/^System::Drawing::(Point|Size)\((.*)\)$/))) {
    const [a, b, ...rest] = splitArgs(m[2]!).map(parseValue);
    if (typeof a !== 'number' || typeof b !== 'number' || rest.length)
      throw new DesignerError(`bad ${m[1]}: ${s}`);
    return m[1] === 'Point' ? { kind: 'point', x: a, y: b } : { kind: 'size', width: a, height: b };
  }
  if ((m = s.match(/^gcnew ([\w:]+)\((.*)\)$/))) {
    const args = splitArgs(m[2]!).map(parseValue);
    if (m[1] === 'System::Drawing::Font') {
      const [family, size, style, unit, charset] = args;
      if (
        typeof family !== 'string' ||
        typeof size !== 'number' ||
        !isMember(style, 'FontStyle') ||
        !isMember(unit, 'GraphicsUnit') ||
        typeof charset !== 'number' ||
        args.length !== 5
      ) {
        throw new DesignerError(`unrecognised Font: ${s}`);
      }
      return { kind: 'font', family, size, style: style.name, unit: unit.name, charset };
    }
    return { kind: 'new', type: lastSegment(m[1]!), args };
  }
  if ((m = s.match(/^((?:\w+::)+)(\w+)$/))) {
    return { kind: 'member', type: lastSegment(m[1]!.slice(0, -2)), name: m[2]! };
  }
  throw new DesignerError(`unrecognised value: ${s}`);
}

function isMember(
  v: DesignValue | undefined,
  type: string,
): v is { kind: 'member'; type: string; name: string } {
  return typeof v === 'object' && v !== null && v.kind === 'member' && v.type === type;
}

/** Parses a form's InitializeComponent. `file` is recorded as the design's source. */
export function parseForm(name: string, source: string, file: string): FormDesign {
  if (/=\s*new\s+System::Windows::Forms::|\bS"/.test(source)) {
    throw new DesignerError(
      `${file} is Managed C++ (the decompilation's master branch); check out its vs2010 branch (C++/CLI)`,
    );
  }
  const body = extractInitializeComponent(source);
  const form: MutableForm = {
    name,
    props: {},
    controls: [],
    events: {},
    calls: [],
  };
  const components: Record<string, MutableComponent> = {};
  const temps = new Map<string, DesignValue[]>();
  const errors: string[] = [];

  const component = (n: string, line: number): MutableComponent => {
    const c = components[n];
    if (!c) throw new DesignerError(`line ${line}: ${n} is used before it is created`);
    return c;
  };
  const setProp = (
    props: Record<string, DesignValue>,
    key: string,
    value: DesignValue,
    where: string,
  ): void => {
    if (key in props) errors.push(`${where}: ${key} set twice`);
    props[key] = value;
  };

  for (const { line, text } of body.statements) {
    let m: RegExpMatchArray | null;
    try {
      if (/^System::Resources::(?:Component)?ResourceManager\^\s+resources = gcnew /.test(text)) continue;
      if (
        /^\(safe_cast<System::ComponentModel::ISupportInitialize\^\s*>\(this->\w+\)\)->(?:Begin|End)Init\(\);$/.test(
          text,
        )
      ) {
        continue;
      }
      if ((m = text.match(/^array<.+>\^ (__mcTemp__\d+) = gcnew array<.+>\((\d+)\);$/))) {
        temps.set(m[1]!, new Array<DesignValue>(Number(m[2])).fill(null));
        continue;
      }
      if ((m = text.match(/^(__mcTemp__\d+)\[(\d+)\] = (.+);$/))) {
        const arr = temps.get(m[1]!);
        const i = Number(m[2]);
        if (!arr || i >= arr.length) throw new DesignerError(`${m[1]}[${i}] outside its array`);
        arr[i] = parseValue(m[3]!);
        continue;
      }
      if ((m = text.match(/^this->Controls->Add\(this->(\w+)\);$/))) {
        component(m[1]!, line);
        form.controls.push(m[1]!);
        continue;
      }
      if ((m = text.match(/^this->(\w+) = gcnew ((?!System::Drawing::)[\w:]+)\((.*)\);$/))) {
        if (components[m[1]!]) throw new DesignerError(`${m[1]} created twice`);
        components[m[1]!] = {
          type: lastSegment(m[2]!),
          namespace: namespaceOf(m[2]!),
          args: m[3] ? splitArgs(m[3]).map(parseValue) : [],
          props: {},
          controls: [],
          collections: {},
          events: {},
          calls: [],
        };
        continue;
      }
      if ((m = text.match(/^this->(\w+)->Controls->Add\(this->(\w+)\);$/))) {
        component(m[2]!, line);
        component(m[1]!, line).controls.push(m[2]!);
        continue;
      }
      if ((m = text.match(/^this->(\w+)->(\w+)->AddRange\((__mcTemp__\d+)\);$/))) {
        const arr = temps.get(m[3]!);
        if (!arr) throw new DesignerError(`unknown array ${m[3]}`);
        const c = component(m[1]!, line);
        if (c.collections[m[2]!]) throw new DesignerError(`${m[1]}.${m[2]} filled twice`);
        c.collections[m[2]!] = arr;
        continue;
      }
      if ((m = text.match(/^this->(\w+)->(\w+) \+= gcnew [\w:]+\(this, &\w+::(\w+)\);$/))) {
        setEvent(component(m[1]!, line).events, m[2]!, m[3]!, `line ${line}`, errors);
        continue;
      }
      if ((m = text.match(/^this->(\w+) \+= gcnew [\w:]+\(this, &\w+::(\w+)\);$/))) {
        setEvent(form.events, m[1]!, m[2]!, `line ${line}`, errors);
        continue;
      }
      if ((m = text.match(/^this->(\w+)->(\w+) = (.+);$/))) {
        setProp(component(m[1]!, line).props, m[2]!, parseValue(m[3]!), `line ${line}: ${m[1]}`);
        continue;
      }
      if ((m = text.match(/^this->(\w+) = (.+);$/))) {
        setProp(form.props, m[1]!, parseValue(m[2]!), `line ${line}: the form`);
        continue;
      }
      if ((m = text.match(/^this->(\w+)->(\w+)\((.*)\);$/))) {
        const c = component(m[1]!, line);
        if (!IGNORED_CALLS.has(m[2]!))
          c.calls.push({ method: m[2]!, args: m[3] ? splitArgs(m[3]).map(parseValue) : [] });
        continue;
      }
      if ((m = text.match(/^this->(\w+)\((.*)\);$/))) {
        if (!IGNORED_CALLS.has(m[1]!))
          form.calls.push({ method: m[1]!, args: m[2] ? splitArgs(m[2]).map(parseValue) : [] });
        continue;
      }
      errors.push(`line ${line}: unrecognised statement: ${text}`);
    } catch (e) {
      if (!(e instanceof DesignerError)) throw e;
      errors.push(`line ${line}: ${e.message}`);
    }
  }

  // Every reference must name a component, and every control must have one parent.
  const parents = new Map<string, string>();
  const addParent = (child: string, parent: string): void => {
    const prev = parents.get(child);
    if (prev) errors.push(`${child} is added to both ${prev} and ${parent}`);
    parents.set(child, parent);
  };
  form.controls.forEach((c) => addParent(c, 'the form'));
  for (const [n, c] of Object.entries(components)) c.controls.forEach((child) => addParent(child, n));
  const checkRefs = (v: DesignValue, where: string): void => {
    if (typeof v !== 'object' || v === null) return;
    if (v.kind === 'ref' && !components[v.name]) errors.push(`${where}: reference to unknown ${v.name}`);
    if (v.kind === 'new') v.args.forEach((a) => checkRefs(a, where));
  };
  for (const [n, c] of Object.entries(components)) {
    [
      ...c.args,
      ...Object.values(c.props),
      ...Object.values(c.collections).flat(),
      ...c.calls.flatMap((k) => k.args),
    ].forEach((v) => checkRefs(v, n));
  }
  Object.values(form.props).forEach((v) => checkRefs(v, 'the form'));
  form.calls.flatMap((k) => k.args).forEach((v) => checkRefs(v, 'the form'));

  if (form.props['Name'] !== name)
    errors.push(`the form's Name is ${JSON.stringify(form.props['Name'])}, not ${name}`);
  if (errors.length) throw new DesignerError(`${file}:\n  ${errors.join('\n  ')}`);
  return { ...form, source: { file, lines: [body.start, body.end] }, components };
}

function setEvent(
  events: Record<string, string>,
  event: string,
  handler: string,
  where: string,
  errors: string[],
): void {
  if (event in events) errors.push(`${where}: ${event} hooked twice`);
  events[event] = handler;
}

/** Every resource value in a design, in the order they appear. */
export function resourcesOf(form: FormDesign): string[] {
  const names: string[] = [];
  const visit = (v: DesignValue): void => {
    if (typeof v !== 'object' || v === null) return;
    if (v.kind === 'resource' && !names.includes(v.name)) names.push(v.name);
    if (v.kind === 'new') v.args.forEach(visit);
  };
  Object.values(form.props).forEach(visit);
  for (const c of Object.values(form.components)) {
    [
      ...c.args,
      ...Object.values(c.props),
      ...Object.values(c.collections).flat(),
      ...c.calls.flatMap((k) => k.args),
    ].forEach(visit);
  }
  return names;
}
