'use client'

/**
 * The agent signals board, small, at the top of the sidebar: one line per agent that is working or needs you, and
 * the count under it. The board is its own page (public/signals/, data from GET /api/agents/signals); a click opens
 * it full screen.
 */
export default function SignalsPanel() {
  return (
    <div className="relative h-24 flex-shrink-0 border-b border-sidebar-border bg-[#05070b]">
      <iframe src="/signals?embed=1&count=1" title="Agent signals" className="w-full h-full border-0 pointer-events-none" tabIndex={-1} />
      <a href="/signals" target="_blank" rel="noopener" className="absolute inset-0" title="Agent signals: open full screen" aria-label="Agent signals: open full screen" />
    </div>
  )
}
