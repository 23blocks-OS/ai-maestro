/**
 * AI Maestro's live agent face for pages a module serves (docs/SPEC-MODULES.md, `host.ui.faceScript()`): AgentFace
 * (the agent's own portrait with a jaw warp driven by its voice, plus blink, breathing and gaze) mounted on any element.
 * The script sets window.AIMaestroFace = { mountFace }. React comes from the page (window.React, window.ReactDOM).
 */
import React from 'react'
import AgentFace from '@/components/AgentFace'
import type { FaceActivity } from '@/lib/avatar-motion'

declare const ReactDOM: { createRoot(el: Element): { render(n: unknown): void; unmount(): void } }

export function mountFace(el: HTMLElement, opts: { src: string; readLevel: () => number; activity?: () => FaceActivity; alt?: string }) {
  const root = ReactDOM.createRoot(el)
  let last = ''
  const draw = () => {
    const w = Math.max(40, Math.round(el.clientWidth))
    const h = Math.max(40, Math.round(el.clientHeight))
    const activity = opts.activity?.() ?? 'idle'
    const key = `${w}x${h}:${activity}`
    if (key === last) return
    last = key
    root.render(React.createElement(AgentFace, { src: opts.src, width: w, height: h, activity, readLevel: opts.readLevel, alt: opts.alt || 'Agent' }))
  }
  draw()
  const ro = new ResizeObserver(draw)
  ro.observe(el)
  const timer = setInterval(draw, 1000) // activity changes (speaking, muted) without a resize
  return { unmount: () => { ro.disconnect(); clearInterval(timer); root.unmount() } }
}
