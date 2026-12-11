import { describe, it, expect } from 'vitest'
import { filterBySearch, likePattern } from '../mapSearch'

const maps = [
  { id: 'a', name: 'Team Plan' },
  { id: 'b', name: 'Groceries' },
  { id: 'c', name: 'Trip' },
]

describe('filterBySearch', () => {
  it('returns every map for an empty or blank query', () => {
    expect(filterBySearch(maps, '', new Map())).toEqual(maps)
    expect(filterBySearch(maps, '   ', new Map([['b', 'x']]))).toEqual(maps)
  })

  it('matches names case-insensitively', () => {
    expect(filterBySearch(maps, 'team', new Map()).map(m => m.id)).toEqual(['a'])
  })

  it('keeps maps the server found a topic in, in list order', () => {
    const hits = new Map([['c', 'Shawn'], ['a', 'shawn call']])
    expect(filterBySearch(maps, 'shawn', hits).map(m => m.id)).toEqual(['a', 'c'])
  })
})

describe('likePattern', () => {
  it('wraps the trimmed query in wildcards', () => {
    expect(likePattern(' shawn ')).toBe('%shawn%')
  })

  it('escapes LIKE wildcards and backslashes', () => {
    expect(likePattern('50%_a\\b')).toBe('%50\\%\\_a\\\\b%')
  })
})
