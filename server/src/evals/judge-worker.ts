// Renders two copies of a component side by side and reports where they behave differently.
//
// The second copy is code that a model wrote, so this runs in its own locked-down process: no
// environment (so no keys), and no access to files. It imports nothing, and gets the code on stdin.
// Node runs this file directly, so it can only use TypeScript syntax that Node can strip.

type Flags = Record<string, boolean>
/** Compiled CommonJS by path, such as "src/App.jsx". */
type Side = Record<string, string>
type Input = { component: string; before: Side; after: Side; flags: Flags; forced: Flags; neighbor: string | null }

type Element = { $$el: true; type: unknown; props: Record<string, unknown>; key: unknown }
type Node = string | { tag: string; props: Record<string, unknown>; children: Node[] }
type Action = { name: string; run: () => void }
type Factory = (require: (wanted: string) => unknown, module: { exports: Record<string, unknown> }, exports: unknown) => void

// A screen is made for every action, so each file is compiled once and reused.
const factories = new Map<string, Factory>()
const factory = (code: string): Factory => {
  const known = factories.get(code) ?? (new Function('require', 'module', 'exports', code) as Factory)
  factories.set(code, known)
  return known
}

const Fragment = Symbol('Fragment')
const element = (type: unknown, props: Record<string, unknown>, key?: unknown): Element => ({ $$el: true, type, props: props ?? {}, key })
const isElement = (value: unknown): value is Element => typeof value === 'object' && value !== null && '$$el' in value
const plain = (value: unknown): string =>
  JSON.stringify(value, (_, v) => (v instanceof Set ? [...v] : typeof v === 'function' ? 'function' : v)) ?? 'undefined'

/** A few orders from the frozen app, the same for both copies. */
let sample: Record<string, unknown>[] | undefined

/** One mounted copy of the component, with its own state, storage and record of what it did. */
class Screen {
  readonly log: string[] = []
  private readonly slots = new Map<string, unknown>()
  private readonly effects = new Map<string, { deps: unknown[] | undefined; cleanup: unknown }>()
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>()
  private pending: { id: string; fn: () => unknown; deps: unknown[] | undefined }[] = []
  private readonly asked: Set<string>
  private path = ''
  private hook = 0
  private dirty = false
  tree: Node[] = []
  private readonly render: () => Element

  constructor(side: Side, component: string, flags: Flags, variant: Variant, asked: Set<string>) {
    this.asked = asked
    const stored = new Map<string, string>()
    const spy = (name: string) => (...args: unknown[]) => void this.log.push(`${name}(${args.map(plain).join(', ')})`)
    const listen = {
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(listener))
      },
      removeEventListener: (type: string, listener: (event: unknown) => void) => void this.listeners.get(type)?.delete(listener),
    }
    const globals: Record<string, unknown> = {
      document: { ...listen, documentElement: { dataset: {} }, activeElement: { focus: spy('focus the last element') } },
      window: { ...listen, innerHeight: 800, print: spy('print') },
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => {
          stored.set(key, String(value))
          this.log.push(`store ${key} ${value}`)
        },
      },
      navigator: { clipboard: { writeText: spy('copy') } },
    }
    for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true })

    const react = {
      Fragment,
      StrictMode: Fragment,
      createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) =>
        element(type, { ...props, ...(children.length ? { children: children.length === 1 ? children[0] : children } : {}) }, props?.key),
      useState: (initial: unknown) => {
        const id = this.slot()
        if (!this.slots.has(id)) this.slots.set(id, typeof initial === 'function' ? (initial as () => unknown)() : initial)
        const set = (next: unknown) => {
          const value = typeof next === 'function' ? (next as (old: unknown) => unknown)(this.slots.get(id)) : next
          if (!Object.is(value, this.slots.get(id))) this.dirty = true
          this.slots.set(id, value)
        }
        return [this.slots.get(id), set]
      },
      useRef: (initial: unknown) => {
        const id = this.slot()
        if (!this.slots.has(id)) this.slots.set(id, { current: initial })
        return this.slots.get(id)
      },
      useMemo: (make: () => unknown) => make(),
      useCallback: (fn: unknown) => fn,
      useId: () => this.slot(),
      useEffect: (fn: () => unknown, deps?: unknown[]) => void this.pending.push({ id: this.slot(), fn, deps }),
      useLayoutEffect: (fn: () => unknown, deps?: unknown[]) => void this.pending.push({ id: this.slot(), fn, deps }),
    }
    const jsx = { Fragment, jsx: element, jsxs: element, jsxDEV: element }
    const flag = (name: string) => {
      this.asked.add(name)
      return flags[name] ?? false
    }

    const loaded = new Map<string, Record<string, unknown>>()
    const load = (path: string): Record<string, unknown> => {
      const known = loaded.get(path)
      if (known) return known
      if (path.endsWith('flags/useFlag.js')) return { useFlag: flag }
      const code = side[path]
      if (code === undefined) throw new Error(`There is no file ${path}`)
      const module = { exports: {} as Record<string, unknown> }
      loaded.set(path, module.exports)
      const require = (wanted: string) => {
        if (wanted === 'react') return react
        if (wanted === 'react/jsx-runtime') return jsx
        if (wanted.endsWith('.css')) return {}
        const parts = path.split('/').slice(0, -1)
        for (const part of wanted.split('/')) {
          if (part === '..') parts.pop()
          else if (part !== '.') parts.push(part)
        }
        return load(parts.join('/'))
      }
      factory(code)(require, module, module.exports)
      // Saving and printing files can't happen here, so note that they were asked for.
      if (path.endsWith('lib/exportFiles.js')) {
        for (const name of ['downloadCsv', 'printOrders', 'printSheet']) Object.defineProperty(module.exports, name, { value: spy(name) })
      }
      loaded.set(path, module.exports)
      return module.exports
    }

    sample ??= (load('src/data/orders.js').orders as Record<string, unknown>[]).slice(0, 4)
    const orders = sample
    const main = load(component).default
    const props = variant.props(orders, spy)
    this.render = () => element(main, props)
    this.settle()
  }

  private slot(): string {
    return `${this.path}#${this.hook++}`
  }

  private build(value: unknown, path: string, into: Node[]): void {
    if (value === null || value === undefined || typeof value === 'boolean' || value === '') return
    if (Array.isArray(value)) return value.forEach((each, i) => this.build(each, `${path}.${isElement(each) && each.key != null ? String(each.key) : i}`, into))
    if (!isElement(value)) {
      // Neighbouring pieces of text look the same however the code split them.
      if (typeof into.at(-1) === 'string') into[into.length - 1] += String(value)
      else into.push(String(value))
      return
    }
    const { type, props } = value
    if (type === Fragment) return this.build(props.children, `${path}.f`, into)
    if (typeof type === 'function') {
      this.path = `${path}/${type.name}`
      this.hook = 0
      return this.build(type(props), this.path, into)
    }
    const children: Node[] = []
    this.build(props.children, `${path}/${String(type)}`, children)
    const ref = props.ref as { current: unknown } | undefined
    if (ref && typeof ref === 'object') ref.current ??= this.fakeElement(String(type))
    into.push({ tag: String(type), props, children })
  }

  private fakeElement(tag: string) {
    const note = (what: string) => () => void this.log.push(`${what} on <${tag}>`)
    let top = 0
    const log = this.log
    return {
      focus: note('focus'),
      showModal: note('showModal'),
      close: note('close'),
      contains: () => false,
      addEventListener: () => {},
      removeEventListener: () => {},
      get scrollTop() { return top },
      set scrollTop(value: number) {
        top = value
        log.push(`scroll <${tag}> to ${value}`)
      },
    }
  }

  /** Renders and runs effects until nothing changes. */
  private settle(): void {
    for (let round = 0; round < 5; round++) {
      this.dirty = false
      this.pending = []
      this.tree = []
      this.build(this.render(), '', this.tree)
      for (const { id, fn, deps } of this.pending) {
        const last = this.effects.get(id)
        if (last && deps && last.deps && deps.length === last.deps.length && deps.every((d, i) => Object.is(d, last.deps![i]))) continue
        if (typeof last?.cleanup === 'function') last.cleanup()
        this.effects.set(id, { deps, cleanup: fn() })
      }
      if (!this.dirty) return
    }
  }

  /** Everything a person could do to this screen. */
  actions(): Action[] {
    const found: Action[] = []
    const moves: ((event: unknown) => void)[] = []
    const event = (more: Record<string, unknown> = {}) => ({
      preventDefault() {},
      stopPropagation() {},
      target: { value: '50', checked: true, closest: () => null },
      currentTarget: {
        setPointerCapture() {},
        addEventListener: (type: string, listener: (e: unknown) => void) => type === 'pointermove' && moves.push(listener),
        removeEventListener() {},
      },
      pointerId: 1,
      clientX: 0,
      key: 'Enter',
      ...more,
    })
    const walk = (node: Node) => {
      if (typeof node === 'string') return
      for (const [name, handler] of Object.entries(node.props)) {
        if (!/^on[A-Z]/.test(name) || typeof handler !== 'function') continue
        const what = `${name} of <${node.tag}> "${String(node.props['aria-label'] ?? text(node)).slice(0, 40)}"`
        if (name === 'onKeyDown') {
          for (const key of ['ArrowLeft', 'ArrowRight']) found.push({ name: `${what} (${key})`, run: () => handler(event({ key })) })
        } else if (name === 'onPointerDown') {
          found.push({
            name: what,
            run: () => {
              moves.length = 0
              handler(event())
              for (const move of moves) move(event({ clientX: 40 }))
            },
          })
        } else found.push({ name: what, run: () => handler(event()) })
      }
      node.children.forEach(walk)
    }
    this.tree.forEach(walk)
    for (const [type, listeners] of this.listeners) {
      if (type !== 'keydown' && type !== 'pointerdown') continue
      found.push({
        name: type === 'keydown' ? 'pressing Escape' : 'pressing outside',
        run: () => listeners.forEach((listener) => listener(event({ type, key: 'Escape' }))),
      })
    }
    return found
  }

  act(action: Action): void {
    action.run()
    this.settle()
  }

  lines(): string[] {
    const out: string[] = []
    const print = (node: Node, depth: string) => {
      if (typeof node === 'string') return out.push(`${depth}"${node}"`)
      const attributes = Object.entries(node.props).sort(([a], [b]) => a.localeCompare(b)).flatMap(([name, value]) => {
        if (name === 'children' || name === 'ref' || name === 'key') return []
        if (typeof value === 'function') return [name]
        // React leaves these out of the page, so writing them or not is the same thing.
        if ((value === undefined || value === null || value === false) && !/^(aria-|data-|checked$)/.test(name)) return []
        if (name === 'className') value = String(value).split(/\s+/).filter(Boolean).sort().join(' ')
        return [`${name}=${plain(value)}`]
      })
      out.push(`${depth}<${[node.tag, ...attributes].join(' ')}>`)
      for (const child of node.children) print(child, `${depth}  `)
    }
    for (const node of this.tree) print(node, '')
    return out
  }
}

const text = (node: Node): string => (typeof node === 'string' ? node : node.children.map(text).join(''))

// ── What to show each component ──────────────────────────────────────────

type Spy = (name: string) => (...args: unknown[]) => void
type Variant = { name: string; props: (orders: Record<string, unknown>[], spy: Spy) => Record<string, unknown> }

const table = (name: string, rows: number, picked: number, open = false): Variant => ({
  name,
  props: (orders, spy) => ({
    view: { rows: orders.slice(0, rows), query: { page: 1, sortKey: 'placedAt', sortDir: 'desc' }, sortBy: spy('sortBy') },
    selection: {
      selected: new Set(orders.slice(0, picked).map((o) => o.id)),
      toggle: spy('toggle'),
      selectOnly: spy('selectOnly'),
      setMany: spy('setMany'),
    },
    density: open ? 'compact' : 'comfortable',
    openId: open ? orders[0]!.id : null,
    onOpen: spy('onOpen'),
  }),
})

const panel = (status: string): Variant => ({
  name: `an order that is ${status}`,
  props: (orders, spy) => ({ order: { ...orders[0], status }, orders: [orders[0], { ...orders[1], email: orders[0]!.email }], onOpen: spy('onOpen'), onClose: spy('onClose') }),
})

const exporting = (name: string, count: number, hasSelection: boolean): Variant => ({
  name,
  props: (orders) => ({ orders: orders.slice(0, count), hasSelection }),
})

const variants: Record<string, Variant[]> = {
  'OrdersTable.jsx': [
    table('three rows', 3, 0),
    table('one row picked and open', 3, 1, true),
    table('every row picked', 3, 3),
    table('no rows', 0, 0),
  ],
  'DetailsPanel.jsx': [panel('pending'), panel('delivered')],
  'ExportControl.jsx': [exporting('nothing picked', 3, false), exporting('two orders picked', 2, true), exporting('no orders', 0, false)],
}

// ── Comparing ────────────────────────────────────────────────────────────

/** The first place two screens differ, in words, or null. */
function compare(input: Input, variant: Variant, flags: Flags, label: string, asked: Set<string>, tryActions = true): string | null {
  const open = (side: Side) => new Screen(side, input.component, { ...flags, ...input.forced }, variant, side === input.before ? asked : new Set())
  const differ = (before: Screen, after: Screen, when: string) => {
    for (const [what, a, b] of [['the page', before.lines(), after.lines()], ['what happens', before.log, after.log]] as const) {
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (a[i] !== b[i]) {
          const show = (line: string | undefined) => (line === undefined ? 'nothing' : line.trim().slice(0, 140))
          return `With ${label}${when}, ${what} should have ${show(a[i])} but has ${show(b[i])}.`
        }
      }
    }
    return null
  }
  /** Does the same things on both copies from the start, then compares them. */
  const replay = (steps: number[]) => {
    // Each copy sets up its own globals, so one has to be finished before the next is made.
    const play = (side: Side) => {
      const screen = open(side)
      const names: string[] = []
      let count = 0
      for (const step of steps) {
        const actions = screen.actions()
        count = actions.length
        const action = actions[step]
        if (action) {
          names.push(action.name)
          screen.act(action)
        }
      }
      return { screen, names, grew: screen.actions().length !== count }
    }
    const before = play(input.before)
    const after = play(input.after)
    return { ...before, difference: differ(before.screen, after.screen, before.names.length ? `, after ${before.names.join(' then ')}` : '') }
  }

  const start = replay([])
  if (start.difference || !tryActions) return start.difference
  const first = start.screen.actions().length
  for (let i = 0; i < first; i++) {
    const one = replay([i])
    if (one.difference) return one.difference
    // Something opened, such as a menu, so try what it brought too.
    if (!one.grew) continue
    for (let j = 0; j < one.screen.actions().length; j++) {
      const two = replay([i, j])
      if (two.difference) return two.difference
    }
  }
  return null
}

function judge(input: Input): { behaviour: string | null; neighbor: string | null } {
  const set = variants[input.component.split('/').at(-1)!]!
  const attempt = (variant: Variant, flags: Flags, label: string, asked = new Set<string>(), tryActions = true) => {
    try {
      return compare(input, variant, flags, label, asked, tryActions)
    } catch (error) {
      return `With ${label}, the code stops with an error: ${(error as Error).message}`
    }
  }

  // Which flags the original reads here decides what to vary.
  const asked = new Set<string>()
  let behaviour: string | null = null
  for (const variant of set) behaviour ??= attempt(variant, input.flags, variant.name, asked)

  const others = [...asked].filter((name) => !(name in input.forced) && name !== input.neighbor)
  const all = (on: boolean) => ({ ...input.flags, ...Object.fromEntries(others.map((name) => [name, on])) })
  const mixes: [string, Flags][] = [
    ['every other flag on', all(true)],
    ['every other flag off', all(false)],
    ...others.map((name): [string, Flags] => [`${name} ${input.flags[name] ? 'off' : 'on'}`, { ...input.flags, [name]: !input.flags[name] }]),
  ]
  // What can be done on the screen was tried above, so for these mixes the page itself is enough.
  for (const [label, flags] of mixes) behaviour ??= attempt(set[0]!, flags, `${set[0]!.name} and ${label}`, undefined, false)

  let neighbor: string | null = null
  if (input.neighbor) {
    for (const on of [true, false]) {
      for (const variant of set.slice(0, 2)) neighbor ??= attempt(variant, { ...input.flags, [input.neighbor]: on }, `${input.neighbor} ${on ? 'on' : 'off'}`)
    }
  }
  return { behaviour, neighbor }
}

let body = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (part) => (body += part))
process.stdin.on('end', () => process.stdout.write(JSON.stringify(judge(JSON.parse(body) as Input))))
