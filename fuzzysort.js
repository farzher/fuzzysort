export function single(search, target) {
  if(isEmpty(search) || isEmpty(target)) return null
  let query = getQuery(search)
  if(!isPrepared(target)) target = getPrepared(target)
  if((query._bitflags & target._bitflags) !== query._bitflags) return null
  return matchTarget(new Result(target.target, null, null, projection(target)), query, target)
}

export function go(search, targets, options) {
  if(targets instanceof SnapshotTargets) return goSnapshot(search, targets, options)
  let key = options?.key
  let keys = !key && options?.keys
  let firstTarget = targets[0]
  if(!key && !keys && typeof firstTarget === 'object' && firstTarget !== null && !isPrepared(firstTarget)) {
    throw new Error('fuzzysort: key or keys is required when searching object targets')
  }
  if(isEmpty(search)) return all(targets, options)

  let query = getQuery(search)
  if(keys) return goKeys(query, targets, options)
  return goValues(query, targets, options, key)
}

export function highlight(result, open = '<b>', close = '</b>', threshold = .5) {
  let callback = typeof open === 'function' ? open : null
  let target = result.target
  if(result._bestKeyScore !== undefined && normalizeScore(result._score) < normalizeScore(result._bestKeyScore) * threshold) return callback ? [target] : target
  let indexes = result._indexes === undefined ? result.indexes : resultIndexes(result, !!callback, true)
  if(!indexes.length) return callback ? [target] : target

  let output = callback ? [] : ''
  let lastIndex = 0
  let matchI = 0

  for(let i = 0; i < indexes.length;) {
    let start = indexes[i++]
    let end = start + 1
    // Include trailing marks and skin tones, merging adjacent matches.
    while(end < target.length) {
      if(indexes[i] === end) { i++; end++; continue }
      if(target.charCodeAt(end) < 0x300) break
      let code = target.codePointAt(end)
      if(!/[\p{M}\p{Emoji_Modifier}]/u.test(String.fromCodePoint(code))) break
      end += code > 0xffff ? 2 : 1
    }
    let before = target.slice(lastIndex, start)
    let match = target.slice(start, end)
    if(callback) output.push(before, callback(match, matchI++))
    else output += before + open + match + close
    lastIndex = end
  }
  if(callback) output.push(target.slice(lastIndex))
  else output += target.slice(lastIndex)
  return output
}

export function score(result) {
  let value = result.score
  return value === undefined ? normalizeScore(result._score) : value
}

export function remap(mappings) {
  // Prepared targets, deferred snapshots and old results keep their generation.
  let next = {...rules}
  for(let char of Object.keys(mappings)) {
    if(!/^.$/su.test(char)) continue
    // The only unconditional length expansion in Unicode lowercasing.
    // Make it explicit so word starts and projected positions stay aligned.
    next[char] = mappings[char].replace(/İ/g, 'I\u0307')
  }

  // Escape custom ASCII keys (including regexp syntax) and skip all other
  // ordinary ASCII characters instead of calling the mapper on every unit.
  let ascii = ''
  for(let key of Object.keys(next)) {
    if(key.length === 1 && key.charCodeAt(0) < 128) ascii += '\\x' + key.charCodeAt(0).toString(16).padStart(2, '0')
  }
  // Keep this multi-character property unmangled: every single character
  // (including a minifier-generated name) is a possible user mapping.
  if(ascii) next.ascii = new RegExp('[^\\x00-\\x7f]|[\\\\"\\x60' + ascii + ']', 'gu')
  rules = next
  cleanup()
}

export function prepare(target) { return prepTarget(target) }

export function snapshot(targets, options) { return new SnapshotTargets(targets, options) }

export function cleanup() {
  kinds = remappings = undefined
  cachedCount = 0
  arrayCache = new WeakMap()
  targetCache.clear(); searchCache.clear()
  simpleMatch = []; strictMatch = []
  seen = []; seenAt = []
  partStarts = []; partials = []; spaceScores = []
  partIndexes = []; winnerIndexes = []; winnerScores = []; winnerKeys = []
  candidateBitOffsets = []
  seenGeneration = 0
}


function goValues(query, targets, options, key, snapshot) {
  let indexed = snapshot !== undefined
  let objects = snapshot?._objects
  let rows = snapshot?._rows
  let hits = snapshot?._hits
  let indexedLength = snapshot?._candidateLength
  let letter = isLetter(query)
  let direct = !query._hasSpace && (letter || query._lower.length > 1)
  let pair = query._parts.length === 2 && query._parts.every(isLetter)
  let threshold = denormalizeScore(options?.threshold ?? .5)
  let limit = getLimit(options)
  let scoreFn = options?.scoreFn
  let filterGaps = direct && !letter && !scoreFn && threshold > -13000
  // A gapped two-character strict match needs both word starts.
  let required = query._lower.length === 2 ? query._bitflags : query._firstFlag
  let worst = -INF
  let results = []
  let total = 0
  let getter = key && makeGetter(key)
  // A positional hit needs just an identity check, even after in-place edits.
  // Keep large string collections out of the permanent per-string Map.
  let cache = !indexed && (key || typeof targets[0] === 'string') && positionalCache(targets, 1)
  // Only copy the scratch match for the heap or a user callback.
  let scratch = new Result()

  for(let n = 0; n < (indexedLength ?? targets.length); n++) {
    let i = indexed ? rows[n] : n
    let obj = targets[i]
    let lower = indexed && snapshot._lowers[i]
    let short = indexed && lower.length < 65535
    let target = obj
    if(indexed) {
      // Packed letters and sequences need only the columns.
      target = short && direct ? null : snapshot._at(i)
    } else {
      if(getter) target = getter(target)
      if(isEmpty(target)) {
        if(cache) cache[i] = undefined
        continue
      }
      if(cache && typeof target === 'string') {
        let cached = cache[i]
        target = cached && cached.target === target ? cached : cache[i] = prepTarget(target)
      } else if(!isPrepared(target)) target = getPrepared(target)
      if((query._bitflags & target._bitflags) !== query._bitflags) continue
      lower = target._targetLower
    }
    let result
    if(letter && (!indexed || short)) {
      // A letter bit guarantees a hit, even when length rules out a top score.
      if(threshold === -INF && 1 - lower.length <= worst) result = prunedMatch
      else result = indexed
        ? matchIndexedLetter(scratch, query, snapshot, i)
        : matchRawLetter(scratch, query, target)
    } else if(filterGaps && (!indexed || short) &&
      ((indexed ? snapshot._wordFlags[i] : target._wordFlags) & required) !== required && !lower.includes(query._lower)) {
      // A non-strict gap costs at least 13 * 1000 points. Keep possible
      // prefix hits: an extension can still match under a lower threshold.
      if(indexed) hits[i >> 5] |= 1 << i
      continue
    } else if(pair && (!indexed || short)) {
      result = matchLetterPair(scratch, query, target, snapshot, i)
    } else result = matchTarget(scratch, query, target, short && snapshot, i, false, indexed && threshold === -INF ? worst : -INF)
    if(result === null) continue
    if(indexed && !letter) hits[i >> 5] |= 1 << i
    if(result === prunedMatch) {
      total++
      continue
    }
    let resultScore = result._score
    if(scoreFn) {
      result = new Result(indexed ? obj : target.target, key ? obj : objects?.[i], result, indexed ? projection(snapshot, i) : projection(target))
      resultScore = scoreFn(result)
      if(!resultScore) continue
      result._score = resultScore = denormalizeScore(resultScore)
    }
    if(resultScore < threshold) continue

    total++
    if(results.length >= limit && resultScore <= results[0]._score) continue
    if(!scoreFn) result = new Result(indexed ? obj : target.target, key ? obj : objects?.[i], result, indexed ? projection(snapshot, i) : projection(target))
    admit(results, result, limit)
    if(!scoreFn && results.length >= limit) worst = results[0]._score
  }
  return finishResults(results, total)
}

function goSnapshot(search, snapshot, options) {
  if(options?.key || options?.keys) throw new Error('fuzzysort: key/keys must be provided to snapshot(), not go()')
  snapshot._finish()

  if(isEmpty(search)) return all(snapshot._objects ?? snapshot._targets, options, snapshot)

  let query = getQuery(search)
  let backtrack = snapshot._backtrack(query, options)
  if(backtrack) return backtrack

  if(!query._bitflags) return finishResults([], 0)
  // A score callback may search the same snapshot. Share the immutable
  // columns, never the outer search's candidate list or incomplete hits.
  if(snapshot._searching) {
    snapshot = Object.create(snapshot)
    snapshot._rows = new Uint32Array(snapshot._rows.length)
    snapshot._hits = new Uint32Array(snapshot._hits.length)
    snapshot._history = []
    snapshot._lastQuery = null
  }
  snapshot._matchRows(query)
  let results
  snapshot._searching = true
  try {
    results = snapshot._mode < 2
      ? goValues(query, snapshot._targets, options, null, snapshot)
      : goKeys(query, snapshot._objects, options, snapshot)
  } finally {
    snapshot._searching = false
  }
  // A letter already has an exact hit list in the inverted index.
  if(!isLetter(query)) snapshot._lastQuery = query
  snapshot._remember(query, results, options)
  return results
}

function canMatchKey(query, flags) {
  if(!query._hasSpace) return (query._bitflags & flags) === query._bitflags
  for(let part of query._parts) if((part._bitflags & flags) === part._bitflags) return true
  return false
}

function goKeys(query, objects, options, snapshot) {
  let indexed = snapshot !== undefined
  let keys = indexed ? null : options.keys
  let getters = indexed ? null : keys.map(makeGetter)
  let keysLength = indexed ? snapshot._keysLength : keys.length
  let searchBitflags = query._bitflags
  let hasSpace = query._hasSpace
  let spaceCount = query._parts.length
  let threshold = denormalizeScore(options?.threshold ?? .5)
  let limit = getLimit(options)
  let singleChar = indexed && isLetter(query)
  let scoreFn = options?.scoreFn
  let cache = !indexed && positionalCache(objects, keysLength)
  let keyTargets = indexed ? null : []
  let scratch = Array.from({length:keysLength}, () => new Result())
  let rows = snapshot?._rows
  let rowsLength = indexed ? snapshot._candidateLength : objects.length
  let hits = snapshot?._hits
  let results = []
  let total = 0

  outer: for(let n = 0; n < rowsLength; n++) {
    let i = indexed ? rows[n] : n
    let row = i * keysLength
    if(!indexed) {
      let obj = objects[i]
      let keysBitflags = 0
      for(let k = 0; k < keysLength; k++) {
        let target = getters[k](obj)
        if(cache && typeof target === 'string' && target) {
          let cached = cache[row + k]
          target = cached && cached.target === target ? cached : cache[row + k] = getPrepared(target)
        } else {
          if(cache) cache[row + k] = undefined
          if(isEmpty(target)) target = noTarget
          else if(!isPrepared(target)) target = getPrepared(target)
        }
        keyTargets[k] = target
        keysBitflags |= target._bitflags
      }
      if((searchBitflags & keysBitflags) !== searchBitflags) continue
    }
    if(hasSpace) for(let s = 0; s < spaceCount; s++) {
      spaceScores[s] = winnerScores[s] = -INF
      winnerKeys[s] = -1
    }

    for(let k = 0; k < keysLength; k++) {
      let target = indexed ? snapshot._at(row + k) : keyTargets[k]
      // A skipped key must not contribute the previous row's score.
      scratch[k]._score = -INF
      if(target === noTarget || !canMatchKey(query, target._bitflags)) continue

      let short = indexed && target._targetLower.length < 65535
      let match = singleChar && short
        ? matchIndexedLetter(scratch[k], query, snapshot, row + k)
        : matchTarget(scratch[k], query, target, short && snapshot, row + k, hasSpace)

      if(match === null) continue
      match.target = target.target
      match._projection = projection(target)
      if(hasSpace) {
        for(let s = 0; s < spaceCount; s++) {
          let partScore = partials[s]
          spaceScores[s] = combineScore(spaceScores[s], partScore)
          if(partScore <= winnerScores[s]) continue
          winnerScores[s] = partScore
          winnerKeys[s] = k
          let source = partIndexes[s]
          let winner = winnerIndexes[s] ||= []
          copyIndexes(winner, source, source.length)
        }
      }
    }

    if(hasSpace) for(let s = 0; s < spaceCount; s++) if(winnerKeys[s] !== -1) {
      appendIndexes(scratch[winnerKeys[s]]._indexes, winnerIndexes[s])
    }

    let resultScore
    if(hasSpace) {
      resultScore = 0
      for(let s = 0; s < spaceCount; s++) {
        let partScore = spaceScores[s]
        if(partScore === -INF) continue outer
        resultScore += partScore
      }
    } else {
      resultScore = mergeScores(scratch)
      if(resultScore === -INF) continue
    }
    if(indexed) hits[i >> 5] |= 1 << i

    let result
    if(scoreFn) {
      result = captureKeysResult(scratch, objects[i], resultScore, hasSpace)
      resultScore = scoreFn(result)
      if(!resultScore) continue
      result._score = resultScore = denormalizeScore(resultScore)
    }
    if(resultScore < threshold) continue

    total++
    if(results.length >= limit && resultScore <= results[0]._score) continue
    if(!scoreFn) result = captureKeysResult(scratch, objects[i], resultScore, hasSpace)
    admit(results, result, limit)
  }
  return finishResults(results, total)
}

function copyIndexes(to, from, length, start = 0) {
  if(to.length !== length) to.length = length
  for(let i = 0; i < length; i++) to[i] = from[start + i]
}

function combineScore(best, score) {
  if(score > -1000 && best > -INF) best = Math.max(best, (best + score) / 4)
  return Math.max(best, score)
}

function appendIndexes(indexes, additions) {
  let length = indexes._len
  outer: for(let i = 0; i < additions.length; i++) {
    let index = additions[i]
    for(let j = 0; j < length; j++) if(indexes[j] === index) continue outer
    indexes[length++] = index
  }
  indexes._len = length
}

function mergeScores(results) {
  let total = -INF
  for(let i = 0; i < results.length; i++) total = combineScore(total, results[i]._score)
  return total
}

function makeGetter(key) {
  if(typeof key === 'function') return key
  let path = Array.isArray(key) ? key
    : typeof key === 'string' && key.includes('.') ? key.split('.') : null
  if(path === null) return obj => obj[key]
  return obj => {
    if(path !== key) {
      let direct = obj[key]
      if(direct !== undefined) return direct
    }
    for(let i = 0; obj && i < path.length; i++) obj = obj[path[i]]
    return obj
  }
}

function getLimit(options) {
  return (options?.limit ?? 10) || INF
}

function all(targets, options, snapshot) {
  let results = []
  results.total = targets.length
  let limit = getLimit(options)
  let key = options?.key
  let keys = key ? undefined : options?.keys
  let getters = keys && keys.map(makeGetter)
  let getter = key && makeGetter(key)
  let width = snapshot?._keysLength ?? keys?.length

  for(let i = 0; i < targets.length && results.length < limit; i++) {
    let obj = targets[i]
    if(width !== undefined) {
      let result = new KeysResult(width, obj, -INF)
      for(let k = width - 1; k >= 0; k--) {
        let value = snapshot ? snapshot._targets[i * width + k] : getters[k](obj)
        result[k] = new Result(isEmpty(value) ? '' : targetText(value))
      }
      results.push(result)
    } else if(snapshot) {
      results.push(new Result(snapshot._targets[i] ?? '', snapshot._objects?.[i]))
    } else {
      let target = getter ? getter(obj) : obj
      if(target != null) results.push(new Result(targetText(target), key ? obj : null))
    }
  }
  return results
}

// The output array is the heap. Preserve insertion and left-child tie order.
function admit(results, result, limit) {
  if(results.length < limit) siftUp(results, results.length, result)
  else replaceRoot(results, results.length, result)
}

function siftUp(items, index, item) {
  while(index > 0) {
    let parent = (index - 1) >> 1
    if(item._score >= items[parent]._score) break
    items[index] = items[parent]
    index = parent
  }
  items[index] = item
}

function replaceRoot(items, length, item) {
  let index = 0
  for(let child = 1; child < length; child = 1 + index * 2) {
    let right = child + 1
    if(right < length && items[right]._score < items[child]._score) child = right
    items[index] = items[child]
    index = child
  }
  siftUp(items, index, item)
}

function finishResults(results, total) {
  for(let i = results.length - 1; i >= 0; i--) {
    let result = results[0]
    if(i) replaceRoot(results, i, results[i])
    if(result instanceof KeysResult && !result._partWinners) markBestKeyScore(result)
    results[i] = result
  }
  results.total = total
  return results
}

// Matching
function matchIndexedLetter(result, search, snapshot, row) {
  let lower = snapshot._lowers[row]
  let start = snapshot._offsets[row], end = snapshot._offsets[row + 1]
  let matchI = snapshot._wordFlags[row] & search._bitflags
    ? firstBeginning(lower, search._code, snapshot._beginnings, start, end) : -1
  let strict = matchI >= 0
  if(!strict) matchI = lower.indexOf(search._lower)
  let count = end - start
  let score = positionScore(matchI, strict, count) - (lower.length - 1)
  return recordSingle(result, matchI, score)
}

function recordSingle(result, index, score) {
  result._score = score
  result._indexes[0] = index
  result._indexes._len = 1
  return result
}

function positionScore(index, strict, count, score = 0) {
  if(index) score -= index * index * .2
  if(!strict) score *= 1000
  else if(count > 24) score *= (count - 24) * 10
  return score
}

// Cache the last letter on raw targets. Repeated searches can skip a full
// word-start scan without storing all the starts for a one-letter query.
function matchRawLetter(result, search, target) {
  let code = search._code
  let lower = target._targetLower
  let index = target._single >> 16
  if((target._single & 65535) !== code) {
    let first = lower.indexOf(search._lower)
    if(first < 0) return null
    let i = target._starts
      ? firstBeginning(lower, code, getBeginnings(target), 0, target._beginningsLen)
      : scanBeginnings(target, code)
    // High half: signed position (complement for non-strict); low half: code.
    index = i >= 0 ? i : ~first
    if(index === (index << 16 >> 16)) target._single = index << 16 | code
  }
  let strict = index >= 0
  if(!strict) index = ~index
  let score = positionScore(index, strict, target._beginningsLen) - (lower.length - 1)
  return recordSingle(result, index, score)
}

function firstBeginning(lower, code, starts, start, end) {
  for(let i = start; i < end; i++) if(lower.charCodeAt(starts[i]) === code) return starts[i]
  return -1
}

function matchTarget(result, search, target, snapshot, row, partial = false, cutoff = -INF) {
  if(search._hasSpace) return snapshot
    ? matchParts(result, search, target, partial, snapshot._beginnings, snapshot._offsets[row], snapshot._offsets[row + 1])
    : matchParts(result, search, target, partial, null, 0, 0)
  if(search._lower.length === 1) return matchRawLetter(result, search, target)
  return matchSequence(result, search, target, null, 0, 0, cutoff, snapshot, row)
}

// Match whole code points but keep UTF-16 positions for scoring and slicing.
function matchSimple(search, lower) {
  let query = search._points
  let at = 0, n = 0
  for(let i = 0; i < query.length; i++) {
    let point = query[i]
    at = lower.indexOf(point, at)
    if(at < 0) return false
    simpleMatch[n++] = at++
    if(point.length === 2) simpleMatch[n++] = at++
  }
  return true
}

function matchSequence(result, search, target, starts, start, end, cutoff = -INF, snapshot, row) {
  let targetCodes = snapshot ? snapshot._lowers[row] : target._targetLower
  let searchLen = search._lower.length
  let targetLen = targetCodes.length
  if(!searchLen || searchLen > targetLen || !matchSimple(search, targetCodes)) return null
  if(cutoff !== -INF && scoreCeiling(searchLen, targetLen) <= cutoff) return prunedMatch

  let canStart = true
  if(snapshot) {
    starts = snapshot._beginnings
    start = snapshot._offsets[row]
    end = snapshot._offsets[row + 1]
    // A strict match must start a word.
    canStart = snapshot._wordFlags[row] & search._firstFlag
  } else if(!starts) {
    starts = getBeginnings(target)
    end = target._beginningsLen
  }
  let substringI = searchLen === 1 ? -1
    : simpleMatch[searchLen - 1] - simpleMatch[0] === searchLen - 1 ? simpleMatch[0]
    : targetCodes.indexOf(search._lower, simpleMatch[0])
  let isSubstring = substringI !== -1
  let substringStart = false
  if(canStart && isSubstring) {
    // Prefer a later substring when it starts a word.
    for(let b = start; b < end; b++) {
      let i = starts[b]
      if(i === substringI || i > substringI && targetCodes.startsWith(search._lower, i)) {
        substringI = i
        substringStart = true
        break
      }
    }
  }
  let strict = substringStart && substringI === simpleMatch[0]
    || canStart && matchStrict(search._points, targetCodes, starts, start, end,
      !substringStart && searchLen === 2 && search._points.length === 2)

  let matches = strict && !substringStart ? strictMatch : simpleMatch
  if(isSubstring && (!strict || substringStart)) {
    for(let i = 0; i < searchLen; i++) matches[i] = substringI + i
  }

  let matchEnd = matches[searchLen - 1] + 1
  let substringEnd = isSubstring && matchEnd - matches[0] === searchLen &&
    (matchEnd === targetLen || isBeginning(starts, start, end, matchEnd))
  result._score = calculateScore(matches, searchLen, targetLen, strict, end - start, isSubstring, substringStart, substringEnd)
  let indexes = result._indexes
  for(let i = 0; i < searchLen; i++) indexes[i] = matches[i]
  indexes._len = searchLen
  return result
}

// Walk packed starts in order. Only backtracking needs a binary search.
function matchStrict(points, lower, beginnings, start, end, pair) {
  let matched = 0, units = 0
  // Without a word-start substring, both letters must start words. No backtracking needed.
  if(pair) {
    for(let b = start; b < end; b++) {
      let i = beginnings[b]
      if(lower.charCodeAt(i) !== points[matched].charCodeAt(0)) continue
      strictMatch[matched++] = i
      if(matched === 2) return true
    }
    return false
  }
  let cursor = start
  let backtracks = 0
  while(cursor < end) {
    let i = beginnings[cursor++]
    if(cursor < end && lower.charCodeAt(i) !== points[matched].charCodeAt(0)) continue
    while(lower.codePointAt(i) === points[matched].codePointAt(0)) {
      strictMatch[units++] = i++
      if(points[matched++].length === 2) strictMatch[units++] = i++
      if(matched === points.length) return true
    }
    while(cursor < end && beginnings[cursor] <= i) cursor++
    while(cursor === end) {
      if(!matched || ++backtracks > 200) return false
      units -= points[--matched].length
      cursor = lowerBound(beginnings, start, end, strictMatch[units] + 1)
    }
  }
  return false
}

// Scoring
let normalizeScore = value => value === -INF ? 0 : value > 1 ? value : Math.E ** (((-value + 1) ** .04307 - 1) * -2)
let denormalizeScore = value => value === 0 ? -INF : value > 1 ? value : 1 - Math.pow(Math.log(value) / -2 + 1, 1 / .04307)
let GOOD_PART_SCORE = denormalizeScore(.5)

function calculateScore(matches, searchLen, targetLen, strict, beginningLen, substring, substringStart, substringEnd) {
  let score = 0
  let groups = 0
  for(let i = 1; i < searchLen; i++) if(matches[i] - matches[i - 1] !== 1) {
    score -= matches[i]
    groups++
  }
  let unmatchedDistance = matches[searchLen - 1] - matches[0] - (searchLen - 1)
  score -= (12 + unmatchedDistance) * groups
  score = positionScore(matches[0], strict, beginningLen, score)

  let lengthPenalty = (targetLen - searchLen) / 2
  score -= lengthPenalty
  let substringBonus = 1 + searchLen * searchLen
  if(substring) score /= substringBonus
  if(substringStart) score /= substringBonus
  score -= lengthPenalty
  return substringEnd ? rewardBoundary(score) : score
}

// Keep the maximum possible bonus in scoreCeiling in sync with scoring.
function rewardBoundary(score) {
  return score + Math.min(4, -score * .8)
}

function scoreCeiling(searchLen, targetLen) {
  let lengthPenalty = (targetLen - searchLen) / 2
  let bonus = 1 + searchLen * searchLen
  let score = -lengthPenalty - lengthPenalty / (bonus * bonus)
  return rewardBoundary(score)
}


// Multi-word matching
const REVERSE_PENALTY = 3

function isLetter(part) {
  let code = part._code
  return part._lower.length === 1 && code >= 97 && code <= 122
}

// For two initials only the boundary following the first hit can change.
function matchLetterPair(result, search, target, snapshot, row) {
  let lower = target._targetLower
  let a = search._parts[0], b = search._parts[1]
  let starts = snapshot ? snapshot._beginnings : getBeginnings(target)
  let start = snapshot ? snapshot._offsets[row] : 0
  let end = snapshot ? snapshot._offsets[row + 1] : target._beginningsLen
  let mask = snapshot ? snapshot._wordFlags[row] : -1
  let x = mask & a._bitflags ? firstBeginning(lower, a._code, starts, start, end) + 1 : 0
  let y = mask & b._bitflags ? firstBeginning(lower, b._code, starts, start, end) + 1 : 0
  let first = x ? x - 1 : lower.indexOf(a._lower)
  let split = first + 1
  if((!y || split < y - 1) && lower.charCodeAt(split) === b._code) y = split + 1
  let second = y ? y - 1 : lower.indexOf(b._lower)
  let count = end - start
  let extra = count >= 24 && split < lower.length && !isBeginning(starts, start, end, split) ? 1 : 0
  let score = letterPartScore(first, x, lower.length, count) / 2
  score += letterPartScore(second, y, lower.length, count + extra) / 2
  if(second < first) score -= (first - second) * REVERSE_PENALTY

  if(target._bitflags & SPACE_BIT) {
    let spaced = matchSequence(result, search, target, starts, start, end, -INF, snapshot, row)
    if(spaced && spaced._score > score) return spaced
  }
  let indexes = result._indexes
  indexes[0] = first
  indexes[1] = second
  indexes._len = 2
  result._score = score
  return result
}

function letterPartScore(i, strict, length, count) {
  let score = positionScore(i, strict, count)
  let penalty = (length - 1) / 2
  return score - penalty - penalty
}

function matchParts(result, search, target, partial, starts, start, end) {
  // Packed rows can check the first term as they score it. Keep the
  // full precheck before materializing word starts on raw targets.
  if(!partial) for(let i = starts ? 1 : 0; i < search._parts.length; i++) {
    let part = search._parts[i]
    if(part._lower.length > 1 && !matchSimple(part, target._targetLower)) return null
  }
  if(!starts) {
    starts = getBeginnings(target)
    end = target._beginningsLen
  }
  let words = starts, base = start
  let count = end - start
  let seenLen = 0
  let generation = ++seenGeneration
  let score = 0
  let previousFirst = 0
  let searches = search._parts
  let matched = false
  for(let i = 0; i < searches.length; i++) {
    partials[i] = -INF
    if(partial) partIndexes[i] ||= []
    let part = searches[i]
    if((part._bitflags & target._bitflags) !== part._bitflags || !matchSequence(result, part, target, words, base, base + count)) {
      if(partial) {
        partIndexes[i].length = 0
        continue
      }
      return null
    }
    matched = true

    // A contiguous match opens a new word for subsequent parts.
    let hits = result._indexes
    let split = hits[hits._len - 1] + 1
    if(i + 1 < searches.length && split - hits[0] === hits._len && split < target._targetLower.length) {
      let at = lowerBound(words, base, base + count, split) - base
      if(at === count || words[base + at] !== split) {
        // Copy only on the first split; the full phrase needs the originals.
        if(words !== partStarts) {
          for(let j = 0; j < count; j++) partStarts[j] = words[base + j]
          words = partStarts
          base = 0
        }
        for(let j = count; j > at; j--) partStarts[j] = partStarts[j - 1]
        partStarts[at] = split
        count++
      }
    }

    if(partial) copyIndexes(partIndexes[i], hits, hits._len)
    let partScore = result._score / searches.length
    score += partScore
    partials[i] = partScore
    if(result._indexes[0] < previousFirst) score -= (previousFirst - result._indexes[0]) * REVERSE_PENALTY
    previousFirst = result._indexes[0]

    if(!partial) for(let j = 0; j < result._indexes._len; j++) {
      let index = result._indexes[j]
      if(seenAt[index] === generation) continue
      seenAt[index] = generation
      seen[seenLen++] = index
    }
  }

  if(partial && !matched) return null

  if(target._bitflags & SPACE_BIT) {
    let spacedResult = matchSequence(result, search, target, starts, start, end)
    if(spacedResult !== null && spacedResult._score > score) {
      if(partial) {
        let searchFrom = 0
        for(let i = 0; i < searches.length; i++) {
          partials[i] = spacedResult._score / searches.length
          let part = searches[i]._lower
          let searchI = search._lower.indexOf(part, searchFrom)
          copyIndexes(partIndexes[i], spacedResult._indexes, part.length, searchI)
          searchFrom = searchI + part.length
        }
        if(spacedResult._score < GOOD_PART_SCORE) spacedResult._indexes._len = 0
      }
      return spacedResult
    }
  }

  if(partial) {
    let targetLower = target._targetLower
    for(let i = 1; i < searches.length; i++) {
      let previous = partIndexes[i - 1]
      if(!previous.length || !partIndexes[i].length) continue
      let previousEnd = previous[previous.length - 1] + 1
      let at = previousEnd
      let code
      while((code = targetLower.charCodeAt(at)) === 32 || code >= 9 && code <= 13) at++
      let part = searches[i]._lower
      if(!targetLower.startsWith(part, at)) continue
      for(let j = previousEnd; j < at; j++) previous.push(j)
      let indexes = partIndexes[i]
      indexes.length = part.length
      for(let j = 0; j < part.length; j++) indexes[j] = at + j
    }
    result._indexes._len = 0
    for(let i = 0; i < searches.length; i++) if(partials[i] * searches.length >= GOOD_PART_SCORE) {
      appendIndexes(result._indexes, partIndexes[i])
    }
  } else {
    for(let i = 0; i < seenLen; i++) result._indexes[i] = seen[i]
    result._indexes._len = seenLen
  }
  result._score = score
  return result
}

// Snapshots
class SnapshotTargets {
  constructor(targets, options) {
    this._mode = options?.keys ? 2 : options?.key ? 1 : 0
    if(this._mode) this._getters = (this._mode === 2 ? options.keys : [options.key]).map(makeGetter)
    this._input = targets.slice()
    this._index = 0
    this._rules = rules
    this._done = false
    this._error = null
    this._scheduled = null

    if(targets.length === 0) this._finish()
    else this._schedule()
  }

  _schedule() {
    if(this._scheduled !== null) return
    this._scheduled = scheduleTask(() => {
      this._scheduled = null
      this._run(false)
    })
  }

  _initialize() {
    if(this._targets) return
    let keysLength = this._getters?.length ?? 1
    let valueCount = this._input.length * keysLength
    let rowCount = this._input.length
    this._targets = new Array(valueCount)
    this._lowers = new Array(valueCount)
    this._flags = new Int32Array(valueCount)
    this._value = new Prepared('', this._rules)
    this._wordFlags = new Uint32Array(valueCount)
    this._offsets = new Uint32Array(valueCount + 1)
    // Steam titles average just over eight starts, UE4 paths about five.
    // Grow for denser data and trim excess capacity on completion.
    this._beginnings = new Uint8Array(Math.max(64, valueCount * 9))
    this._used = 0
    this._hits = new Uint32Array(rowCount + 31 >> 5)
    this._rowBits = new Uint32Array(this._hits.length * 32)
    this._rows = new Uint32Array(rowCount)
    this._lastQuery = null
    this._history = []
    if(this._mode) this._objects = this._input
    if(this._mode === 2) this._keysLength = keysLength
  }

  // One transient view over the columns. Only strings escape into results.
  _at(i) {
    let text = this._targets[i]
    if(text === undefined) return noTarget
    let t = this._value
    t.target = text
    t._targetLower = this._lowers[i]
    t._bitflags = this._flags[i]
    t._starts = t._beginningsLen = 0
    t._single = 0xd800
    return t
  }

  _run(sync) {
    if(this._done) return
    let end = Date.now() + 4
    try {
      this._initialize()
      if(sync) {
        while(this._index < this._input.length) this._prepareOne()
      } else {
        while(this._index < this._input.length) {
          this._prepareOne()
          // Amortize clock reads for plain strings. Custom getters can be
          // expensive, so check after every object.
          if(this._index < this._input.length &&
            (this._mode || !(this._index & 15) || this._targets[this._index - 1]?.length > 1024) &&
            Date.now() >= end) return this._schedule()
        }
      }
      this._complete()
    } catch(error) {
      this._error = error
      this._done = true
      if(sync) throw error
    }
  }

  _indexRow(row, flags) {
    let word = row >> 5
    let mask = 1 << (row & 31)
    let words = this._hits.length
    let bits = this._rowBits
    while(flags) {
      let lowest = flags & -flags
      let bit = 31 - Math.clz32(lowest)
      bits[bit * words + word] |= mask
      flags &= flags - 1
    }
  }

  _prepareOne() {
    let i = this._index++
    let mode = this._mode
    let obj = this._input[i]
    let keysLength = mode === 2 ? this._keysLength : 1
    let bitflags = 0

    for(let k = 0; k < keysLength; k++) {
      let value = mode === 0 ? obj : this._getters[k](obj)
      let row = mode === 2 ? i * keysLength + k : i
      if(!isEmpty(value)) {
        let text = this._targets[row] = targetText(value)
        this._value._bitflags = 0
        let mapped = remapChars(text, this._rules, this._value)
        let lower = this._lowers[row] = fold(mapped)
        let flags = lower.length >= 65535 ? getBitflags(lower) : indexBeginnings(mapped, lower, this, row)
        this._flags[row] = flags | this._value._bitflags
        bitflags |= flags
      }
      this._offsets[row + 1] = this._used
    }

    this._indexRow(i, bitflags)
  }

  _complete() {
    if(this._beginnings.length > 4096 && this._used < this._beginnings.length * .75) this._beginnings = this._beginnings.slice(0, this._used)
    this._input = this._getters = null
    this._done = true
  }

  _matchRows(query) {
    // Hits precede callbacks, limits and thresholds. Extending a term or
    // adding one requires all prior terms, even across different keys.
    // Splitting on whitespace can reinterpret tabs.
    let previous = this._lastQuery
    this._lastQuery = null // A throwing callback must not publish partial hits.
    let reuse = previous && query._lower.startsWith(previous._lower)
      && (!query._hasSpace || previous._hasSpace || !/\s/.test(previous._lower))
    let bits = this._rowBits
    let words = this._hits.length
    let flags = reuse ? query._bitflags & ~previous._bitflags : query._bitflags
    let offsetsLen = 0
    while(flags) {
      candidateBitOffsets[offsetsLen++] = (31 - Math.clz32(flags & -flags)) * words
      flags &= flags - 1
    }

    let rowsLen = 0
    for(let word = 0; word < words; word++) {
      let matches = reuse ? this._hits[word] : bits[candidateBitOffsets[0] + word]
      for(let i = reuse ? 0 : 1; i < offsetsLen && matches; i++) matches &= bits[candidateBitOffsets[i] + word]
      while(matches) {
        let lowest = matches & -matches
        this._rows[rowsLen++] = (word << 5) + 31 - Math.clz32(lowest)
        matches &= matches - 1
      }
    }
    this._hits.fill(0)
    this._candidateLength = rowsLen
  }

  _backtrack(query, options) {
    let history = this._history
    if(!history.length || options?.scoreFn) return null
    let threshold = options?.threshold ?? .5
    let limit = getLimit(options)

    let value = query._lower
    let i = history.length - 1
    while(i >= 0 && history[i]._lower.length > value.length) i--
    let entry = history[i]
    if(!entry || entry._lower !== value || entry._limit !== limit || entry._threshold !== threshold) return null

    history.length = i + 1
    return copyResults(entry._results)
  }

  _remember(query, results, options) {
    let history = this._history
    let limit = getLimit(options)
    if(options?.scoreFn || limit === INF || results.length > 256) {
      history.length = 0
      return
    }

    let value = query._lower
    let last = history[history.length - 1]
    if(last && !value.startsWith(last._lower)) history.length = 0
    else if(last?._lower === value) history.pop()
    if(value.length <= 32) history.push({_lower:value, _limit:limit, _threshold:options?.threshold ?? .5, _results:copyResults(results)})
  }

  _finish() {
    if(this._error) throw this._error
    if(this._done) return
    this._scheduled?.()
    this._scheduled = null
    this._run(true)
  }
}

function scheduleTask(run) {
  let id
  if(typeof setImmediate === 'function') {
    id = setImmediate(run)
    return () => typeof clearImmediate === 'function' && clearImmediate(id)
  }
  // Yield to input and rendering without waiting for another idle period
  // (often 50 ms) or incurring the nested timer clamp.
  if(typeof MessageChannel === 'function') {
    let {port1, port2} = new MessageChannel()
    let close = () => { port1.close(); port2.close() }
    port1.onmessage = () => { close(); run() }
    port2.postMessage(null)
    return close
  }
  id = setTimeout(run)
  return () => clearTimeout(id)
}

function copyResult(result) {
  if(result instanceof KeysResult) {
    let copy = result.map(copyResult)
    copy.obj = result.obj
    copy._score = result._score
    if(result._partWinners) copy._partWinners = true
    return copy
  }
  let copy = new Result(result.target, result.obj, result)
  if(result._bestKeyScore !== undefined) copy._bestKeyScore = result._bestKeyScore
  return copy
}

function copyResults(results) {
  let copies = results.map(copyResult)
  copies.total = results.total
  return copies
}

// Preparation and caching
class Prepared {
  constructor(target, policy) {
    this.target = target
    if(policy) this._rules = policy
    this._bitflags = 0
    let lower = this._targetLower = fold(remapChars(target, policy, this))
    this._bitflags |= getBitflags(lower)
    this._wordFlags = -1 // Allow every letter until we scan word starts.
    this._starts = 0
    this._beginningsLen = 0
    // An unpaired surrogate cannot be a single-character query.
    this._single = 0xd800
  }
}

let isPrepared = value => typeof value === 'object' && typeof value?._bitflags === 'number'

function isEmpty(value) { return !value && value !== 0 }

function targetText(target) {
  if(typeof target === 'string') return target
  if(typeof target === 'number') return '' + target
  return isPrepared(target) ? target.target : ''
}

function prepTarget(target) {
  return new Prepared(targetText(target), rules)
}

function prepQuery(search) {
  if(typeof search === 'number') search = '' + search
  else if(typeof search !== 'string') search = ''
  let info = queryInfo(fold(remapChars(search, rules).trim()))
  // Parts are already normalized. Reapplying custom mappings can change
  // their meaning or even recursively introduce more spaces.
  info._parts = []
  if(info._hasSpace) {
    info._parts = [...new Set(info._lower.split(/\s+/))].map(queryInfo)
    info._bitflags = 0
    for(let part of info._parts) info._bitflags |= part._bitflags
  }
  return info
}

function queryInfo(lower) {
  // In Unicode mode the range matches only unpaired surrogates.
  if(/[\ud800-\udfff]/u.test(lower)) lower = ''
  let code = lower.charCodeAt(0)
  let bitflags = getBitflags(lower)
  return {_points:[...lower], _code:code, _firstFlag:charFlag(code), _bitflags:bitflags, _hasSpace: !!(bitflags & SPACE_BIT), _lower: lower}
}


function positionalCache(targets, width) {
  if(targets.length < 512 || !Array.isArray(targets)) return
  let cache = arrayCache.get(targets)
  let length = targets.length * width
  if(!cache) arrayCache.set(targets, cache = new Array(length))
  else cache.length = length
  return cache
}

// Share repeating fields and queries without pinning old collections.
function cached(value, cache, prepare, limit) {
  if(value.length > 999) return prepare(value)
  let prepared = cache.get(value)
  if(!prepared) {
    if(cache.size >= limit) cache.clear()
    cache.set(value, prepared = prepare(value))
  }
  return prepared
}

function getPrepared(target) { return cached(target, targetCache, prepTarget, 8192) }
function getQuery(search) { return cached(search, searchCache, prepQuery, 512) }

// Word boundaries

// Separator 0, lowercase 1, uppercase 2, number or uncased letter 3,
// continuation 4, ideograph 5. Only non-ASCII scalars need Unicode tests.
const classes = new Uint8Array(128)
classes.fill(3, 48, 58)
classes.fill(2, 65, 91)
classes.fill(1, 97, 123)

let kinds
function unicodeKind(target, i) {
  let code = target.codePointAt(i)
  if(code === undefined) return 0
  if(code >= 0xdc00 && code <= 0xdfff) return 4
  if(!kinds) kinds = new Uint8Array(65536)
  if(kinds[code]) return kinds[code] - 1
  let char = String.fromCodePoint(code)
  let kind = /\p{Ideographic}/u.test(char) ? 5
    : /[\p{Lu}\p{Lt}]/u.test(char) ? 2
    : /\p{Ll}/u.test(char) ? 1
    : /[\p{L}\p{N}]/u.test(char) ? 3
    : /\p{M}/u.test(char) ? 4 : 0
  if(code < 65536) kinds[code] = kind + 1
  return kind
}

function startsWord(target, i, kind, previous, before) {
  // Ideographs can start a match without separating the following letter.
  if(!previous || !kind || kind === 5) return true
  if(kind !== 2) return false
  if(previous !== 2) return true
  // A capital after at least two capitals can start a word: HTTP|Server.
  if(before !== 2) return false
  let next = i + (target.codePointAt(i) > 0xffff ? 2 : 1)
  return (classes[target.charCodeAt(next)] ?? unicodeKind(target, next)) === 1
}

// Expand short masks into shared scratch; only the first _beginningsLen
// entries are live. Longer titles keep their own list after the first walk.
let expanded = new Array(31)
function getBeginnings(target) {
  let starts = target._starts
  if(!starts) {
    scanBeginnings(target)
    starts = target._starts
  }
  if(typeof starts !== 'number') return starts
  let count = 0
  while(starts) {
    expanded[count++] = 31 - Math.clz32(starts & -starts)
    starts &= starts - 1
  }
  return expanded
}

function scanBeginnings(prepared, searchCode) {
  let target = remapChars(prepared.target, prepared._rules)
  let first = -1
  let flags = 0
  let mask = 0
  let starts
  let compact = target.length <= 31
  if(searchCode === undefined && !compact) starts = prepared._starts = new Array(prepared._beginningsLen || 0)
  let previous = 0, before = 0
  let count = 0
  for(let i = 0; i < target.length; i++) {
    let kind = classes[target.charCodeAt(i)] ?? unicodeKind(target, i)
    let beginning = kind !== 4 && startsWord(target, i, kind, previous, before)
    if(kind !== 4) { before = previous; previous = kind }
    if(beginning) {
      count++
      let code = prepared._targetLower.charCodeAt(i)
      flags |= charFlag(code)
      mask |= 1 << i
      if(starts) starts[count - 1] = i
      else if(first === -1 && code === searchCode) first = i
    }
  }
  prepared._wordFlags = flags
  if(compact) prepared._starts = mask
  prepared._beginningsLen = count
  return first
}

function indexBeginnings(target, lower, snapshot, row) {
  let wordFlags = 0
  let packed = snapshot._beginnings
  let used = snapshot._used
  // Most titles fit in byte offsets. Widen once for longer fields.
  let needed = used + target.length
  let widen = target.length > 256 && packed instanceof Uint8Array
  if(widen || needed > packed.length) {
    let Type = widen ? Uint16Array : packed.constructor
    packed = new Type(Math.max(needed, packed.length * (widen ? 1 : 2)))
    packed.set(snapshot._beginnings)
    snapshot._beginnings = packed
  }
  let flags = 0
  let previous = 0, before = 0
  for(let i = 0; i < target.length; i++) {
    let code = target.charCodeAt(i)
    let kind = classes[code] ?? unicodeKind(target, i)
    let flag = code < 128 ? asciiFlags[code] : charFlag(lower.charCodeAt(i))
    flags |= flag
    if(kind === 4) continue
    if(startsWord(target, i, kind, previous, before)) {
      packed[used++] = i
      wordFlags |= flag
    }
    before = previous
    previous = kind
  }
  snapshot._wordFlags[row] = wordFlags
  snapshot._used = used
  return flags
}

function lowerBound(values, start, end, value) {
  while(start < end) {
    let middle = start + end >> 1
    if(values[middle] < value) start = middle + 1
    else end = middle
  }
  return start
}

function isBeginning(indexes, start, end, index) {
  let found = lowerBound(indexes, start, end, index)
  return found < end && indexes[found] === index
}

// Character normalization
const ignored = /[\u0300-\u036f\ufe0e\ufe0f]/
const special = /[^\x00-\x7f]|[\\"\x60]/
let cachedCount = 0

function builtin(char) {
  if(!remappings) {
    remappings = {}
    for(let char of '"`‘’‚‛“”„‟«»‹›') remappings[char] = "'"
    for(let char of '\\⁄∕') remappings[char] = '/'
    for(let char of '‐–—−') remappings[char] = '-'
    remappings['…'] = '.'
    remappings['ı'] = 'i'
    const letters = {ø:'o', ł:'l', đ:'d', ð:'d', ħ:'h', ŧ:'t', ß:'ss', æ:'ae', œ:'oe', ĳ:'ij'}
    for(let [char, value] of Object.entries(letters)) {
      remappings[char] = value
      remappings[char === 'ß' ? 'ẞ' : char.toUpperCase()] = value.toUpperCase()
    }
  }
  let mapped = remappings[char]
  if(mapped !== undefined) return mapped
  if(char.charCodeAt(0) < 128 || char.length === 2) return char
  // Historical Cyrillic lowercase variants share a capital with modern letters.
  if(/[\u1c80-\u1c88]/.test(char)) return char.toUpperCase().toLowerCase()

  // Preserve Greek iota subscripts before removing accents. Allow letter
  // expansions with a multi-letter case mapping (e.g. ﬁ), not arbitrary
  // compatibility expansions like ™, fractions, or decomposed Hangul.
  mapped = char.normalize('NFKD').replace(/\u0345/g, 'ι').replace(/[\u0300-\u036f]/g, '')
  if(mapped.length !== 1 && !(char.toUpperCase().length > 1 && /^\p{L}+$/u.test(mapped))) mapped = char
  // Bound the cache even when indexing a large variety of scripts.
  if(char.charCodeAt(0) < 4096 || cachedCount < 512) {
    cachedCount++
    remappings[char] = mapped
  }
  return mapped
}

function remapCharacter(char, policy) {
  if(ignored.test(char)) return ''
  return policy?.[char] ?? builtin(char)
}

function remapChars(value, policy, prepared) {
  if(!policy?.ascii && !special.test(value)) return value
  let nfc = value.normalize()
  // Ordinary ASCII plus ignored accents/selectors still admits the cheap
  // deletion-only offset walk, even when NFC composed an accented letter.
  if(prepared && nfc !== value && (policy || /[^\x00-\x7f\u0300-\u036f\ufe0e\ufe0f]/.test(value))) {
    prepared._bitflags = PROJECT
  }
  return nfc.replace(policy?.ascii || /[^\x00-\x7f]|[\\"\x60]/gu, char => {
    let mapped = remapCharacter(char, policy)
    // Equal total lengths can hide cancelling edits. A surrogate pair
    // mapped to two BMP letters also needs atomic source recovery.
    if(prepared && mapped !== char && (mapped.length !== char.length || char.length === 2) && !ignored.test(char)) {
      prepared._bitflags = PROJECT
    }
    return mapped
  })
}

function fold(value) {
  let lower = value.toLowerCase()
  return lower.includes('ς') ? lower.replace(/ς/g, 'σ') : lower
}

// Keep just the lower-case string per target. Only queries store a code point array.
function charFlag(code) {
  return code < 128 ? asciiFlags[code] : 1 << 31
}

function getBitflags(lower) {
  let flags = 0
  for(let i = 0; i < lower.length; i++) flags |= charFlag(lower.charCodeAt(i))
  return flags
}

// Results and index projection

// Only scratch arrays have a live prefix (._len). History can share a
// published payload: public reads copy it and the setter replaces it.
function captureIndexes(indexes) {
  if(indexes._len === undefined) return indexes
  if(indexes._len === 1) return indexes[0]
  // Reserve negative integers for two 15-bit positions (including reversed hits).
  if(indexes._len === 2 && (indexes[0] | indexes[1]) < 32768) return ~(indexes[0] << 15 | indexes[1])
  return indexes.slice(0, indexes._len)
}

function sortedIndexes(indexes, copy = true) {
  if(typeof indexes === 'number') {
    if(indexes >= 0) return [indexes]
    let a = ~indexes >>> 15, b = ~indexes & 32767
    return a < b ? [a, b] : [b, a]
  }
  let length = indexes._len ?? indexes.length
  for(let i = 1; i < length; i++) {
    if(indexes[i] < indexes[i - 1]) return indexes.slice(0, length).sort((a, b) => a - b)
  }
  return copy || length !== indexes.length ? indexes.slice(0, length) : indexes
}

// Matching and ranking use normalized positions. Translate only on public
// access, without storing an offset table per prepared target or snapshot row.
function resultIndexes(result, copy, display) {
  let indexes = sortedIndexes(result._indexes, copy)
  if(result._original || !indexes.length) return indexes
  let target = result.target
  if(result._projection) return projectIndexes(target, indexes, result._projection, display)
  if(!ignored.test(target)) return indexes
  let skip = new RegExp(ignored, 'g')
  let next = skip.exec(target)
  let original = [], offset = 0
  for(let index of indexes) {
    while(next && next.index <= index + offset) {
      offset++
      next = skip.exec(target)
    }
    original.push(index + offset)
  }
  return original
}

// Spare target-only bit: never included in query flags or the snapshot row
// filter. Retain just the mapping generation, and only on affected results.
const PROJECT = 1 << 28
const defaultRules = {}
function projection(target, row) {
  let flags = row === undefined ? target._bitflags : target._flags[row]
  return flags & PROJECT ? target._rules || defaultRules : null
}

// Reordered marks, composition exclusions and partially composed syllables
// may not align one-to-one with NFC. Canonical decomposition preserves the
// order of identical components, so consume their source positions FIFO.
function componentSources(target, start) {
  let sources = new Map()
  for(let char of target.slice(start)) {
    for(let part of char.normalize('NFD')) {
      if(!sources.has(part)) sources.set(part, [])
      sources.get(part).push(start)
    }
    start += char.length
  }
  for(let queue of sources.values()) queue.reverse()
  return sources
}

function projectIndexes(target, indexes, policy, display) {
  let nfc = target.normalize()
  let original = [], sources
  let offset = 0, at = 0, match = 0
  for(let char of nfc) {
    let start = offset, end = start + char.length
    if(!sources && nfc !== target && !target.startsWith(char, start)) {
      let parts = char.normalize('NFD')
      if(target.startsWith(parts, start)) end = start + parts.length
      else sources = componentSources(target, start)
    }
    if(sources) {
      start = Infinity
      end = 0
      for(let part of char.normalize('NFD')) {
        let pos = sources.get(part).pop()
        start = Math.min(start, pos)
        end = Math.max(end, pos + (target.codePointAt(pos) > 0xffff ? 2 : 1))
      }
    }

    // Consume every hit in an expansion together. Public indexes identify
    // the source scalar; highlighting includes its entire composed span.
    at += char.charCodeAt(0) < 128 && !policy.ascii ? 1 : remapCharacter(char, policy).length
    if(indexes[match] < at) {
      original.push(start)
      if(display) {
        for(let i = start + 1; i < end; i++) original.push(i)
      } else if(target.codePointAt(start) > 0xffff) original.push(start + 1)
      while(indexes[match] < at) match++
      if(match === indexes.length) break
    }
    offset = end
  }
  return sources ? [...new Set(original)].sort((a, b) => a - b) : original
}

class Result {
  constructor(target, obj = null, match, mapping = match?._projection) {
    if(mapping) this._projection = mapping
    this.target = target
    this.obj = obj
    this._score = match ? match._score : -INF
    this._indexes = match ? captureIndexes(match._indexes) : []
  }

  get ['indexes']() { return resultIndexes(this, true) }
  set ['indexes'](value) { this._original = true; this._indexes = value }
  ['highlight'](open, close, threshold) { return highlight(this, open, close, threshold) }
  get ['score']() { return normalizeScore(this._score) }
}

class KeysResult extends Array {
  constructor(length, obj, score) {
    super(length)
    this.obj = obj
    this._score = score
  }

  get ['score']() { return normalizeScore(this._score) }
}

function markBestKeyScore(result) {
  let best = -INF
  for(let i = 0; i < result.length; i++) if(result[i]._score > best) best = result[i]._score
  for(let i = 0; i < result.length; i++) result[i]._bestKeyScore = best
  return result
}

function captureKeysResult(matches, obj, score, partWinners) {
  let result = new KeysResult(matches.length, obj, score)
  for(let k = 0; k < matches.length; k++) {
    let match = matches[k]
    result[k] = match._score === -INF ? new Result('') : new Result(match.target, null, match)
  }
  if(partWinners) result._partWinners = true
  return result
}

// Shared state and scratch buffers
let INF = Infinity
let SPACE_BIT = 1 << 27
let asciiFlags = new Int32Array(128).fill(1 << 30)
asciiFlags.fill(1 << 26, 48, 58)
asciiFlags[32] = SPACE_BIT
// Snapshot indexing reads the original case for word boundaries.
for(let i = 0; i < 26; i++) asciiFlags[65 + i] = asciiFlags[97 + i] = 1 << i

let targetCache = new Map(), searchCache = new Map()
let arrayCache, simpleMatch, strictMatch, seen, seenAt, seenGeneration
let partStarts, partials, spaceScores, partIndexes
let winnerIndexes, winnerScores, winnerKeys, candidateBitOffsets
let rules, remappings
cleanup()

let noTarget = new Result('')
noTarget._bitflags = 0
let prunedMatch = {}

export default {single, go, highlight, score, remap, prepare, snapshot, cleanup}
