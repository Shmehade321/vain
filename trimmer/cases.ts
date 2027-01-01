// Shared by the TypeScript tests for both versions of the trimmer.
const n = (k: number, f = (i: number): string => 'line ' + i) => Array.from({ length: k }, (_, i) => f(i)).join('\n') + '\n'
export const cases: Record<string, string> = {
  empty: '',
  'one line without a newline': 'hello',
  'blank lines': '\n\n\n',
  'just under the edges': n(60),
  'one line over the edges': n(61),
  long: n(500),
  'an error in the middle': n(300, (i) => (i === 150 ? '  TypeError: x is not a function' : 'ok ' + i)),
  'upper case': n(300, (i) => (i === 100 ? 'FATAL' : i === 200 ? 'WARNING: old' : 'ok ' + i)),
  'neighbouring errors': n(300, (i) => ([100, 103, 110].includes(i) ? 'FAIL ' + i : 'ok ' + i)),
  'more problems than the limit': n(2000, (i) => (i % 5 ? 'ok ' + i : 'error ' + i)),
  'a cross mark': n(300, (i) => (i === 150 ? '✗ pays with a card' : '✓ ok ' + i)),
  'one huge line': 'x'.repeat(50_000),
  'a huge line of wide characters': '日本語'.repeat(5_000) + '\n' + n(200),
  'windows line ends': n(200).replaceAll('\n', '\r\n'),
  'invalid at the end': n(100) + 'é',
}
