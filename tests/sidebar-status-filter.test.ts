import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import PresenceLegend from '@/components/PresenceLegend'

describe('the sidebar status filter (the legend under the search)', () => {
  it('without onSelect it stays a plain legend', () => {
    const html = renderToStaticMarkup(createElement(PresenceLegend))
    expect(html).not.toContain('<button')
    expect(html).toContain('Needs you')
  })

  it('with onSelect each status is a button with its count, the chosen one pressed', () => {
    const html = renderToStaticMarkup(createElement(PresenceLegend, { counts: { working: 3, offline: 5 }, selected: 'working', onSelect: () => {} }))
    expect(html.match(/<button/g)).toHaveLength(4)
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1)
    expect(html).toMatch(/Working<span[^>]*>3</)
    expect(html).toMatch(/Ready<span[^>]*>0</)
  })

  it('the list filters by the one status store, after host and search', () => {
    const list = fs.readFileSync(path.resolve(__dirname, '..', 'components/AgentList.tsx'), 'utf8')
    expect(list).toContain('searchedAgents.filter((a) => presenceOf(a) === statusFilter)')
    expect(list).toContain("localStorage.setItem('agent-sidebar-status-filter'")
  })
})
