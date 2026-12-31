/*
WHAT: Checks for bugs, and then benchmarks to check for performance issues
USAGE: npm test / node test/test.js / serve the repo over HTTP and open test/test.html

HOW TO WRITE TESTS:
  // matches must not get better
  test('APPLES',      'app', 'l', 'E',               null,     'xxx')
  //    target         ...matches...               after null must not match

  testStrict('a bc', 'bc') // must be a strict match
  testSimple('abc', 'bc') // must be a simple match
  testNomatch('abc', 'cba') // must not match
  assert(true, 'my err msg') // must be truthy
*/

// import / setup
const isNode = typeof window === 'undefined'
const testdataFiles = {
  pokemon: './pokemon.json',
  urls_and_titles: './urls_and_titles.json',
  steam_games: './steam_games.json',
  ue4_files: './ue4_files.json',
}
const readFile = isNode ? (await import('node:fs/promises')).readFile : null
const testdata = Object.fromEntries(await Promise.all(
  Object.entries(testdataFiles).map(async ([key, file]) => {
    const url = new URL(file, import.meta.url)
    if(isNode) return [key, JSON.parse(await readFile(url, 'utf8'))]

    const response = await fetch(url)
    if(!response.ok) throw new Error(`Could not load ${file}: ${response.status} ${response.statusText}`)
    return [key, await response.json()]
  })
))

const useMinified = isNode && process.argv[2] === 'min'
const modulePath = useMinified ? '../fuzzysort.min.js' : '../fuzzysort.js'
const {default: fuzzysortApi} = await import(modulePath)
// Most regression tests predate the filtering defaults and need every match.
const fuzzysort = {
  ...fuzzysortApi,
  go(search, targets, options) {
    return fuzzysortApi.go(search, targets, {threshold: 0, limit: 0, ...options})
  },
}

// config
const config = {
  fuzzyoptions: {limit: 100/*limit 100 for browser because our rendering code is too slow to render more..*/},
  benchtime: 250,
}

// load testdata into prepared collections and objects
let testdata_prepared = {}; let testdata_obj = {}
{
  for(const key of Object.keys(testdata)) {
    const first = testdata[key][0]
    const keys = first && typeof first === 'object' ? Object.keys(first) : null
    testdata_prepared[key] = fuzzysort.snapshot(testdata[key], keys ? {keys} : undefined)
  }
  for(const key of Object.keys(testdata)) {
    testdata_obj[key] = new Array(testdata[key].length)
    for(let i = testdata[key].length-1; i>=0; i-=1) testdata_obj[key][i] = {str: testdata[key][i], alt: testdata[key][i]}
  }
}

if(!isNode) Object.assign(globalThis, {fuzzysort, testdata, testdata_prepared})



// main
setTimeout(async function() {
  testOrdering()
  await tests()

  if(assert.count==0/*no asserts were run*/) console.log('testing is disabled!')
  else if(!assert.failed) console.log('all tests passed')
  else if(isNode) process.exitCode = 1

  if(isNode) await benchmarks() // Only bench on node. Don't want the demo to freeze
})






async function tests() {

  { // defaults filter weak matches and cap results
    var exactTargets = Array(12).fill('a')
    var defaultResults = fuzzysortApi.go('a', exactTargets)
    assert(defaultResults.length === 10 && defaultResults.total === 12, 'default limit')
    assert(fuzzysortApi.go('', exactTargets).length === 10, 'default limit with empty search')

    var defaultSnapshotResults = fuzzysortApi.go('a', fuzzysortApi.snapshot(exactTargets))
    assert(defaultSnapshotResults.length === 10 && defaultSnapshotResults.total === 12, 'snapshot default limit')

    var weakTargets = [{a:'the wordsup is in here but not well'}]
    assert(fuzzysortApi.go('sup', weakTargets, {key:'a'}).length === 0, 'default threshold')
    assert(fuzzysortApi.go('sup', weakTargets, {key:'a', threshold:0, limit:0}).length === 1, 'default overrides')
  }

  { // Byte offsets must widen without losing earlier or subsequent word starts.
    const titles = [255, 256, 600].map(n => 'x'.repeat(n) + 'Zebra')
    const packed = fuzzysort.snapshot(titles)
    for(const query of ['z', 'ze']) {
      const hits = fuzzysort.go(query, packed)
      assert(hits.map(r => r.indexes[0]).join() === '255,256,600', 'snapshot word offsets: ' + query)
    }
    const long = fuzzysort.prepare('x'.repeat(32768) + 'Z')
    for(let i = 0; i < 2; i++) assert(fuzzysort.single('z', long).indexes[0] === 32768, 'uncached long position')
  }

  { // A weak prefix may still matter to a later query or a scoring callback.
    const titles = ['axbcd', 'a Bcd', 'ab cd']
    const prepared = titles.map(title => fuzzysort.prepare(title))
    fuzzysort.go('a', prepared) // Cache word starts before filtering gaps.
    for(const targets of [prepared, fuzzysort.snapshot(titles)]) {
      assert(fuzzysortApi.go('ab', targets).total === 2, 'skip weak gaps, keep strict and contiguous hits')
      assert(fuzzysort.go('abc', targets).total === 3, 'relaxed threshold after prefix')
      assert(fuzzysortApi.go('ab', targets, {scoreFn: () => 1}).total === 3, 'scoreFn sees weak gaps')
    }
  }

  { // prepared targets can be prepared again or captured in a snapshot
    var preparedTarget = fuzzysortApi.prepare('prepared target')
    var preparedAgain = fuzzysortApi.prepare(preparedTarget)
    assert(preparedAgain !== preparedTarget && preparedAgain.target === preparedTarget.target, 'prepare prepared target creates a fresh target')

    var preparedSnapshot = fuzzysortApi.snapshot([preparedTarget])
    var preparedSnapshotResult = fuzzysortApi.go('prepared', preparedSnapshot)[0]
    assert(preparedSnapshotResult?.target === preparedTarget.target, 'snapshot prepared target')
  }

  { // urls with garbage ids in them match everything too well
    var targets = ['jQuery Zoom', 'aBcDeFgHiJkLmNoPqRsTuVwXyZAbCdEfGhIjKlMnOpQrStUvWxYzaBcDeFgHiJkLmNoPqRsTuVwXyZAbCdEfGhIjKlMnOpQrStUvWxYzaBcDeFgHiJkLmNoPqRsTuVwXyZAbCdEfGhIjKlMnOpQrStUvWxYzaBcDeFgHiJkLmNoPqRsTuVwXyZAbCdEfGhIjKlMnOpQrStUvWxYzaBcDeFgHiJkLmNoPqRsTuVwXyZAbCdEfGhIjKlMnOpQrStUvWxYz']
    var tmp = fuzzysort.go('zom', targets)
    assert(tmp[0].target == 'jQuery Zoom', 'zom', tmp[0].target)
  }

  { // Exponential backtracking https://github.com/farzher/fuzzysort/issues/80
    var startms = Date.now()

    var tmp = fuzzysort.single('aaaaaaaaaaab', 'a a a a a a a a a a a a a a a a a a a a a a a a a a a a a a a xb')

    var diff = Date.now() - startms
    assert(diff < 16, 'Exponential backtracking is taking too long')
  }

  { // spaces destroy the score even when it's an exact substring https://github.com/farzher/fuzzysort/issues/99
    assert(fuzzysort.single('this is exactly the same search and target', 'this is exactly the same search and target').score == 1)
    test('The Amazing Spider-Man', 'The Amazing Spider-Man', 'The Amazing Spider', 'The Amazing', 'The')
  }

  { // object cache overwriting your results
    var result1 = fuzzysort.single('a', 'pants')
    var result2 = fuzzysort.single('s', 'pants')
    assert(result1.score != result2.score, 'different scores single')

    var result1 = fuzzysort.go('a', ['pants'])[0]
    var result2 = fuzzysort.go('s', ['pants'])[0]
    assert(result1.score != result2.score, 'different scores go')

    var result1 = fuzzysort.go('a', [{title: 'pants'}], {key: 'title'})[0]
    var result2 = fuzzysort.go('s', [{title: 'pants'}], {key: 'title'})[0]
    assert(result1.score != result2.score, 'different scores key')

    var result1 = fuzzysort.go('a', [{title: 'pants'}], {keys: ['title']})[0]
    var result2 = fuzzysort.go('s', [{title: 'pants'}], {keys: ['title']})[0]
    assert(result1.score != result2.score, 'different scores keys')

    var result1 = fuzzysort.go('a', [{title: 'pants'}], {keys: ['title']})[0][0]
    var result2 = fuzzysort.go('s', [{title: 'pants'}], {keys: ['title']})[0][0]
    assert(result1.score != result2.score, 'different scores keys result')
  }

  { // numbers should work
    var result = fuzzysort.single(5, 256)
    assert(!!result, 'numbers should work')
    assert(fuzzysort.single(0, 0)?.target === '0', 'zero matches itself')

    const items = [{id: 4}, {id: 0}, {id: null}, {id: NaN}]
    for(const options of [{key: 'id'}, {keys: ['id']}]) {
      const snapshot = fuzzysort.snapshot(items, options)
      const raw = fuzzysort.go('0', items, options)
      const indexed = fuzzysort.go(0, snapshot)
      assert(raw.total === 1 && raw[0].obj === items[1], 'match a zero field')
      assert(indexed.total === 1 && indexed[0].obj === items[1], 'search for zero in a snapshot')
    }
    assert(fuzzysort.go(0, [4, 0]).total === 1, 'zero is not an empty query')
    const keys = ['id']
    for(const rows of [fuzzysort.go('', items, {keys}), fuzzysort.go('', fuzzysort.snapshot(items, {keys}))]) {
      assert(rows[1][0].target === '0', 'keep zero on empty search')
      assert(rows[3][0].target === '', 'keep NaN empty on empty search')
    }
  }

  { // Cannot read properties of undefined (reading '_score') https://github.com/farzher/fuzzysort/issues/130
    // when using keys, and some don't exist on the target, but others match
    var result = fuzzysort.go('a'  , [{pants:'what'}, {apple:'what'}, {x:'a', '1':'idk'}], {keys:['pants', 'x', 'y', 'z', '']})
    var result = fuzzysort.go('a a', [{pants:'what'}, {apple:'what'}, {x:'a', '1':'idk'}], {keys:['pants', 'x', 'y', 'z', '']})
  }


  { // typos
    testNomatch('abc', 'acb')
    testNomatch('abcefg', 'acbefg')
    testNomatch('a ac acb', 'abc')
    testNomatch('MeshRendering.h', 'mrnederh')
    testSimple('MMommOMMommO', 'moom')
    testNomatch('AndroidRuntimeSettings.h', 'nothing')
    testNomatch('atsta', 'atast')
  }

  { // checking for infinite loops
    testNomatch('a', '')
    testNomatch('', 'a')
    testNomatch('', '')
    testNomatch('', ' ')
    testNomatch(' ', '')
  }

  { // empty searches return all targets
    var tmp = fuzzysort.go('', ['pants', 's', ''])
    assert(tmp.length==3, 'empty search returns all strings')

    var tmp = fuzzysort.go('pants', ['pants', 's', ''])
    assert(tmp.length==1, 'non-empty search still filters')

    var tmp = fuzzysort.go('', [{a:'pants', b:'noodles'}, {a:'suit', b:'tie'}], {keys:['a', 'b']})
    assert(tmp[1][1].target === 'tie', 'empty search returns all multi-key targets')

    var targets = [{a:1}, {a:2}]
    var tmp = fuzzysort.go('', targets, {key:'a'})
    assert(tmp[0].obj === targets[0], 'empty search with key https://github.com/farzher/fuzzysort/issues/134')

    var tmp = fuzzysort.go('', targets, {keys:['a']})
    assert(tmp[0].obj === targets[0], 'empty search with keys')
  }


  { // weird characters require strict match to turn into substring
    // https://github.com/farzher/fuzzysort/issues/122 (When searching for a name containing special character, no match is found)
    var targets = ["Änni ÄÄsma"]
    var results = fuzzysort.go('Ääsma', targets)
    assert(results[0] && results[0].highlight('*', '*') === "Änni *ÄÄsma*", "Änni *ÄÄsma*")
    var results = fuzzysort.go('aasma', targets)
    assert(results[0] && results[0].highlight('*', '*') === "Änni *ÄÄsma*", "Änni *ÄÄsma*")
  }

  { // Normalize for ranking, then highlight in the original target (#159).
    const text = 'e\u0301tude'
    const accent = fuzzysort.single('e', text)
    assert(accent.highlight() === '<b>e\u0301</b>tude', 'highlight includes the combining accent')
    assert(accent.highlight(m => '[' + m + ']').join('') === '[e\u0301]tude', 'callback receives the accent')
    assert(fuzzysort.single('é', text).highlight() === accent.highlight(), 'precomposed query matches decomposed target')
    for(const target of ['étude', 'etude', text]) {
      assert(fuzzysort.single('e\u0301', target).score === accent.score, 'decomposed query folds equally')
    }
    for(const query of ['t', 'et', 'e t', 't e']) {
      assert(fuzzysort.single(query, text).score === fuzzysort.single(query, 'étude').score, 'accent is not a word boundary: ' + query)
    }
    const adjacent = fuzzysort.single('et', fuzzysort.prepare(text))
    assert(adjacent.indexes.join() === '0,2', 'prepared indexes refer to the original string')
    assert(adjacent.highlight() === '<b>e\u0301t</b>ude', 'merge adjacent accented matches')
    assert(fuzzysort.single('ab', 'a\u0301\u0302b').indexes.join() === '0,3', 'multiple skipped marks')
    assert(!fuzzysort.single('\u0301', text), 'ignored-only query has no match')

    const snap = fuzzysort.snapshot([text])
    const options = {limit:1}
    for(const query of ['\u0301', 'e', 'e\u0301', 'e\u0301t', 'é', 'et']) {
      const hits = fuzzysort.go(query, snap, options)
      assert(hits.total === (query === '\u0301' ? 0 : 1), 'normalized snapshot prefix: ' + query)
    }
    const cached = fuzzysort.go('et', snap, options)[0]
    cached.indexes = [2]
    assert(cached.highlight() === 'e\u0301<b>t</b>ude', 'assigned indexes already refer to original text')
    assert(fuzzysort.go('et', snap, options)[0].indexes.join() === '0,2', 'history keeps normalized indexes isolated')
    const scored = fuzzysort.go('et', snap, {scoreFn:r => {
      assert(r.indexes.join() === '0,2' && r.highlight() === adjacent.highlight(), 'scoreFn sees original positions')
      return r.score
    }})
    assert(scored.length === 1, 'score callback keeps accented result')
    const keys = fuzzysort.snapshot([{a:text, b:'😀'}], {keys:['a','b']})
    const split = fuzzysort.go('e\u0301t 😀', keys)[0]
    assert(split[0].indexes.join() === '0,2' && split[1].indexes.join() === '0,1', 'split keys use original offsets')
  }

  { // Never match surrogate halves independently, even in strict matches.
    assert(!fuzzysort.single('😀', '😁🈀'), 'unrelated surrogate pairs')
    assert(!fuzzysort.single('🤧', '🧑‍🔧'), 'unrelated compound emoji')
    assert(!fuzzysort.single('\ud83d', '😀') && !fuzzysort.single('\ude00', '😀'), 'reject lone surrogate queries')
    const targets = ['😁🈀', '😁🈀a😀 a']
    for(const input of [targets, fuzzysort.snapshot(targets)]) {
      const hits = fuzzysortApi.go('😀', input)
      assert(hits.total === 1 && hits[0].indexes.join() === '5,6', 'find the whole emoji')
      const strict = fuzzysortApi.go('😀a', input)[0]
      assert(strict && strict.highlight() === '😁🈀a<b>😀</b> <b>a</b>', 'valid later strict match passes default threshold')
    }
    assert(fuzzysort.single('❤️', '❤').score === 1, 'presentation selector does not affect ranking')
    assert(fuzzysort.single('❤', '❤️').highlight() === '<b>❤️</b>', 'highlight the presentation selector')
    assert(fuzzysort.single('a', '❤\ufe0ea').indexes[0] === 2, 'text selector offsets')
    assert(fuzzysort.single('👍', '👍🏽').highlight() === '<b>👍🏽</b>', 'highlight skin tone with base')
    assert(fuzzysort.single('👍a', '👍🏽a').highlight(m => '[' + m + ']').join('') === '[👍🏽a]', 'merge past modifier in callback')
  }

  { // Canonical composition, letter expansions and case folding work both ways.
    for(const [a, b] of [
      ['Straße', 'STRASSE'], ['ẞ', 'ss'], ['ﬁ', 'fi'], ['ﬃ', 'ffi'], ['Æ', 'ae'], ['œ', 'OE'],
      ['ΟΣ', 'οσ'], ['ς', 'σ'], ['ガ', 'カ\u3099'], ['각', '각'], ['각', '각'], ['क़', 'क़'],
    ]) {
      for(const [query, text] of [[a, b], [b, a]]) {
        const hit = fuzzysort.single(query, fuzzysort.prepare(text))
        assert(hit?.score === 1 && hit.highlight() === `<b>${text}</b>`, 'equivalent', query, text)
        const suffix = fuzzysort.single('!', text + '!')
        assert(suffix.indexes.join() === String(text.length), 'original suffix offset', text)
      }
    }
    for(const [query, text] of [['カ','ガ'], ['ガ','カ'], ['का','क'], ['שׁ','ש'], ['tm','™'], ['kg','㎏']]) {
      assert(!fuzzysort.single(query, text), 'preserve meaningful distinctions', query, text)
    }
    for(const [query, text, indexes, marked] of [
      ['ss', 'ße', '0', '[ß]e'], ['e', 'ße', '1', 'ß[e]'], ['i', 'ﬁle', '0', '[ﬁ]le'],
      ['sse', 'ße', '0,1', '[ße]'], ['e', 'ß\ufe0fe', '2', 'ß\ufe0f[e]'],
      ['각x', '각x', '0,3', '[각x]'], ['👍', 'ß👍🏾', '1,2', 'ß[👍🏾]'],
    ]) {
      for(const input of [[text], fuzzysort.snapshot([text])]) {
        const hit = fuzzysort.go(query, input)[0]
        assert(hit.indexes.join() === indexes, 'project indexes', text, query)
        assert(hit.highlight(m => '[' + m + ']').join('') === marked, 'project highlight', text, query)
      }
    }
    const split = fuzzysort.snapshot([{a:'ße', b:'각'}], {keys:['a','b']})
    const hit = fuzzysort.go('ss 각', split, {limit:1})[0]
    assert(hit[0].indexes.join() === '0' && hit[1].highlight() === '<b>각</b>', 'split keys project independently')
    hit[0].indexes = [1]
    assert(hit[0].highlight() === 'ß<b>e</b>', 'manual indexes bypass projection')
    assert(fuzzysort.go('ss 각', split, {limit:1})[0][0].highlight() === '<b>ß</b>e', 'snapshot history preserves projection')

    const snapshot = fuzzysort.snapshot(['abc', 'カ\u3099', 'οσα', 'Straße'])
    for(const query of ['a\tb', 'a\tb c', 'カ', 'カ\u3099', 'ος', 'οσα', 'stras', 'straße']) {
      assert(fuzzysort.go(query, snapshot).total === (query === 'a\tb' || query === 'カ' ? 0 : 1), 'normalized prefix', query)
    }
    const long = 'ß'.repeat(32768) + ' Z'
    const raw = fuzzysort.single('z', long)
    const packed = fuzzysort.go('z', fuzzysort.snapshot([long]))[0]
    assert(packed.score === raw.score && packed.indexes.join() === '32769', 'normalized length controls Uint16 fallback')
  }

  { // Isolate custom mappings from subsequent tests and benchmarks.
    const {default: custom} = await import(modulePath + '?remap')
    custom.remap({'ß':'ss', '☃':'ss', '!':'', '😀':'q', 'x':'y', 'y':'z', ']':'x y', 'L':'ll'})
    assert(custom.single('e', 'ße').highlight() === 'ß<b>e</b>', 'length-changing custom mapping')
    assert(custom.single('e', '!e').indexes.join() === '1', 'custom deletion')
    assert(custom.single('s', '☃!e').highlight() === '<b>☃</b>!e', 'equal length can hide edits')
    assert(custom.single('q', '😀').indexes.join() === '0,1', 'astral custom mapping')
    assert(custom.single('x a', 'x.a') && !custom.single('x a', 'y.a'), 'map terms exactly once')
    assert(custom.single(']', ']').indexes.join() === '0', 'escape ASCII keys and project spaced replacements')
    assert(custom.single('ll', 'L').indexes.join() === '0', 'ASCII mapping keys survive minification')
    const prepared = custom.prepare('☃e')
    const deferred = custom.snapshot(['☃e'])
    let retained
    custom.go('e', [prepared], {scoreFn:r => {
      retained = r
      assert(r.indexes.join() === '1', 'score callback sees projected indexes')
      return 0
    }})
    custom.remap({'☃':'x'})
    assert(!custom.single('ss', '☃e'), 'new raw targets pick up the override')
    for(const hit of [retained, custom.single('e', prepared), custom.go('e', deferred)[0]]) {
      assert(hit.highlight() === '☃<b>e</b>', 'old results and targets keep their mapping generation')
    }
    assert(custom.go('ss', deferred)[0].highlight() === '<b>☃</b>e', 'deferred preparation uses the original rules')
  }

  { // remap diacritics / accents / ligatures
    var targets = ['Café Society']
    var results = fuzzysort.go('cafe', targets)
    assert(results[0].target == 'Café Society')

    // visually equivalent and Unicode compatibility characters
    for(const [search, target] of [
      ['o', 'ø'],
    ]) {
      var result = fuzzysort.single(search, target)
      assert(result && result.indexes[0] === 0, `${search} matches ${target}`)
      assert(fuzzysort.single(target, search), `${target} matches ${search}`)
    }

    // common punctuation variants
    for(const quote of ['"', '`', '‘', '’', '“']) {
      assert(fuzzysort.single("'", quote), `' matches ${quote}`)
      assert(fuzzysort.single(quote, "'"), `${quote} matches '`)
    }
    assert(fuzzysort.single('/', '\\'), '/ matches \\')
    assert(fuzzysort.single('\\', '/'), '\\ matches /')
    assert(fuzzysort.single('.', '…'), '. matches …')
    assert(fuzzysort.single('…', '.'), '… matches .')

    // compatibility characters that normalize to whitespace must not recurse forever
    for(const query of ['´', '¨', '¸', '¯', '˚']) {
      assert(fuzzysort.go(query, ['anything']).length === 0, `${query} does not overflow the call stack`)
    }

    // Normalized leading whitespace must be trimmed before snapshot candidate narrowing.
    // Otherwise typing "˚" first narrows the next "˚t" search to zero candidates.
    // A cached limited search must not leak mutations or cross scoring options.
    const letters = ['e', 'bee', 'deep', 'cheese', 'elsewhere', 'Edge', 'Éclair']
    const letterSnapshot = fuzzysort.snapshot(letters)
    const limited = {limit:1, threshold:0}
    const initial = fuzzysort.go('e', letterSnapshot, limited)
    assert(initial.total === letters.length, 'length pruning counts weak matches')
    initial[0].indexes = [99]
    const repeated = fuzzysort.go('e', letterSnapshot, limited)
    assert(repeated[0].indexes[0] === 0, 'cached indexes isolated from returned results')
    assert(fuzzysort.go('e', letterSnapshot, {...limited, threshold:1}).total === 1, 'threshold changes invalidate cached totals')
    assert(fuzzysort.go('e', letterSnapshot, {...limited, limit:3}).length === 3, 'limit changes invalidate cached results')
    assert(fuzzysort.go('e', letterSnapshot, {...limited, scoreFn:r => r.target === 'bee' ? 1 : 0})[0].target === 'bee', 'score function bypasses history')
    assert(fuzzysort.go('el', letterSnapshot, limited).total === 2, 'pruned rows remain candidates for extensions')
    for(const targets of [letters, letterSnapshot]) {
      const all = fuzzysort.go('e', targets)
      assert(all.every(r => r.indexes.length === 1), 'unlimited search restores skipped indexes')
      assert(fuzzysortApi.go('e', targets, {limit:1}).total === fuzzysortApi.go('e', letters, {limit:0}).length, 'default threshold counts only eligible rows')
    }

    // Rounding the length penalty differently can break a tie at the limit.
    const tied = [{a:'.b', b:'b..........'}, {a:'..b', b:'b..'}]
    const tiedSnapshot = fuzzysort.snapshot(tied, {keys:['a', 'b']})
    const first = fuzzysort.go('b', tied, {...limited, keys:['a', 'b']})[0]
    assert(fuzzysort.go('b', tiedSnapshot, limited)[0].obj === first.obj, 'snapshot preserves single-letter ties across keys')

    var normalizedWhitespaceSnapshot = fuzzysort.snapshot(['team'])
    assert(fuzzysort.go('˚', normalizedWhitespaceSnapshot).length === 0, 'normalized whitespace query has no results')
    assert(fuzzysort.go('˚t', normalizedWhitespaceSnapshot).length === 1, 'normalized leading whitespace does not hide snapshot results')
    assert(fuzzysort.go('˚tt', normalizedWhitespaceSnapshot).length === 0, 'extended normalized query has no results')
    assert(fuzzysort.go('˚t', normalizedWhitespaceSnapshot).length === 1, 'backtracking normalized query restores results')

    // semantic, context-dependent symbols remain distinct
    assert(!fuzzysort.single('+', '&'), '+ does not match &')
    assert(!fuzzysort.single('.', ','), '. does not match ,')

    // custom mappings can add new equivalents and override built-ins
    assert(!fuzzysort.single('x', '☃'), 'custom remap target starts distinct')
    assert(fuzzysort.single('l', 'ł'), 'built-in remap works before override')
    fuzzysort.remap({'☃':'x', 'ł':'x'})
    assert(fuzzysort.single('x', '☃'), 'custom remap invalidates cached target')
    assert(fuzzysort.single('☃', 'x'), 'custom remap invalidates cached search')
    assert(fuzzysort.go('x', ['☃'])[0].highlight() === '<b>☃</b>', 'custom remap works with go')
    assert(fuzzysort.go('x', fuzzysort.snapshot(['☃']))[0].target === '☃', 'custom remap works with prepared targets')
    assert(fuzzysort.single('x', 'ł') && !fuzzysort.single('l', 'ł'), 'custom remap overrides built-in')

    // make sure ジ highlights correctly
    assert(fuzzysort.go('ジ', ['ファイナルファンタジーXIV スターターパック'])[0].highlight() == 'ファイナルファンタ<b>ジ</b>ーXIV スターターパック', 'ジ')

    // make sure this doesn't infinite loop
    assert(fuzzysort.go('w', ['Rich JavaScript Applications – the Seven Frameworks (Throne of JS, 2012) - Steve Sanderson’s blog - As seen on YouTube™']).length != 0)
  }

  { // find good substrings, don't just use theh first one
    var result = fuzzysort.single('cat', 'basecategory cat')
    assert(result.highlight('*', '*') === 'basecategory *cat*', 'basecategory cat')
  }

  { // make sure indexes are correct for search with spaces
    var tmp = fuzzysort.single('pants on the ground', 'electron-uwp-background: Sample explaining how to use')
    assert(tmp.highlight('*', '*') == 'elec*t*r*on*-uw*p*-b*a*ck*ground*: Sample explaining *h*ow *t*o u*se*')
  }

  { // straw berry should match against strawberry well
    var tmp = fuzzysort.single('straw berry', 'strawberry')
    assert(tmp.score > -50, 'straw berry')
  }


  { // random junks tests, idk
    var tmp = fuzzysort.go('cman', testdata_prepared.ue4_files).slice(0, 2).map(r=>r.target)
    assert(tmp.includes('CheatManager.h') && tmp.includes('CrowdManager.h'), 'cman', tmp[0])

    var tmp = fuzzysort.go('a', ['ba', 'bA', 'a', 'bA', 'xx', 'ba'])
    assert(tmp[0].score===1, 'go sorting')
    assert(tmp.length===5, 'go sorting length')
    assert(tmp.total===5, 'go sorting total')

    fuzzysort.cleanup()

    assert(fuzzysort.go('a', ['a', 'a']).length===2, 'length')
    assert(fuzzysort.go('a', ['a', 'a'], {limit: 1}).length===1, 'length')


    test('noodle monster', 'nomon', null, 'qrs')
    test('noodle monster '.repeat(100), null, 'a')
    test('APPLES', 'app', 'l', 'E')
    test('C:/users/farzher/dropbox/someotherfolder/pocket rumble refactor/Run.bat', 'po', 'po ru', 'pr', 'prrun', 'ocket umble')
    test('123abc', '12', '1', 'a', null, 'cc')
    test('Thoug ht', 'ht', 'hh')
    test('az bx cyy y', 'az', 'ab', 'ay', 'ax', 'ayy')
    testSimple('sax saxax', 'sx') // this is caused if isConsec gets messedup
    testSimple('aabb b b b', 'abbbb')
    test('aab x', 'ab') // this could cause a to get pushed forward then strict match ab in the middle
    test('aabb b', 'abb') // this is cause if isConsec gets messedup

    var tmpObjs = [{'s.s':'str', arr:[{o:'obj'}]}]
    // key
    var tmp = fuzzysort.go('str', tmpObjs, {key: 's.s'})[0]
    assert(tmp.score===1, 'goKey s.s')
    var tmp = fuzzysort.go('obj', tmpObjs, {key: 'arr.0.o'})[0]
    assert(tmp.score===1, 'goKey arr.0.o')
    var tmp = fuzzysort.go('str', tmpObjs, {key: 'arr.0.o'})[0]
    assert(tmp===undefined, 'goKey')
    var tmp = fuzzysort.go('obj', tmpObjs, {key: ['arr', '0', 'o']})[0]
    assert(tmp.score===1, 'goKey arr.0.o')

    // keys
    var tmp = fuzzysort.go('str', tmpObjs, {keys: ['s.s']})[0]
    assert(tmp.score===1, 'goKeys s.s')
    var tmp = fuzzysort.go('obj', tmpObjs, {keys: ['arr.0.o']})[0]
    assert(tmp.score===1, 'goKeys arr.0.o')
    var tmp = fuzzysort.go('str', tmpObjs, {keys: ['arr.0.o']})[0]
    assert(tmp===undefined, 'goKeys')
    var tmp = fuzzysort.go('obj', tmpObjs, {keys: [ ['arr', '0', 'o'] ]})[0]
    assert(tmp.score===1, 'goKeys arr.0.o')
    var tmp = fuzzysort.go('obj', tmpObjs, {keys: [ 's.s', 'arr.0.o' ]})[0]
    assert(tmp.score===1, 'goKeys s.s || arr.0.o')

    var targets = [
      {name: 'Typography', version: '3.1.0'},
      {name: 'Typography', version: '2.1.0'},
    ]
    var results = fuzzysort.go('typography', targets, {key: 'name'})
    assert(results[0].obj.version != results[1].obj.version, 'key same object bug')
    var results = fuzzysort.go('typography', targets, {keys: ['name']})
    assert(results[0].obj.version != results[1].obj.version, 'keys same object bug')

    // missing key / weird key
    var targets = [
      {},
      {name: {}},
      {name: 'Typography'},
    ]
    var results = fuzzysort.go('typography', targets, {key: 'name'})
    var results = fuzzysort.go('typography', targets, {keys: ['name']})

    // Object collections need a key, but validation stays coarse and outside target loops.
    var missingKeyError
    try { fuzzysort.go('typography', [{name: 'Typography'}]) } catch(error) { missingKeyError = error }
    assert(missingKeyError?.message.includes('key or keys'), 'object targets without key throw')
    var mixedTargets = fuzzysort.go('typography', ['Typography', {}])
    assert(mixedTargets.length === 1, 'a malformed item in string targets does not throw')
    var bothKeyOptions = fuzzysort.go('typography', [{name: 'Typography', other: 'no'}], {key: 'name', keys: ['other']})
    assert(bothKeyOptions.length === 1, 'key and keys together remain valid at runtime')

    // key/keys can be a Symbol and targets can contain empty strings
    var s = Symbol()
    var symbolTargets = ['value', ''].map(v => ({target: v, [s]: v}))
    var results = fuzzysort.go('va', fuzzysort.snapshot(symbolTargets, {key:s}))
    assert(results.length==1)
    var results = fuzzysort.go('va', fuzzysort.snapshot(symbolTargets, {keys:[s]}))
    assert(results.length==1)

    // make sure we don't deoptimize when run with weird values
    fuzzysort.single('sup', undefined)
    fuzzysort.go('', ['empty search test'])
    fuzzysort.go('empty target test', [''])
    fuzzysort.go('', [''])

    var results = fuzzysort.go('farzher', [{yes:'farzher', no:'no'}], {keys:['yes', 'no']})
    assert(!!results[0].obj)

    var results = fuzzysort.go('doesnotexist', [])
    assert(results.length === 0 && results.total === 0, 'no results')

    var results = fuzzysort.go('ryan berry', [
      {title: 'ryan berry',   desc:'berry',     },
      {title: 'ryan',         desc:'berry',     },
      {title: 'ryan berry',   desc:'ryan berrys'},
      {title: 'ryan berry',   desc:'',          },
    ], {keys: ['title', 'desc']})
    for(let i=0; i<results.length; i++) assert(results[i].score === 1, 'ryan berry keys spaces scoring')

    fuzzysort.go('xxxxxxx', [{a:'nomatch x'}], {key: 'a'}) // running key when there's no match but bitflags matches to make sure no error

    var results = fuzzysort.go('a', [{a:'a 2222'}, {a:'a 1'}], {key: 'a', limit:1})
    assert(results.length === 1 && results.total === 2, 'limit & total key')
    assert(results[0].obj.a === 'a 1', 'limit sorting key')

    var results = fuzzysort.go('a', ['a 2222', 'a 1'], {limit:1})
    assert(results.length === 1 && results.total === 2, 'limit & total nokey')
    assert(results[0].target === 'a 1', 'limit sorting nokey')

    var results = fuzzysort.go('sup', [{a:'the wordsup is in here but not well'}], {key:'a', threshold:.5})
    assert(results[0] === undefined, 'threshold low')
    var results = fuzzysort.go('sup', [{a:'the wordsup is in here but not well'}], {key:'a', threshold:.1})
    assert(results[0] !== undefined, 'threshold high')

    assert(fuzzysort.single('soup time ifs', 'time for soup').highlight((m, i) => `*${m}(${i})*`).join('') === '*time(0)* *f(1)*or *soup(2)*', 'highlight callback')
    var allResult = fuzzysort.go('', ['unmatched target'])[0]
    assert(allResult.highlight(match => `*${match}*`).join('') === 'unmatched target', 'highlight callback preserves target without match indexes')

    // Top-level helpers work with live and structured-cloned Worker results.
    var result = fuzzysort.single('fb', 'foo bar')
    assert(fuzzysort.highlight(result, '*', '*') === '*f*oo *b*ar', 'top-level highlight')
    assert(fuzzysort.score(result) === result.score, 'top-level score')
    if(typeof structuredClone === 'function') {
      var clonedResult = structuredClone(result)
      assert(clonedResult.highlight === undefined && clonedResult.score === undefined, 'structured clone removes result prototype')
      assert(fuzzysort.highlight(clonedResult, '*', '*') === '*f*oo *b*ar', 'structured-cloned highlight')
      assert(fuzzysort.highlight(clonedResult, (m, i) => `${i}:${m}`).join('|') === '|0:f|oo |1:b|ar', 'structured-cloned highlight callback')
      assert(fuzzysort.score(clonedResult) === result.score, 'structured-cloned score')

      var keysResult = fuzzysort.go('fo', [{name:'foo', description:'bar'}], {keys:['name', 'description']})[0]
      var clonedKeysResult = structuredClone(keysResult)
      assert(fuzzysort.score(clonedKeysResult) === keysResult.score, 'structured-cloned keys score')
      assert(fuzzysort.highlight(clonedKeysResult[0]) === '<b>fo</b>o', 'structured-cloned nested highlight')
    }

    // indexes getter and setter
    fuzzysort.single('pants ground', 'pants on the ground')
    var result = fuzzysort.single('p', 'pants on the ground')
    assert(result.indexes.length === 1 && result.indexes[0] === 0, 'indexes')
    result.indexes = [0, 1, 2, 3, 4]
    assert(result.highlight() === '<b>pants</b> on the ground', 'indexes setter')
    var result = fuzzysort.single('t o g p', 'pants on the ground')
    assert(result.indexes.length === 4 && result.indexes[0] === 0 && result.indexes[1] === 6 && result.indexes[2] === 9 && result.indexes[3] === 13, 'indexes')

    assert(fuzzysort.single('ui', 'build ui').score === fuzzysort.single('ui', 'b__ld ui').score, 'we should find the better substring and scores here should be the same')

    var results = fuzzysort.go('zzzzzzzzzzzzz', [{a:'no thanksz'}], {keys:['a', 'a']})
    assert(results.length === 0, 'no match on keys')

    fuzzysort.go('pants', [['pants on the ground']], {key: obj => obj[0]})
    fuzzysort.go('pants', [['pants on the ground']], {keys: [obj => obj[0], obj => obj[0]]})
  }

  { // common API paths and option combinations
    assert(typeof fuzzysort.prepare === 'function', 'prepare is public')
    assert(typeof fuzzysort.snapshot === 'function', 'snapshot is public')
    assert(fuzzysort.index === undefined, 'index is not public')

    var raw = fuzzysort.go('render', ['PreRender/render target'])
    var prepared = fuzzysort.go('render', fuzzysort.snapshot(['PreRender/render target']))
    assert(raw[0]._score === prepared[0]._score, 'raw/prepared score equality')
    assert(JSON.stringify(raw[0].indexes) === JSON.stringify(prepared[0].indexes), 'raw/prepared indexes equality')

    var preparedTarget = fuzzysort.prepare('PreRender/render target')
    assert(preparedTarget.target === 'PreRender/render target', 'prepare one target preserves the string')
    var singlePreparedTarget = fuzzysort.single('render', preparedTarget)
    assert(singlePreparedTarget._score === raw[0]._score, 'single accepts a prepared target')
    assert(JSON.stringify(singlePreparedTarget.indexes) === JSON.stringify(raw[0].indexes), 'prepared target indexes equality')

    var mutableTargets = [fuzzysort.prepare('Apple'), 'Banana']
    mutableTargets.push(fuzzysort.prepare('Cherry'))
    assert(fuzzysort.go('cherry', mutableTargets)[0].target === 'Cherry', 'prepared targets can be added')
    mutableTargets[0] = fuzzysort.prepare('Orange')
    assert(fuzzysort.go('orange', mutableTargets)[0].target === 'Orange', 'prepared targets can be replaced')
    mutableTargets.splice(1, 1)
    assert(fuzzysort.go('banana', mutableTargets).length === 0, 'prepared targets can be removed')

    var mutableObject = {name:'Alpha', preparedName:fuzzysort.prepare('Alpha')}
    assert(fuzzysort.go('alpha', [mutableObject], {key:'preparedName'})[0].obj === mutableObject, 'key accepts a prepared target')
    mutableObject.name = 'Beta'
    mutableObject.preparedName = fuzzysort.prepare(mutableObject.name)
    assert(fuzzysort.go('beta', [mutableObject], {key:'preparedName'})[0].obj === mutableObject, 'prepared object keys can be updated')

    var prepareCalls = 0
    var lazyObjects = Array.from({length:101}, (_, i) => ({name:'item ' + i}))
    var lazyPrepared = fuzzysort.snapshot(lazyObjects, {key: obj => { prepareCalls++; return obj.name }})
    assert(prepareCalls === 0, 'large prepare returns before doing background work')
    assert(fuzzysort.go('item 100', lazyPrepared)[0].obj === lazyObjects[100], 'go finishes pending preparation')
    assert(prepareCalls === lazyObjects.length, 'go finishes every pending target')

    // Wait for the getters before calling go(), which would finish the work itself.
    let backgroundCalls = 0
    const background = fuzzysort.snapshot(lazyObjects, {key: obj => { backgroundCalls++; return obj.name }})
    assert(backgroundCalls === 0, 'snapshot defers preparation')
    for(let i = 0; i < 100 && backgroundCalls < lazyObjects.length; i++)
      await new Promise(resolve => setTimeout(resolve, 10))
    assert(backgroundCalls === lazyObjects.length, 'background preparation visits every target')
    assert(fuzzysort.go('item 100', background)[0].obj === lazyObjects[100], 'search after background preparation')

    // Prefer a later word beginning over an earlier mid-word character. Every
    // letter in a prepared collection has an independent precomputed entry.
    var singleCharacters = fuzzysort.snapshot(['foobar baz'])
    var result = fuzzysort.go('b', singleCharacters)[0]
    assert(result.indexes[0] === 7, 'single-character beginning match')
    assert(fuzzysort.go('f', singleCharacters)[0].indexes[0] === 0, 'prepared single-character switch')
    assert(fuzzysort.go('b', singleCharacters)[0].indexes[0] === 7, 'prepared single-character switch back')

    // Snapshot caches preserve results and transparently fall back when a
    // request needs more rows than the cached query contains.
    var cachedTargets = ['alpha', 'alphabet', 'alpine', 'beta']
    var cachedSnapshot = fuzzysort.snapshot(cachedTargets)
    var cachedAlpha = fuzzysort.go('al', cachedSnapshot, {limit:1})
    fuzzysort.go('b', cachedSnapshot, {limit:1})
    var cachedAlphaAgain = fuzzysort.go('al', cachedSnapshot, {limit:1})
    assert(cachedAlphaAgain.total === cachedAlpha.total && cachedAlphaAgain[0].target === cachedAlpha[0].target, 'snapshot cached query')
    cachedAlphaAgain[0].indexes = [4]
    assert(fuzzysort.go('al', cachedSnapshot, {limit:1})[0].indexes[0] === 0, 'snapshot cache returns independent results')
    var expandedAlpha = fuzzysort.go('al', cachedSnapshot, {limit:3})
    assert(expandedAlpha.length === 3 && expandedAlpha.total === 3, 'snapshot cache falls back for a larger limit')
    var cachedTies = Array.from({length:150}, (_, id) => ({id, name:'alpha'}))
    var cachedTieSnapshot = fuzzysort.snapshot(cachedTies, {key:'name'})
    fuzzysort.go('a', cachedTieSnapshot, {limit:128})
    // var cachedTieResults = fuzzysort.go('a', cachedTieSnapshot, {limit:10})
    // assert(cachedTieResults.every((result, i) => result.obj.id === i), 'snapshot cached ties preserve input order')

    // Duplicate whitespace-separated terms are intentionally deduplicated.
    var oneTerm = fuzzysort.single('foo', 'foo bar')
    var duplicateTerms = fuzzysort.single('  foo   foo  ', 'foo bar')
    assert(oneTerm._score === duplicateTerms._score, 'duplicate space searches score')
    assert(JSON.stringify(oneTerm.indexes) === JSON.stringify(duplicateTerms.indexes), 'duplicate space searches indexes')

    var tied = [{id: 1, name: 'alpha'}, {id: 2, name: 'alpha'}, {id: 3, name: 'beta'}]
    var limited = fuzzysort.go('alpha', tied, {key: 'name', limit: 1})
    assert(limited.length === 1 && limited.total === 2, 'limit 1 total')
    assert(limited[0].obj === tied[0], 'limit 1 keeps first equal score')

    var keyPaths = [{direct:'alpha', nested:{value:'beta'}, array:['gamma']}]
    assert(fuzzysort.go('alpha', keyPaths, {key:'direct'}).length === 1, 'direct key path')
    assert(fuzzysort.go('beta', keyPaths, {key:'nested.value'}).length === 1, 'dotted key path')
    assert(fuzzysort.go('gamma', keyPaths, {key:['array', 0]}).length === 1, 'array key path')
    assert(fuzzysort.go('beta', keyPaths, {key:obj=>obj.nested.value}).length === 1, 'function key path')

    var preparedKey = fuzzysort.snapshot(keyPaths, {key:'nested.value'})
    assert(fuzzysort.go('beta', preparedKey)[0].obj === keyPaths[0], 'prepared key preserves object')
    var preparedKeys = fuzzysort.snapshot(keyPaths, {keys:['direct', 'nested.value']})
    assert(fuzzysort.go('alpha beta', preparedKeys)[0].obj === keyPaths[0], 'prepared keys preserve object')
    assert(fuzzysort.go('', preparedKey)[0].obj === keyPaths[0], 'prepared key empty search')

    var multiKeyTargets = [
      {name:'Elder Scrolls', description:'Fantasy role-playing game'},
      {name:'Portal', description:'First-person puzzle game'},
      {name:'Missing description'},
    ]
    var rawKeys = fuzzysort.go('scrolls fantasy', multiKeyTargets, {keys:['name', 'description']})
    var preparedMultiKeys = fuzzysort.snapshot(multiKeyTargets, {keys:['name', 'description']})
    var preparedKeysResults = fuzzysort.go('scrolls fantasy', preparedMultiKeys)
    assert(preparedKeysResults[0].obj === multiKeyTargets[0], 'prepared multiple keys preserves object')
    assert(preparedKeysResults[0].score === rawKeys[0].score, 'prepared multiple keys preserves score')
    assert(preparedKeysResults[0][0].highlight() === rawKeys[0][0].highlight(), 'prepared multiple keys preserves first key match')
    assert(preparedKeysResults[0][1].highlight() === rawKeys[0][1].highlight(), 'prepared multiple keys preserves second key match')

    // Highlight good matches in every key, plus the best match for any query
    // part that has no good match. This explains every part without noise.
    var pokemon = {
      description:'Bulbasaur can be seen napping in bright sunlight. There is a seed on its back. By soaking up the sun’s rays, the seed grows progressively larger.',
      type:'Pokemon: Grass, Poison',
    }
    var pokemonResult = fuzzysort.go('grass poison seed', [pokemon], {keys:['description', 'type']})[0]
    assert(pokemonResult[0].highlight() === 'Bulbasaur can be seen napping in bright sunlight. There is a <b>seed</b> on its back. By soaking up the sun’s rays, the seed grows progressively larger.', 'multi-key highlight keeps only strong part matches')
    assert(pokemonResult[1].highlight() === 'Pokemon: <b>Grass</b>, <b>Poison</b>', 'multi-key highlight keeps strong multi-part match')

    var preparedPokemon = fuzzysort.snapshot([pokemon], {keys:['description', 'type']})
    var preparedPokemonResult = fuzzysort.go('grass poison seed', preparedPokemon)[0]
    assert(preparedPokemonResult[0].highlight() === pokemonResult[0].highlight() && preparedPokemonResult[1].highlight() === pokemonResult[1].highlight(), 'prepared multi-key part-quality highlighting')

    var noisyHighlight = fuzzysort.go('alpha abc', [{exact:'alpha', noisy:'xxxxxxxxxxa xxxxxxxxxxb xxxxxxxxxxc'}], {keys:['exact', 'noisy']})[0]
    assert(noisyHighlight[0].highlight() === '<b>alpha</b>', 'multi-key highlight keeps exact match')
    assert(noisyHighlight[1].highlight() === 'xxxxxxxxxx<b>a</b> xxxxxxxxxx<b>b</b> xxxxxxxxxx<b>c</b>', 'multi-key highlight explains a weak part when it is the only match')

    var winningKeys = fuzzysort.go('alpha beta', [{both:'prefix alpha beta', exact:'alpha'}], {keys:['both', 'exact']})[0]
    assert(winningKeys[0].highlight() === 'prefix <b>alpha beta</b>' && winningKeys[1].highlight() === '<b>alpha</b>', 'multi-key highlight keeps good matches in other keys')

    var phraseTarget = 'While sleeping, it generates electricity in the sacs in its cheeks. If it’s not getting enough sleep'
    var phraseResult = fuzzysort.go('enough sleep', [{description:phraseTarget, other:'value'}], {keys:['description', 'other']})[0]
    assert(phraseResult[0].highlight() === 'While sleeping, it generates electricity in the sacs in its cheeks. If it’s not getting <b>enough sleep</b>', 'multi-key highlight preserves the better whole-query match')
    var partialPhraseResult = fuzzysort.go('enough sleep p', [{description:phraseTarget, other:'Pokemon'}], {keys:['description', 'other']})[0]
    assert(partialPhraseResult[0].highlight() === 'While sleeping, it generates electricity in the sacs in its cheeks. If it’s not getting <b>enough sleep</b>' && partialPhraseResult[1].highlight() === '<b>P</b>okemon', 'multi-key highlight preserves an exact adjacent subset')

    var singleKeyHighlight = fuzzysort.single('alpha beta', 'alpha and beta')
    assert(singleKeyHighlight.highlight() === '<b>alpha</b> and <b>beta</b>', 'single-key multi-word highlighting remains unchanged')

    // Prepared multi-word matching must preserve raw matching behavior across
    // word joins, backtracking, out-of-order terms, and long targets.
    var packedWordCases = [
      ['straw berry', 'strawberry'],
      ['zz cat', 'xcat--zzcat'],
      ['a bq', 'abx_bq'],
      ['bar foo baz', 'foobarbaz'],
      ['foo bar', 'x '.repeat(25) + 'foobar'],
    ]
    for(var packedWordI = 0; packedWordI < packedWordCases.length; packedWordI++) {
      var packedWordSearch = packedWordCases[packedWordI][0]
      var packedWordTarget = packedWordCases[packedWordI][1]
      var rawPackedWord = fuzzysort.single(packedWordSearch, packedWordTarget)
      var preparedPackedWord = fuzzysort.go(packedWordSearch, fuzzysort.snapshot([packedWordTarget]), {limit:1})[0]
      assert(preparedPackedWord.score === rawPackedWord.score, 'prepared packed multi-word score')
      assert(JSON.stringify(preparedPackedWord.indexes) === JSON.stringify(rawPackedWord.indexes), 'prepared packed multi-word indexes')
      assert(preparedPackedWord.highlight() === rawPackedWord.highlight(), 'prepared packed multi-word highlight')
    }

    var packedWordObject = {value:'strawberry'}
    var rawPackedWordKey = fuzzysort.go('straw berry', [packedWordObject], {key:'value'})[0]
    var preparedPackedWordKey = fuzzysort.go('straw berry', fuzzysort.snapshot([packedWordObject], {key:'value'}), {limit:1})[0]
    assert(preparedPackedWordKey.obj === packedWordObject, 'prepared packed multi-word key object')
    assert(preparedPackedWordKey.score === rawPackedWordKey.score && preparedPackedWordKey.highlight() === rawPackedWordKey.highlight(), 'prepared packed multi-word key result')

    var splitWordTargets = [
      {id:'split-forward', first:'alpha', second:'beta'},
      {id:'split-reversed', first:'beta', second:'alpha'},
      {id:'flags-only', first:'albe', second:'phata'},
    ]
    var rawSplitWords = fuzzysort.go('alpha beta', splitWordTargets, {keys:['first', 'second']})
    var preparedSplitWords = fuzzysort.go('alpha beta', fuzzysort.snapshot(splitWordTargets, {keys:['first', 'second']}), {limit:2})
    assert(rawSplitWords.length === 2 && preparedSplitWords.length === 2, 'prepared word rejection keeps cross-key matches and rejects flags-only rows')
    assert(preparedSplitWords[0].obj === rawSplitWords[0].obj && preparedSplitWords[1].obj === rawSplitWords[1].obj, 'prepared split words preserve ordering')
    assert(preparedSplitWords[0].score === rawSplitWords[0].score && preparedSplitWords[1].score === rawSplitWords[1].score, 'prepared split words preserve scores')

    var splitCharacterTargets = [
      {id:'split-characters', first:'a', second:'b'},
      {id:'whole-query', first:'ab', second:'other'},
      {id:'out-of-order', first:'ba', second:'other'},
    ]
    var rawSplitCharacters = fuzzysort.go('ab', splitCharacterTargets, {keys:['first', 'second']})
    var preparedSplitCharacters = fuzzysort.go('ab', fuzzysort.snapshot(splitCharacterTargets, {keys:['first', 'second']}))
    assert(rawSplitCharacters.length === 1 && rawSplitCharacters[0].obj.id === 'whole-query', 'multiple keys reject characters split across keys')
    assert(preparedSplitCharacters.length === 1 && preparedSplitCharacters[0].obj === rawSplitCharacters[0].obj, 'prepared multiple keys preserve per-key character rejection')
    assert(preparedSplitCharacters[0].score === rawSplitCharacters[0].score && preparedSplitCharacters[0][0].highlight() === rawSplitCharacters[0][0].highlight(), 'prepared per-key rejection preserves scores and highlighting')

    var preparedStrideTargets = [
      {id:'first-row', first:'alpha', second:'other', third:'value'},
      {id:'missing-middle', first:'other', third:'needle'},
      {id:'last-row', first:'other', second:'value', third:'omega'},
    ]
    var preparedStrides = fuzzysort.snapshot(preparedStrideTargets, {keys:['first', 'second', 'third']})
    var preparedStrideResult = fuzzysort.go('needle', preparedStrides)
    assert(preparedStrideResult.length === 1 && preparedStrideResult[0].obj === preparedStrideTargets[1], 'prepared flattened keys preserve row identity and key stride')
    assert(preparedStrideResult[0][0].target === '' && preparedStrideResult[0][1].target === '' && preparedStrideResult[0][2].target === 'needle', 'prepared flattened keys preserve unmatched, missing, and trailing values')
    var preparedStrideAll = fuzzysort.go('', preparedStrides)
    assert(preparedStrideAll.total === 3 && preparedStrideAll[2].obj === preparedStrideTargets[2] && preparedStrideAll[2][2].target === 'omega', 'prepared flattened keys preserve empty-search rows')
    var preparedNoKeys = fuzzysort.snapshot(preparedStrideTargets, {keys:[]})
    var preparedNoKeysAll = fuzzysort.go('', preparedNoKeys, {limit:2})
    assert(preparedNoKeysAll.length === 2 && preparedNoKeysAll.total === 3 && preparedNoKeysAll[0].length === 0 && preparedNoKeysAll[1].obj === preparedStrideTargets[1], 'prepared empty key lists preserve all results')

    var preparedShortKeys = fuzzysort.snapshot([{name:'foobar baz', description:'other value'}], {keys:['name', 'description']})
    assert(fuzzysort.go('b', preparedShortKeys)[0][0].indexes[0] === 7, 'prepared multiple keys one-character optimization')
    var twoCharacterResult = fuzzysort.go('ba', preparedShortKeys)[0][0]
    assert(twoCharacterResult.indexes[0] === 7 && twoCharacterResult.indexes[1] === 8, 'prepared multiple keys two-character optimization')

    // Targets at this boundary skip Uint16 indexes and use the regular matcher.
    var uint16BoundaryTarget = 'a'.repeat(65535)
    var rawBoundaryResult = fuzzysort.go('aaaa', [uint16BoundaryTarget], {limit:1})[0]
    var preparedBoundaryResult = fuzzysort.go('aaaa', fuzzysort.snapshot([uint16BoundaryTarget]), {limit:1})[0]
    assert(preparedBoundaryResult.score === rawBoundaryResult.score, 'prepared long value score at Uint16 boundary')
    assert(JSON.stringify(preparedBoundaryResult.indexes) === JSON.stringify(rawBoundaryResult.indexes), 'prepared long value indexes at Uint16 boundary')

    var uint16BoundaryWords = 'a'.repeat(65532) + 'bbb'
    var rawBoundaryWords = fuzzysort.single('aaaa bbb', uint16BoundaryWords)
    var preparedBoundaryWords = fuzzysort.go('aaaa bbb', fuzzysort.snapshot([uint16BoundaryWords]), {limit:1})[0]
    assert(preparedBoundaryWords.score === rawBoundaryWords.score, 'prepared long multi-word score at Uint16 boundary')
    assert(JSON.stringify(preparedBoundaryWords.indexes) === JSON.stringify(rawBoundaryWords.indexes), 'prepared long multi-word indexes at Uint16 boundary')

    var boundaryObjects = [{name:uint16BoundaryTarget, description:'other'}]
    var rawBoundaryKeys = fuzzysort.go('aaaa', boundaryObjects, {keys:['name', 'description'], limit:1})[0]
    var preparedBoundaryKeys = fuzzysort.go('aaaa', fuzzysort.snapshot(boundaryObjects, {keys:['name', 'description']}), {limit:1})[0]
    assert(preparedBoundaryKeys.score === rawBoundaryKeys.score, 'prepared long keys score at Uint16 boundary')
    assert(JSON.stringify(preparedBoundaryKeys[0].indexes) === JSON.stringify(rawBoundaryKeys[0].indexes), 'prepared long keys indexes at Uint16 boundary')

    // Limited prepared multi-key searches compute with internal matches, but
    // only materialize candidates that can enter the result heap.
    var limitedKeyTargets = [
      {id:'weak', name:'a----b'},
      {id:'best-first', name:'ab'},
      {id:'best-later', name:'ab'},
      {id:'best-other-key', description:'ab'},
    ]
    var limitedKeyOptions = {keys:['name', 'description'], limit:1}
    var rawLimitedKeys = fuzzysort.go('ab', limitedKeyTargets, limitedKeyOptions)
    var preparedLimitedKeys = fuzzysort.go('ab', fuzzysort.snapshot(limitedKeyTargets, limitedKeyOptions), {limit:1})
    assert(preparedLimitedKeys.length === 1 && preparedLimitedKeys.total === 4, 'prepared keys limit preserves total')
    assert(preparedLimitedKeys[0].obj === limitedKeyTargets[1], 'prepared keys limit replaces weak result and keeps first best tie')
    assert(preparedLimitedKeys[0][0].highlight() === '<b>ab</b>', 'prepared keys limit preserves highlighting')
    assert(preparedLimitedKeys[0].score === rawLimitedKeys[0].score, 'prepared keys limit preserves score')

    var bestThreshold = rawLimitedKeys[0].score * .999
    var rawThresholdKeys = fuzzysort.go('ab', limitedKeyTargets, {keys:['name', 'description'], limit:2, threshold:bestThreshold})
    var preparedThresholdKeys = fuzzysort.go('ab', fuzzysort.snapshot(limitedKeyTargets, limitedKeyOptions), {limit:2, threshold:bestThreshold})
    assert(preparedThresholdKeys.total === rawThresholdKeys.total, 'prepared keys threshold preserves total')
    assert(preparedThresholdKeys.length === rawThresholdKeys.length, 'prepared keys threshold preserves limit')
    for(var thresholdI = 0; thresholdI < rawThresholdKeys.length; thresholdI++) {
      assert(preparedThresholdKeys[thresholdI].obj === rawThresholdKeys[thresholdI].obj, 'prepared keys threshold preserves ordering')
      assert(preparedThresholdKeys[thresholdI].score === rawThresholdKeys[thresholdI].score, 'prepared keys threshold preserves score')
      for(var thresholdK = 0; thresholdK < 2; thresholdK++) {
        assert(preparedThresholdKeys[thresholdI][thresholdK].target === rawThresholdKeys[thresholdI][thresholdK].target, 'prepared keys threshold preserves key target')
        assert(JSON.stringify(preparedThresholdKeys[thresholdI][thresholdK].indexes) === JSON.stringify(rawThresholdKeys[thresholdI][thresholdK].indexes), 'prepared keys threshold preserves key indexes')
      }
    }

    var limitedScoreFnCalls = []
    var preparedLimitedScored = fuzzysort.snapshot([
      {name:'a', rank:2},
      {name:'a', rank:0},
      {name:'a', rank:5},
    ], {keys:['name']})
    var limitedScoreFnResults = fuzzysort.go('a', preparedLimitedScored, {
      limit:1,
      threshold:2,
      scoreFn: result => {
        limitedScoreFnCalls.push(result)
        assert(result[0].indexes[0] === 0 && result[0].highlight() === '<b>a</b>', 'prepared keys scoreFn sees materialized key result')
        return result.obj.rank
      },
    })
    assert(limitedScoreFnCalls.length === 3, 'prepared keys scoreFn runs before limit and threshold')
    assert(limitedScoreFnCalls[0] !== limitedScoreFnCalls[1] && limitedScoreFnCalls[1] !== limitedScoreFnCalls[2], 'prepared keys scoreFn receives distinct results')
    assert(limitedScoreFnResults.length === 1 && limitedScoreFnResults.total === 2, 'prepared keys scoreFn limit preserves total')
    assert(limitedScoreFnResults[0].obj.rank === 5, 'prepared keys scoreFn limit preserves ordering')
    multiKeyTargets[0].name = 'Changed after prepare'
    assert(fuzzysort.go('elder', preparedMultiKeys).length === 1, 'prepared multiple keys is a searchable snapshot')
    assert(fuzzysort.go('elder', multiKeyTargets, {keys:['name', 'description']}).length === 0, 'raw multiple keys reflects changes')

    var scoreFnCalls = 0
    var scored = fuzzysort.go('a', [{name:'a', rank:2}, {name:'a', rank:3}, {name:'a', rank:0}], {
      keys: ['name'],
      scoreFn: result => { ++scoreFnCalls; return result.obj.rank },
    })
    assert(scoreFnCalls === 3, 'scoreFn called for every matching object')
    assert(scored.length === 2 && scored[0].obj.rank === 3 && scored[1].obj.rank === 2, 'scoreFn ordering and zero filtering')

    var stringScoreFnCalls = 0
    var scoredStrings = fuzzysort.go('a', ['a', 'ba', 'ca'], {
      limit: 1,
      threshold: 2,
      scoreFn: result => {
        ++stringScoreFnCalls
        assert(result.indexes.length === 1, 'string scoreFn sees a materialized result')
        return result.target === 'ba' ? 5 : result.target === 'ca' ? 0 : 2
      },
    })
    assert(stringScoreFnCalls === 3, 'string scoreFn runs before limit and threshold')
    assert(scoredStrings.length === 1 && scoredStrings.total === 2 && scoredStrings[0].target === 'ba', 'string scoreFn orders, filters, and preserves total')

    var preparedStringScoreFnCalls = 0
    var preparedScoredStrings = fuzzysort.go('a', fuzzysort.snapshot(['a', 'ba']), {
      scoreFn: result => { ++preparedStringScoreFnCalls; return result.target === 'ba' ? 2 : 1 },
    })
    assert(preparedStringScoreFnCalls === 2 && preparedScoredStrings[0].target === 'ba', 'prepared string scoreFn')

    var keyScoreTargets = [{name:'a', rank:2}, {name:'a', rank:3}, {name:'a', rank:0}]
    var keyScored = fuzzysort.go('a', keyScoreTargets, {
      key: 'name',
      scoreFn: result => result.obj.rank,
    })
    assert(keyScored.length === 2 && keyScored[0].obj.rank === 3, 'key scoreFn ordering and zero filtering')

    var preparedKeyScored = fuzzysort.go('a', fuzzysort.snapshot(keyScoreTargets, {key:'name'}), {
      scoreFn: result => result.obj.rank,
    })
    assert(preparedKeyScored.length === 2 && preparedKeyScored[0].obj.rank === 3, 'prepared key scoreFn')

    scoreFnCalls = 0
    var preparedScored = fuzzysort.snapshot([{name:'a', rank:2}, {name:'a', rank:3}], {keys:['name']})
    var preparedScoreResults = fuzzysort.go('a', preparedScored, {
      scoreFn: result => { ++scoreFnCalls; return result.obj.rank },
    })
    assert(scoreFnCalls === 2 && preparedScoreResults[0].obj.rank === 3, 'prepared keys scoreFn')

    // Check byte-table overflow, inserted word boundaries and scratch indexes.
    var phrases = ['a'.repeat(254) + 'B', 'a.b', 'ab c', 'bab', 'a.'.repeat(25) + 'bc', 'a b c']
    var phraseSnapshot = fuzzysort.snapshot(phrases)
    for(const query of ['b', 'a b', 'b a', 'a b c', 'ab c', 'a  b', 'b']) {
      const describe = rows => [rows.total, rows.map(r => [r.target, r.score, r.indexes])]
      const expected = describe(fuzzysort.go(query, phrases, {limit:3}))
      const actual = describe(fuzzysort.go(query, phraseSnapshot, {limit:3}))
      assert(JSON.stringify(actual) === JSON.stringify(expected), 'snapshot phrase parity', query)
    }
    var splits = fuzzysort.snapshot(['prefix', 'abcdef', 'ab cd ef', 'abc def', 'def abc'])
    for(const query of ['ab cd ef', 'ab cd', 'cd ef', 'ef ab', 'ab cd ef']) {
      const options = {threshold:0}
      const actual = fuzzysort.go(query, splits, options)
      for(const r of actual) {
        const expected = fuzzysort.single(query, r.target)
        assert(r.score === expected.score && r.highlight() === expected.highlight(), 'word splits stay local to each phrase', query)
      }
    }
    var nested = fuzzysort.snapshot(['a', 'ab', 'ax', 'z', 'zz', 'zzz'])
    var nestedResults = fuzzysort.go('a', nested, {scoreFn(r) {
      if(r.target === 'a') assert(fuzzysort.go('z', nested).total === 3, 'nested callback search')
      return 1
    }})
    assert(nestedResults.total === 3 && nestedResults.every(r => r.target.startsWith('a')), 'nested search preserves outer rows')
    assert(fuzzysort.go('ab', nested).total === 1, 'nested search preserves prefix hits')
    var missing = fuzzysort.snapshot([{name:'abc'}], {keys:['name','unknown']})
    for(const query of ['', 'a', 'ab', 'a']) {
      const absent = fuzzysort.go(query, missing)[0][1]
      assert(absent.indexes.length === 0, 'unmatched keys own their indexes')
      absent.indexes = [1]
    }
    var mutable = Array.from({length:512}, () => ({name:'abc'}))
    assert(fuzzysort.go('abc', mutable, {key:'name', limit:2}).total === 512, 'duplicate values counted')
    mutable[1].name = 'xyz'
    mutable.reverse()
    assert(fuzzysort.go('xyz', mutable, {key:'name'})[0].obj === mutable[510], 'positional cache checks current key value')

    var unread = fuzzysort.go('render', ['PreRender/render target'], {limit:1})[0]
    var rawScore = unread._score
    var rawIndexes = unread._indexes
    unread.score; unread.indexes; unread.highlight()
    assert(unread._score === rawScore && unread._indexes === rawIndexes, 'reading public fields does not mutate raw result')
  }
}















// helper function nonsense
function assert(b, ...m) {
  if(!b) {
    console.error('ASSERTION FAILED!', ...m)
    assert.failed = true
  }

  assert.count += 1
}
assert.count = 0

// List candidates best first. Use testSorting1 when only the winner matters.
function testSorting(search, ...targets) {
  checkOrder(search, targets, targets.length)
}
function testSorting1(search, ...targets) {
  checkOrder(search, targets, 1)
}
function checkOrder(search, targets, count) {
  // A tie or a sort that just preserves input order shouldn't pass.
  const expected = targets.slice(0, count)
  for(const input of [targets.slice().reverse(), targets]) {
    const results = fuzzysort.go(search, input)
    const ok = results.length === targets.length && expected.every((target, i) =>
      results[i].target === target && (!results[i+1] || results[i].score > results[i+1].score))
    assert(ok, 'ranking', JSON.stringify(search), 'expected', expected, 'from', input,
      'got', results.map(r => [r.target, r.score]))
    if(!ok) break
  }
}

function testOrdering() {
  { // Unicode word starts and continuations
    testSorting('β', 'βα', 'α β', 'αβ')
    for(const [query, text, indexes] of [
      ['β', 'αβ β', '3'], ['е', 'перед елкой', '6'], ['δσ', 'ΔΤΠΣerver', '0,3'],
      ['b', 'a中b b', '4'], ['b', 'a١b b', '4'], ['b', 'aिb b', '4'], ['b', 'a𐐨b b', '5'],
      ['語', '実践日本語入門', '4'],
    ]) {
      for(const input of [[text], fuzzysort.snapshot([text])]) {
        assert(fuzzysortApi.go(query, input)[0]?.indexes.join() === indexes, 'Unicode word start', query, text)
      }
    }
  }

  { // Regressions
    testNomatch('AsyncTaskDownloadImage.h', 'adio')
    testSorting('adio', 'AudioDeviceIO.h', 'Audio.h')
    testSorting1('note', 'node/noTe', 'not one that evening')

    var substringBoundaryResults = fuzzysort.go('your mom', [
      'Seize your moment.',
      'Your mom goes to college.',
    ])
    assert(substringBoundaryResults[0].target === 'Your mom goes to college.', 'substring ending at word boundary')
    assert(fuzzysort.single('foo', 'x foo! end').score > fuzzysort.single('foo', 'x food end').score, 'substring ending before punctuation')
    assert(fuzzysort.single('ab', 'x abC').score > fuzzysort.single('ab', 'x abc').score, 'substring ending at camel-case boundary')

    // https://github.com/home-assistant/frontend/discussions/12590#discussioncomment-2694018
    testSorting1('er.life360', 'device-tracker.life360_iphone_6', 'sendor.battery_life360_iphone_6')
  }

  { // order should matter when using spaces
    testSorting1('c man', 'CheatManager.h', 'ManageCheats.h');
    testSorting1('man c', 'ManageCheats.h', 'CheatManager.h');

    testNomatch('ThisCheatsStuff.m', 'man c')
    testSorting('man c', 'ThisManagesStuff.c', 'ThisCheatsStuff.man')
    testSorting1('c man', 'ThisCheatsStuff.man', 'ThisManagesStuff.c');
  }

  { // Prefer jumps to word starts over shorter matches with mid-word gaps.
    testSorting('prnt', 'Project Release Notes Template', 'Print')
    testSorting('rdme', 'RemoteDataModelEditor', 'README.md')
    testSorting('dwn', 'Dashboard Widget Names', 'Download')
    testSorting('cpjs', 'CommandPalette.js', 'components/pages/jobs.spec.ts', 'copy.json')
    testSorting('usjs', 'UserSettings.js', 'utils.js')

    // Ranking alone wouldn't catch the default threshold hiding the file.
    const files = fuzzysortApi.go('cpjs', ['copy.json', 'CommandPalette.js'])
    assert(files[0]?.target === 'CommandPalette.js', 'cpjs finds CommandPalette.js with default options')
  }

  { // Command palette: exact label, complete token, prefix, then partial word
    testSorting('save', 'Save', 'Save As', 'Savepoint', 'Autosave')
    testSorting('git', 'Git', 'Git: Pull', 'GitHub Pull Requests', 'Digital Signature')
    testSorting('tab', 'New Tab', 'New Table')
    testSorting('log', 'Log Out', 'Login')
    testSorting('edit', 'Edit File', 'Editor')
    testSorting('ip', 'IP Address', 'iPad')

    // A whole word buried in a long label shouldn't displace a short prefix.
    testSorting('edit', 'Editor', 'Preferences: Edit Keyboard Shortcuts')
    testSorting('auth', 'author.ts', 'packages/client/src/auth.ts')

    // With only one slot, the early prefix must not prune the better match.
    const best = fuzzysort.go('ip', ['iPad', 'IP Address'], {limit:1})
    assert(best[0]?.target === 'IP Address', 'word boundary bonus with limit:1')
    testSorting('open', 'Open File', 'Reopen File')
    testSorting('copy', 'Copy Path', 'Copy Relative Path', 'Make a Copy of This File')
    testSorting('f', 'Files', 'New File', 'Preferences')
    testSorting1('fmt', 'Find Matching Tag', 'Format Document', 'File Management Tools')
  }

  { // Go to symbol: initials and typed chunks should land on boundaries
    testSorting('guc', 'getUserConfig', 'getCurrentUserConfig', 'getUserAccount')
    testSorting('gu', 'getUser', 'getCurrentUser', 'getCurrentLoggedInUser')
    testSorting('getid', 'getId', 'getUserId', 'getCurrentUserId')
    testSorting('btn', 'btn', 'btn_primary', 'button')
    testSorting('usr', 'usr', 'user', 'unsubscriber')
    testSorting('cfg', 'config', 'configuration')
    testSorting('http', 'HTTP', 'httpClient', 'XMLHttpRequest')
    testSorting('api', 'APIPage.cs', 'PreWindowsApi.h')
    for(const [query, name, indexes] of [['xhr','XMLHttpRequest','0,3,7'], ['hs','HTTPServer','0,4'], ['ua','URLAddress','0,3']]) {
      for(const targets of [[name], fuzzysortApi.snapshot([name])]) {
        const hit = fuzzysortApi.go(query, targets)[0]
        assert(hit?.indexes.join() === indexes, 'initials after an acronym at the default threshold', name)
      }
    }
    testSorting1('fb', 'FooBar', 'Foobar', 'Feedback', 'FileBrowserSettings')
    testSorting1('rts', 'render_target_size', 'renderer_texture_settings', 'reports')
  }

  { // Quick open: repeated fragments, extensions and deep paths
    testSorting('index', 'index.ts', 'src/index.ts', 'src/components/index.ts')
    testSorting('app.ts', 'app.ts', 'app.tsx', 'app.test.ts')
    testSorting('app', 'App.tsx', 'App.test.tsx', 'src/components/App.test.tsx')
    testSorting('auth', 'src/auth.ts', 'src/author.ts', 'src/oauth.ts')
    testSorting('readme', 'README.md', 'docs/README.md', 'docs/guides/README.md')
    testSorting('util', 'src/util.js', 'src/utils.js', 'src/futility.js')
    testSorting('test.js', 'test.js', 'src/test.js', 'src/contest.js')
    testSorting1('user.ts', 'src/models/user.ts', 'src/user.test.ts', 'src/superuser.ts')
    testSorting1('settings', 'src/settings.json', 'src/resettings.json', 'src/settings/settings.json')
    testSorting('auth', 'src/lib/auth.ts', 'author.ts', 'oauth.ts')
  }

  { // Multi-term queries: phrase, proximity and direction
    testSorting('new file', 'New File', 'New File Window', 'New Empty File', 'File New')
    testSorting('dark mode', 'Dark Mode', 'Enable Dark Mode', 'Enable Dark Color Mode')
    testSorting('new tab', 'Open New Tab', 'New Table')
    testSorting('open tab', 'Open Tab', 'Open New Tab', 'Tab Open')
    testSorting('user set', 'User Settings', 'User Profile Settings', 'Settings for User')
    testSorting('set user', 'Settings for User', 'User Settings')
    testSorting('git log', 'Git Log', 'Git: Show Log', 'Git: Show Commit History Log')
    testSorting('a b', 'A B', 'A to B', 'B to A')
    testSorting('src app', 'src/app.ts', 'src/components/app.ts', 'app/src.ts')
    testSorting('react dom', 'react-dom', 'react-native-dom')
    testSorting('git com', 'Git: Commit', 'GitHub: Compare Changes')
    testSorting1('new york', 'New York City', 'Newark, York County', 'York New Town')
  }

  { // Contacts, titles and product pickers
    testSorting('ann', 'Ann', 'Ann Smith', 'Anna Smith', 'Joanne Smith')
    testSorting('js', 'Jane Smith', 'Jane Elizabeth Smith', 'James')
    testSorting('jose', 'José', 'José Silva', 'Joseph Silva')
    testSorting('j sm', 'John Smith', 'John David Smith', 'Smith, John')
    testSorting('cafe', 'Café', 'Café Noir', 'Cafeteria')
    testSorting('poke', 'Pokémon', 'Slowpoke')
    testSorting('portal', 'Portal', 'Portal 2', 'Portal Knights')
    testSorting('code', 'VS Code', 'Codec')
    testSorting1('star', 'Star Wars', 'Stardew Valley', 'Gaming All-Stars')
    testSorting('pro', 'MacBook Pro', 'MacBook Processor')
    testSorting('x1', 'X1', 'X1 Carbon', 'ThinkPad X1 Carbon')
    testSorting('v2', 'v2', 'API v2', 'API v20')
    testSorting('ps5', 'PS5', 'PS5 Controller', 'PlayStation 5')
    testSorting('iphone 15', 'iPhone 15', 'iPhone 15 Pro', 'iPhone 11 5G')
  }

  { // Contiguous runs vs scattered letters, including misleading early hits
    testSorting('map', 'Map', 'Road Map', 'Road Mapping', 'Bitmap')
    testSorting('node', 'Node.js', 'Download Node.js', 'Download Notes and Demos')
    testSorting('port', 'Import Port', 'Import Part')
    testSorting('react', 'React', 'React Router', 'Create React App', 'Redact')
    testSorting('mail', 'Mail', 'Mail Settings', 'Email Settings')
    testSorting('doc', 'API Docs', 'API Documentation', 'Undocumented')
    testSorting('rdme', 'README', 'ReadMessage', 'randomize')
    testSorting('fb', 'FooBar', 'FooBigBar', 'Foobar')
  }
}
function test(target, ...searches) {
  var last_score = Infinity
  var needs_to_fail = false
  for (var i = 0; i < searches.length; i++) {

    var search = searches[i]
    if(search === null) {
      needs_to_fail = true
      continue
    }

    const result = fuzzysort.single(searches[i], target)
    assertResultIntegrity(result)
    var score = undefined
    if(result) score = result.score

    var info = {score, last_score, target, search}
    if(needs_to_fail) {
      assert(score===undefined, info)
    } else {
      assert(score!==undefined, info)
      assert(score<=last_score, info)
      last_score = score
    }
  }
}
function testStrict(target, ...searches) {
  for(const search of searches) {
    const result = fuzzysort.single(search, target)
    assert(result && result.score>.5, {search, result})
    assertResultIntegrity(result)
  }
}
function testSimple(target, ...searches) {
  for(const search of searches) {
    const result = fuzzysort.single(search, target)
    assert(result && result.score<=.5, {search, result})
    assertResultIntegrity(result)
  }
}
function testSubstr(target, ...searches) {
  for(const search of searches) {
    const result = fuzzysort.single(search, target)
    assert(result && result.score<-100 && result.score>.5, {search, result})
    assertResultIntegrity(result)
  }
}
function testNomatch(target, ...searches) {
  for(const search of searches) {
    const result = fuzzysort.single(search, target)
    assert(result===null, {search, result})
  }
}

// result.indexes must be increasing
function assertResultIntegrity(result) {
  if(result === null) return true
  var lastMatchI = null
  var indexes = result.indexes
  for(let i=0; i<indexes.length; i++) { const matchI = indexes[i]
  // for(let i=0; i<result.indexes.len; i++) { const matchI = result.indexes[i]
  // for(const matchI of result.indexes) {
    if(lastMatchI === null) {
      lastMatchI = matchI
    } else {
      if(lastMatchI >= matchI) {
        assert(false, result)
        return false
      }
      lastMatchI = matchI
    }
  }
}



async function benchmarks() {

  console.log('now benching ...')

  // Focused common paths. Keep these separate so a regression in one workload
  // is not hidden by faster operations bundled into the same benchmark.
  const focusedSingleTarget = 'C:/Project/Renderer/RenderTarget.cpp'
  bench('single raw cached target', function() {
    fuzzysort.single('render', focusedSingleTarget)
  }, config)
  bench('single successful non-substring', function() {
    fuzzysort.single('rtrgt', 'C:/Project/Renderer/RenderTarget.cpp')
  }, config)
  bench('single unsuccessful bitflags', function() {
    fuzzysort.single('qz', 'C:/Project/Renderer/RenderTarget.cpp')
  }, config)
  bench('single unsuccessful scan', function() {
    fuzzysort.single('zcr', 'C:/Project/Renderer/RenderTarget.cppz')
  }, config)
  bench('single character', function() {
    fuzzysort.single('r', 'C:/Project/Renderer/RenderTarget.cpp')
  }, config)
  bench('snapshot + go ascii target', function() {
    var prepared = fuzzysort.snapshot(['C:/Project/Renderer/RenderTarget.cpp'])
    fuzzysort.go('', prepared, {limit:1})
  }, config)
  bench('snapshot + go unicode target', function() {
    var prepared = fuzzysort.snapshot(['Café/レンダラー/RenderTarget.cpp'])
    fuzzysort.go('', prepared, {limit:1})
  }, config)

  const focusedPrepared = testdata_prepared.ue4_files
  const focusedRaw = testdata.ue4_files
  const focusedObjects = testdata_obj.ue4_files
  const focusedNestedObjects = focusedRaw.map(str => ({nested:{str}}))
  const steamPrepared = testdata_prepared.steam_games
  const steamRaw = testdata.steam_games

  // Data-cold latency is hidden by the throughput benchmarks because their first
  // call prepares and warms the targets for every subsequent loop iteration.
  benchCold('snapshot all UE4 targets', function() {
    return focusedRaw
  }, function(targets) {
    var prepared = fuzzysort.snapshot(targets)
    fuzzysort.go('', prepared, {limit:1})
  })
  benchCold('first go raw UE4 targets', function() {
    fuzzysort.cleanup()
    return focusedRaw
  }, function(targets) {
    fuzzysort.go('render', targets, {limit:10})
  })
  benchCold('first go prepared UE4 targets', function() {
    fuzzysort.cleanup()
    return fuzzysort.snapshot(focusedRaw)
  }, function(targets) {
    fuzzysort.go('render', targets, {limit:10})
  })
  benchCold('second go prepared UE4 targets', function() {
    fuzzysort.cleanup()
    var targets = fuzzysort.snapshot(focusedRaw)
    fuzzysort.go('render', targets, {limit:10})
    return targets
  }, function(targets) {
    fuzzysort.go('render', targets, {limit:10})
  })

  // Steam is large enough to expose first-keystroke costs which are difficult to
  // see in the smaller UE4 set. Setup remains outside the measured interval.
  const syncMs = benchCold('snapshot all Steam targets', function() {
    return steamRaw
  }, function(targets) {
    var prepared = fuzzysort.snapshot(targets)
    fuzzysort.go('', prepared, {limit:1})
  }, {samplecount:15})
  // Wait for background completion without go() forcing a synchronous build.
  if(!useMinified) { // _done and _error are mangled in the minified build.
    const samples = []
    for(let i = 0; i < 5; i++) {
      const start = getms()
      const snapshot = fuzzysort.snapshot(steamRaw)
      while(!snapshot._done) {
        if(getms() - start > 30000) throw new Error('Background snapshot stalled')
        await new Promise(resolve => setTimeout(resolve, 1))
      }
      if(snapshot._error) throw snapshot._error
      samples.push(getms() - start)
    }
    const asyncMs = samples.sort((a,b) => a-b)[2]
    console.log(`async snapshot all Steam targets | ${asyncMs.toFixed(2)} ms | ${(asyncMs / syncMs).toFixed(2)}x sync time`)
    if(asyncMs > syncMs * 2) throw new Error('Background snapshot took more than twice as long as sync')
  }
  benchCold('first "e" raw Steam targets', function() {
    fuzzysort.cleanup()
    return steamRaw
  }, function(targets) {
    fuzzysort.go('e', targets, {limit:10})
  }, {samplecount:15})
  benchCold('first "e" prepared Steam targets', function() {
    fuzzysort.cleanup()
    return fuzzysort.snapshot(steamRaw)
  }, function(targets) {
    fuzzysort.go('e', targets, {limit:10})
  }, {samplecount:15})
  benchCold('second "e" prepared Steam targets', function() {
    fuzzysort.cleanup()
    var targets = fuzzysort.snapshot(steamRaw)
    fuzzysort.go('e', targets, {limit:10})
    return targets
  }, function(targets) {
    fuzzysort.go('e', targets, {limit:10})
  }, {samplecount:15})

  // Realistic cold interactions: a user types a one-, two-, then three-letter
  // query over the full 183k-row collection. Every sample gets fresh data/query
  // state; snapshot preparation is excluded only for the explicitly "ready"
  // cases, which model an application that indexed before accepting input.
  const typeShortQuery = targets => {
    fuzzysort.go('e', targets, {limit:10})
    fuzzysort.go('el', targets, {limit:10})
    fuzzysort.go('eld', targets, {limit:10})
  }
  const finishSnapshot = targets => {
    fuzzysort.go('', targets, {limit:1})
    return targets
  }
  const coldSamples = {samplecount:7}
  for(const query of ['e', 'el', 'eld']) {
    benchCold(`cold first "${query}" ready Steam snapshot`, function() {
      fuzzysort.cleanup()
      return finishSnapshot(fuzzysort.snapshot(steamRaw))
    }, function(targets) {
      fuzzysort.go(query, targets, {limit:10})
    }, coldSamples)
  }
  benchCold('cold type "eld" raw Steam strings', function() {
    fuzzysort.cleanup()
    return steamRaw
  }, typeShortQuery, coldSamples)
  benchCold('cold type "eld" new Steam snapshot', function() {
    fuzzysort.cleanup()
    return fuzzysort.snapshot(steamRaw)
  }, typeShortQuery, coldSamples)
  benchCold('cold type "eld" ready Steam snapshot', function() {
    fuzzysort.cleanup()
    return finishSnapshot(fuzzysort.snapshot(steamRaw))
  }, typeShortQuery, coldSamples)
  bench('go prepared limit 1', function() {
    fuzzysort.go('render', focusedPrepared, {limit:1})
  }, config)
  bench('go prepared limit 10', function() {
    fuzzysort.go('render', focusedPrepared, {limit:10})
  }, config)
  bench('go prepared limit 100 focused', function() {
    fuzzysort.go('render', focusedPrepared, {limit:100})
  }, config)
  bench('go prepared unlimited focused', function() {
    fuzzysort.go('render', focusedPrepared)
  }, config)
  bench('go prepared threshold', function() {
    fuzzysort.go('render', focusedPrepared, {limit:10, threshold:.5})
  }, config)

  bench('go Steam "e" limit 10', function() {
    fuzzysort.go('e', steamPrepared, {limit:10})
  }, config)
  bench('go Steam "e" limit 100', function() {
    fuzzysort.go('e', steamPrepared, {limit:100})
  }, config)
  bench('go Steam "e" unlimited', function() {
    fuzzysort.go('e', steamPrepared)
  }, config)

  bench('go Steam "el" limit 10', function() {
    fuzzysort.go('el', steamPrepared, {limit:10})
  }, config)
  // Exercise the matcher rather than repeated-query history, with API defaults.
  const steamQueries = ['e', 'el', 'eld', 's', 'st', 'sta']
  let steamIndex = 0
  bench('go Steam changing prefixes limit 10', function() {
    fuzzysortApi.go(steamQueries[steamIndex++ % steamQueries.length], steamPrepared, {limit:10})
  }, config)

  bench('go raw cached limit 10', function() {
    fuzzysort.go('render', focusedRaw, {limit:10})
  }, config)
  bench('go raw cold cache limit 10', function() {
    fuzzysort.cleanup()
    fuzzysort.go('render', focusedRaw, {limit:10})
  }, config)

  bench('go key direct', function() {
    fuzzysort.go('render', focusedObjects, {key:'str', limit:10})
  }, config)
  bench('go key dotted', function() {
    fuzzysort.go('render', focusedNestedObjects, {key:'nested.str', limit:10})
  }, config)
  bench('go key array', function() {
    fuzzysort.go('render', focusedNestedObjects, {key:['nested', 'str'], limit:10})
  }, config)
  bench('go key function', function() {
    fuzzysort.go('render', focusedObjects, {key:obj=>obj.str, limit:10})
  }, config)
  bench('go keys focused', function() {
    fuzzysort.go('render', focusedObjects, {keys:['str', 'alt'], limit:10})
  }, config)
  bench('go keys scoreFn', function() {
    fuzzysort.go('render', focusedObjects, {keys:['str', 'alt'], limit:10, scoreFn:results=>results.score})
  }, config)

  bench('go results unread', function() {
    fuzzysort.go('render', focusedPrepared, {limit:10})
  }, config)
  bench('go results score read', function() {
    var results = fuzzysort.go('render', focusedPrepared, {limit:10})
    for(var i=0; i<results.length; ++i) results[i].score
  }, config)
  bench('go results indexes read', function() {
    var results = fuzzysort.go('render', focusedPrepared, {limit:10})
    for(var i=0; i<results.length; ++i) results[i].indexes
  }, config)

  bench('spaces & keys', function() {
    fuzzysort.go('github react',      testdata_obj.urls_and_titles, {keys: ['str.title', 'str.url'], limit:100})
    fuzzysort.go('zom query',         testdata_obj.urls_and_titles, {keys: ['str.title', 'str.url'], limit:100})
    fuzzysort.go('image video gif',   testdata_obj.urls_and_titles, {keys: ['str.title', 'str.url'], limit:100})
  }, config)

  const results = fuzzysort.go('e', testdata_prepared.ue4_files, {limit:100})
  bench('highlight', function() {
    for(const result of results) result.highlight()
  }, config)
  bench('highlight callback', function() {
    for(const result of results) result.highlight(m => `<sup>${m}</sup>`)
  }, config)

  bench('tricky', function() {
    fuzzysort.single('prrun', 'C:/users/farzher/dropbox/someotherfolder/pocket rumble refactor/Run.bat')
  }, config)
  bench('tricky space', function() {
    fuzzysort.single('pr run', 'C:/users/farzher/dropbox/someotherfolder/pocket rumble refactor/Run.bat')
  }, config)
  bench('tricky lot of space', function() {
    fuzzysort.single('pr run      e     e e e        e      e e ee         e     e', 'C:/users/farzher/dropbox/someotherfolder/pocket rumble refactor/Run.bat')
  }, config)

  bench('go prepared spaces', function() {
    fuzzysort.go('n n  n    n     e', testdata_prepared.ue4_files, {limit:100})
    fuzzysort.go(' e ',               testdata_prepared.ue4_files, {limit:100})
    fuzzysort.go('m render .h',       testdata_prepared.ue4_files, {limit:100})
  }, config)
  bench('go key spaces', function() {
    fuzzysort.go('n n  n    n     e', testdata_obj.ue4_files, {key: 'str', limit:100})
    fuzzysort.go(' e ',               testdata_obj.ue4_files, {key: 'str', limit:100})
    fuzzysort.go('m render .h',       testdata_obj.ue4_files, {key: 'str', limit:100})
  }, config)

  bench('go prepared', function() {
    fuzzysort.go('nnnne', testdata_prepared.ue4_files, {limit:100})
    fuzzysort.go('e', testdata_prepared.ue4_files, {limit:100})
    fuzzysort.go('mrender.h', testdata_prepared.ue4_files, {limit:100})
  }, config)
  bench('go prepared nolimit', function() {
    fuzzysort.go('nnnne', testdata_prepared.ue4_files)
    fuzzysort.go('e', testdata_prepared.ue4_files)
    fuzzysort.go('mrender.h', testdata_prepared.ue4_files)
  }, config)
  const preparedObjects = fuzzysort.snapshot(testdata_obj.ue4_files, {key:'str'})
  bench('go prepared key', function() {
    fuzzysort.go('nnnne', preparedObjects, {limit:100})
    fuzzysort.go('e', preparedObjects, {limit:100})
    fuzzysort.go('mrender.h', preparedObjects, {limit:100})
  }, config)
  bench('go key', function() {
    fuzzysort.go('nnnne', testdata_obj.ue4_files, {key: 'str', limit:100})
    fuzzysort.go('e', testdata_obj.ue4_files, {key: 'str', limit:100})
    fuzzysort.go('mrender.h', testdata_obj.ue4_files, {key: 'str', limit:100})
  }, config)
  bench('go keys', function() {
    fuzzysort.go('nnnne', testdata_obj.ue4_files, {keys: ['str'], limit:100})
    fuzzysort.go('e', testdata_obj.ue4_files, {keys: ['str'], limit:100})
    fuzzysort.go('mrender.h', testdata_obj.ue4_files, {keys: ['str'], limit:100})
  }, config)
  bench('go str', function() {
    fuzzysort.go('nnnne', testdata.ue4_files, {limit:100})
    fuzzysort.go('e', testdata.ue4_files, {limit:100})
    fuzzysort.go('mrender.h', testdata.ue4_files, {limit:100})
  }, config)

  bench('huge nomatch', function() {
    fuzzysort.single('xxx', 'noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster')
  }, config)
  bench('huge nomatch !bitflags', function() {
    fuzzysort.single('xxx', 'x noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster noodle monster')
  }, config)
  bench('tricky', function() {
    fuzzysort.single('prrun', 'C:/users/farzher/dropbox/someotherfolder/pocket rumble refactor/Run.bat')
  }, config)
  bench('small', function() {
    fuzzysort.single('al', 'alexstrasa')
  }, config)
  bench('somematch', function() {
    fuzzysort.single('texxx', 'template/index')
  }, config)
}


// function getms() { return isNode ? Number(process.hrtime.bigint() / 10000n) / 100 : Date.now() }
const getms = () => performance.now()

function benchCold(name, setup, code, {samplecount=25}={}) {
  const samples = new Array(samplecount)
  for(let i=0; i<samplecount; ++i) {
    const state = setup() // Deliberately outside the timed region.
    const startms = getms()
    code(state)
    samples[i] = getms() - startms
  }
  samples.sort((a,b) => a-b)
  const medianms = samples[samplecount >> 1]
  const hz = 1000 / medianms
  const speeddiff = bench_speeddiff(name, hz)
  const speeddiffstr = speeddiff==0?'': speeddiff>0
    ? `\u001b[32m+${speeddiff}%\u001b[0m`
    : `\u001b[31m${speeddiff}%\u001b[0m`
  console.log(
    `\u001b[36m${name}\u001b[0m`,
    '|', `\u001b[36m${medianms.toFixed(2)} ms\u001b[0m`,
    '|', `${Math.round(hz).toLocaleString()} ops/sec`,
    `${speeddiffstr?speeddiffstr+' ':''}|`, samplecount, 'cold samples'
  )
  return medianms
}

async function bench(name, code, {benchtime=2000}={}) {
  const async = code.constructor.name === 'AsyncFunction'
  const startms = getms()

  // quick estimate of how long a single call takes, so we know how many times to loop it
  let singledurationms
  for(let i=0;;i++) {

    for(let j=0;j<10**i;j++) async?await code():code()

    const durationms = getms()-startms
    if(durationms > 10) {
      singledurationms = durationms/(10**i)
      break
    }
  }

  const idealsamplecount = 10
  const loopcount = Math.round(benchtime/idealsamplecount/singledurationms) || 1 // don't let loopcount be 0, lol


  const loopmsarr = []
  for(;;) {
    const loopstartms = getms()
    for(let i=0; i<loopcount; i++) async?await code():code()
    loopmsarr.push(getms()-loopstartms)

    if(getms()-startms > benchtime) break // this check goes at the end instead of the beginning, to ensure we get some result
  }

  const medianloopms = getmedian(loopmsarr)
  const hz = 1000/(medianloopms/loopcount)

  // Compare the median throughput with the matching baseline below.
  const speeddiff = bench_speeddiff(name, hz)
  const speeddiffstr = speeddiff==0?'': speeddiff>0 ? cmdgreen(`+${speeddiff}%`) : cmdred(`${speeddiff}%`)

  console.log(
    cmdyellow(name),
    'x', cmdyellow(hz>1000?(+Math.round(hz)).toLocaleString() : hz.toFixed(2)), 'ops/sec',
    `${speeddiffstr?speeddiffstr+' ':''}|`, loopmsarr.length.toString(), 'runs sampled'
  )

  function cmdyellow(x) { return isNode ? `${'\u001b[33m'}${x}${'\u001b[0m'}` : x }
  function cmdred(x)    { return isNode ? `${'\u001b[31m'}${x}${'\u001b[0m'}`: x }
  function cmdgreen(x)  { return isNode ? `${'\u001b[32m'}${x}${'\u001b[0m'}`: x }
  function getmedian(a) {
    a.sort((x,y)=>x-y)
    const middle = a.length >> 1
    return a.length % 2 ? a[middle] : (a[middle-1] + a[middle]) / 2
  }
}
function bench_speeddiff(name, hz) {
  // fuzzysort 3.0
  var baseline = `
    single raw cached target x 9,548,532 ops/sec -14.67% | 19 runs sampled
    single successful non-substring x 5,511,430 ops/sec -24.13% | 14 runs sampled
    single unsuccessful bitflags x 55,094,589 ops/sec -42.36% | 17 runs sampled
    single unsuccessful scan x 16,846,446 ops/sec -18.23% | 10 runs sampled
    single character x 23,801,213 ops/sec -38.95% | 12 runs sampled
    snapshot + go ascii target x 903,604 ops/sec | 17 runs sampled
    snapshot + go unicode target x 292,019 ops/sec | 10 runs sampled
    snapshot all UE4 targets | 6.09 ms | 164 ops/sec | 25 cold samples
    first go raw UE4 targets | 4.29 ms | 233 ops/sec +0.06% | 25 cold samples
    first go prepared UE4 targets | 6.86 ms | 146 ops/sec -88.49% | 25 cold samples
    second go prepared UE4 targets | 0.10 ms | 9,671 ops/sec +460.92% | 25 cold samples
    snapshot all Steam targets | 165.11 ms | 6 ops/sec | 15 cold samples
    first "e" raw Steam targets | 186.98 ms | 5 ops/sec -2.42% | 15 cold samples
    first "e" prepared Steam targets | 179.76 ms | 6 ops/sec -91.58% | 15 cold samples
    second "e" prepared Steam targets | 8.18 ms | 122 ops/sec -22.99% | 15 cold samples
    cold first "e" ready Steam snapshot | 15.56 ms | 64 ops/sec | 7 cold samples
    cold first "el" ready Steam snapshot | 11.67 ms | 86 ops/sec | 7 cold samples
    cold first "eld" ready Steam snapshot | 17.81 ms | 56 ops/sec | 7 cold samples
    cold type "eld" raw Steam strings | 298.55 ms | 3 ops/sec | 7 cold samples
    cold type "eld" new Steam snapshot | 199.53 ms | 5 ops/sec | 7 cold samples
    cold type "eld" ready Steam snapshot | 39.13 ms | 26 ops/sec | 7 cold samples
    go prepared limit 1 x 38,333 ops/sec +1168.04% | 12 runs sampled
    go prepared limit 10 x 23,021 ops/sec +668.64% | 9 runs sampled
    go prepared limit 100 focused x 12,114 ops/sec +347.66% | 8 runs sampled
    go prepared unlimited focused x 9,165 ops/sec +285.41% | 11 runs sampled
    go prepared threshold x 17,069 ops/sec +466.14% | 9 runs sampled
    go Steam "e" limit 10 x 135.79 ops/sec -9.97% | 12 runs sampled
    go Steam "e" limit 100 x 129.83 ops/sec -12.48% | 8 runs sampled
    go Steam "e" unlimited x 9.07 ops/sec -27.42% | 2 runs sampled
    go Steam "el" unlimited x 95.76 ops/sec +87.43% | 12 runs sampled
    go raw cached limit 10 x 1,393 ops/sec -7.02% | 20 runs sampled
    go raw cold cache limit 10 x 174.41 ops/sec +9.94% | 9 runs sampled
    go key direct x 1,265 ops/sec -2.72% | 14 runs sampled
    go key dotted x 958.30 ops/sec +2.04% | 14 runs sampled
    go key array x 1,046 ops/sec +4.86% | 11 runs sampled
    go key function x 1,379 ops/sec +3.16% | 8 runs sampled
    go keys focused x 690.29 ops/sec +2.21% | 12 runs sampled
    go keys scoreFn x 684.99 ops/sec -6.38% | 11 runs sampled
    go results unread x 23,395 ops/sec +679.84% | 10 runs sampled
    go results score read x 23,121 ops/sec +680.86% | 9 runs sampled
    go results indexes read x 21,861 ops/sec +629.17% | 9 runs sampled
    spaces & keys x 2,899 ops/sec -29.17% | 11 runs sampled
    highlight x 230,885 ops/sec +8.89% | 10 runs sampled
    highlight callback x 141,817 ops/sec +14.23% | 8 runs sampled
    tricky x 5,821,413 ops/sec -16.73% | 14 runs sampled
    tricky space x 1,702,399 ops/sec -21.35% | 9 runs sampled
    tricky lot of space x 1,165,765 ops/sec -29.98% | 12 runs sampled
    go prepared spaces x 330.87 ops/sec -15.11% | 11 runs sampled
    go key spaces x 189.10 ops/sec -17.35% | 23 runs sampled
    go prepared x 829.53 ops/sec -8% | 11 runs sampled
    go prepared nolimit x 271.72 ops/sec +16.87% | 10 runs sampled
    go prepared key x 708.50 ops/sec -9.32% | 17 runs sampled
    go key x 337.63 ops/sec -5.24% | 11 runs sampled
    go keys x 227.55 ops/sec -23.67% | 10 runs sampled
    go str x 384.17 ops/sec -4.68% | 10 runs sampled
    huge nomatch x 60,116,287 ops/sec -35.21% | 16 runs sampled
    huge nomatch !bitflags x 2,977,028 ops/sec -4.44% | 11 runs sampled
    tricky x 5,806,193 ops/sec -16.95% | 12 runs sampled
    small x 19,674,642 ops/sec -20.43% | 10 runs sampled
    somematch x 25,371,312 ops/sec -25.15% | 11 runs sampled
  `
  const escapeRegex = str => str.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&')
  // Normal benchmarks store throughput after "x". Cold benchmarks store the
  // more precise latency, so derive their baseline throughput from milliseconds.
  const re = new RegExp(`^\\s*${escapeRegex(name)}(?: x ([^\\s]+)| \\| ([^\\s]+) ms \\|)`, 'm')

  const matches = baseline.match(re)
  if(!matches) return 0
  const baselinehz = matches[1]
    ? parseFloat(matches[1].replace(/[^\d\.]/g, ''))
    : 1000 / parseFloat(matches[2].replace(/[^\d\.]/g, ''))
  return Math.floor((hz/baselinehz-1)*100   *100)/100
}
