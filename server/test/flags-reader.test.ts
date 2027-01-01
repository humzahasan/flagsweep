import { expect, test } from 'vitest'
import type { FieldMap } from '../src/config.ts'
import { readerFor } from '../src/flags/index.ts'

const fields: FieldMap = { name: 'key', rollout: 'rollout', addedAt: 'createdAt', changedAt: 'updatedAt', permanent: 'permanent' }
const json = readerFor('flags.json')
const xml = readerFor('flags.xml')

const records = [
  { name: 'a', rollout: 100, addedAt: '2026-01-02', changedAt: '2026-03-04T05:06:07Z', permanent: false },
  { name: 'b', rollout: 0, permanent: true },
  { name: 'c', rollout: 30, permanent: false },
]

test.each([
  ['a root array', `[
    {"key": "a", "rollout": true, "createdAt": "2026-01-02", "updatedAt": "2026-03-04T05:06:07Z"},
    {"key": "b", "rollout": "off", "permanent": true},
    {"key": "c", "rollout": 30}
  ]`],
  ['an object with one array', `{"version": 2, "flags": [
    {"key": "a", "rollout": "on", "createdAt": "2026-01-02", "updatedAt": "2026-03-04T05:06:07Z"},
    {"key": "b", "rollout": false, "permanent": true},
    {"key": "c", "rollout": 30}
  ]}`],
  ['an object keyed by name, with comments', `{
    // checkout
    "a": {"rollout": 100, "createdAt": "2026-01-02", "updatedAt": "2026-03-04T05:06:07Z"},
    "b": {"rollout": 0, "permanent": true},
    "c": {"rollout": 30},
  }`],
])('JSON as %s', (_shape, text) => {
  expect(json.read(text, fields)).toEqual(records)
})

test.each([
  ['attributes', `<?xml version="1.0"?>
<flags>
  <!-- checkout -->
  <flag key="a" rollout="100" createdAt="2026-01-02" updatedAt="2026-03-04T05:06:07Z"/>
  <flag key="b" rollout="off" permanent="true"></flag>
  <flag key="c" rollout="30" />
</flags>`],
  ['child elements', `<config><flags>
  <flag><key>a</key><rollout>true</rollout><createdAt>2026-01-02</createdAt><updatedAt>2026-03-04T05:06:07Z</updatedAt></flag>
  <flag>
    <key> b </key>
    <rollout>0</rollout>
    <permanent>true</permanent>
  </flag>
  <flag key="c"><rollout>30</rollout></flag>
</flags></config>`],
])('XML with %s gives the same records as JSON', (_shape, text) => {
  expect(xml.read(text, fields)).toEqual(records)
})

test('an entry can be a plain value instead of an object', () => {
  const plain = [
    { name: 'a', rollout: 100, permanent: false },
    { name: 'b', rollout: 0, permanent: false },
    { name: 'c', rollout: 30, permanent: false },
  ]
  expect(json.read('{"a": true, "b": false, "c": 30}', fields)).toEqual(plain)
  // The flags are one part of a larger settings file here.
  const settings = '{"env": "production", "urls": {"login": "/in"}, "features": {"a": true, "b": {"rollout": 0}, "c": 30}}'
  expect(json.read(settings, { ...fields, flags: 'features' })).toEqual(plain)
  expect(json.read(`{"web": ${settings}}`, { ...fields, flags: 'web.features' })).toEqual(plain)
  expect(json.read('{"other": [{}], "list": [{"key": "a", "rollout": 100}]}', { ...fields, flags: 'list' })).toEqual([plain[0]])
})

test('field names can be mapped', () => {
  const mapped = { name: 'id', rollout: 'percent' }
  expect(json.read('[{"id": "x", "percent": 5}]', mapped)).toEqual([{ name: 'x', rollout: 5, permanent: false }])
  expect(xml.read('<f><g id="x" percent="5"/></f>', mapped)).toEqual([{ name: 'x', rollout: 5, permanent: false }])
})

test.each([
  [json, '[{"key": "bad-one", "rollout": 101}]', /bad-one.*101/],
  [json, '[{"key": "bad-one", "rollout": "50"}]', /bad-one.*"50"/],
  [json, '[{"key": "bad-one"}]', /bad-one.*rollout/],
  [xml, '<f><flag key="ok" rollout="1"/><flag key="bad-one" rollout="half"/></f>', /bad-one.*half/],
  [xml, '<f><flag key="ok" rollout="1"/><flag key="bad-one"/></f>', /bad-one.*rollout/],
  [json, '[{"key": "bad-one", "rollout": 1, "updatedAt": "last week"}]', /bad-one.*last week/],
  [json, '[{"key": "bad-one", "rollout": 1, "createdAt": "2026-02-31"}]', /bad-one.*2026-02-31/],
  [json, '[{"key": "bad-one", "rollout": 1, "permanent": "yes"}]', /bad-one.*yes/],
  [json, '[{"rollout": 1}]', /no "key"/],
  [json, '[{"key": "two", "rollout": 1}, {"key": "two", "rollout": 2}]', /two.*twice/],
  [json, '{"flags": [', /valid JSON/],
  [json, '{"bad-one": "yes", "ok": true}', /list of flags/],
  [json, '{"env": "production", "features": {"a": true}}', /fields\.flags/],
])('a bad entry is an error that says which and why', (reader, text, message) => {
  expect(() => reader.read(text, fields)).toThrow(message)
})

test('only JSON and XML files can be read', () => {
  expect(() => readerFor('flags.yaml')).toThrow(/JSON or XML/)
})

// ── Removing entries ─────────────────────────────────────────────────────

const jsonFile = `{
  "flags": [
    // the first group
    { "key": "a", "rollout": 100 },
    {
      "key": "b",
      "rollout": 0
    }, // turned off in May

    { "key": "c", "rollout": 30 },
    /* the last one */
    { "key": "d", "rollout": 100 }
  ]
}
`

test.each<[string, string[], string]>([
  ['the first', ['a'], jsonFile.replace('    { "key": "a", "rollout": 100 },\n', '')],
  ['a middle', ['b'], jsonFile.replace('    {\n      "key": "b",\n      "rollout": 0\n    }, // turned off in May', '    // turned off in May')],
  ['the last', ['d'], jsonFile.replace('{ "key": "c", "rollout": 30 },', '{ "key": "c", "rollout": 30 }').replace('    { "key": "d", "rollout": 100 }\n', '')],
  ['adjacent', ['c', 'd'], jsonFile.replace('}, // turned off', '} // turned off').replace('    { "key": "c", "rollout": 30 },\n', '').replace('    { "key": "d", "rollout": 100 }\n', '')],
  ['all', ['a', 'b', 'c', 'd'], `{
  "flags": [
    // the first group
    // turned off in May

    /* the last one */
  ]
}
`],
])('JSON: removing %s entry cuts nothing else', (_which, names, expected) => {
  for (const ending of ['\n', '\r\n']) {
    const after = json.remove(jsonFile.replaceAll('\n', ending), names, fields)
    expect(after).toBe(expected.replaceAll('\n', ending))
    expect(json.read(after, fields).map((r) => r.name)).toEqual(['a', 'b', 'c', 'd'].filter((n) => !names.includes(n)))
  }
})

test.each<[string, string[], string]>([
  ['[{"key":"a","rollout":1},{"key":"b","rollout":1}]', ['b'], '[{"key":"a","rollout":1}]'],
  ['[{"key":"a","rollout":1}, {"key":"b","rollout":1}, {"key":"c","rollout":1}]', ['b', 'c'], '[{"key":"a","rollout":1}]'],
  ['[{"key":"a","rollout":1}, {"key":"b","rollout":1}]', ['a'], '[{"key":"b","rollout":1}]'],
  ['[{"key":"a","rollout":1}, {"key":"b","rollout":1}]', ['a', 'b'], '[]'],
  ['{\n\t"a": {"rollout": 1},\n\t"b": {"rollout": 1},\n}\n', ['b'], '{\n\t"a": {"rollout": 1},\n}\n'],
  ['\uFEFF{\n  "a": {"rollout": 1},\n  "b": {"rollout": 1}\n}', ['b'], '\uFEFF{\n  "a": {"rollout": 1}\n}'],
])('JSON on one line, keyed by name, or with a byte order mark: %s without %s', (text, names, expected) => {
  expect(json.remove(text, names, fields)).toBe(expected)
})

test('JSON: removing plain entries leaves the rest of a settings file as it was', () => {
  const nested = { ...fields, flags: 'features' }
  const text = '{\n\t"env": "production",\n\t"features": {\n\t\t"a": true,\n\t\t"b": false,\n\t\t"c": true\n\t},\n\t"c": "not a flag"\n}\n'
  expect(json.remove(text, ['b'], nested)).toBe(text.replace('\t\t"b": false,\n', ''))
  expect(json.remove(text, ['c'], nested)).toBe(text.replace('"b": false,\n\t\t"c": true\n', '"b": false\n'))
  expect(() => json.read(text, { ...fields, flags: 'toggles' })).toThrow(/no "toggles"/)
  expect(() => json.read('{"features": {"bad-one": "yes"}}', nested)).toThrow(/bad-one.*"yes"/)
})

const xmlFile = `<?xml version="1.0"?>
<flags>
  <!-- the first group -->
  <flag key="a" rollout="100"/>
  <flag>
    <key>b</key>
    <rollout>0</rollout>
  </flag> <!-- turned off in May -->

  <flag key="c" rollout="30"></flag>
  <flag key="d" rollout="100" />
</flags>
`

test.each<[string, string[], string]>([
  ['the first', ['a'], xmlFile.replace('  <flag key="a" rollout="100"/>\n', '')],
  ['a middle', ['b'], xmlFile.replace('  <flag>\n    <key>b</key>\n    <rollout>0</rollout>\n  </flag> ', '  ')],
  ['the last', ['d'], xmlFile.replace('  <flag key="d" rollout="100" />\n', '')],
  ['adjacent', ['c', 'd'], xmlFile.replace('  <flag key="c" rollout="30"></flag>\n  <flag key="d" rollout="100" />\n', '')],
  ['all', ['a', 'b', 'c', 'd'], '<?xml version="1.0"?>\n<flags>\n  <!-- the first group -->\n  <!-- turned off in May -->\n\n</flags>\n'],
])('XML: removing %s entry cuts nothing else', (_which, names, expected) => {
  for (const ending of ['\n', '\r\n']) {
    expect(xml.remove(xmlFile.replaceAll('\n', ending), names, fields)).toBe(expected.replaceAll('\n', ending))
  }
})

test('XML on one line', () => {
  expect(xml.remove('<f><g key="a" rollout="1"/><g key="b" rollout="1"/></f>', ['a'], fields)).toBe('<f><g key="b" rollout="1"/></f>')
})
