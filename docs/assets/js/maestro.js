/* AI Maestro · shared behaviour · draft 1. No libraries. */
(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* Reveal: each section rises and draws once, as it enters the view. */
  /* Every drawing with animated parts is a target, so a new drawing cannot stay blank. */
  const targets = new Set(document.querySelectorAll('.rv, .hero-art, .score-fig, .hosts-art, .trio'));
  document.querySelectorAll('.draw, .pop, .travel').forEach((el) => {
    const fig = el.closest('figure') || el.closest('svg');
    if (fig) targets.add(fig);
  });
  if ('IntersectionObserver' in window && !reduce) {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
    }, { threshold: 0.15, rootMargin: '0px 0px -6% 0px' });
    targets.forEach((t) => io.observe(t));
  } else {
    targets.forEach((t) => t.classList.add('in'));
  }

  /* Wide code and tables scroll sideways: make each one that overflows reachable by keyboard. */
  const wide = document.querySelectorAll('pre, .cmd code, .table-wrap, table');
  const reach = () => wide.forEach((el) => {
    if (el.scrollWidth > el.clientWidth + 1) el.tabIndex = 0; else el.removeAttribute('tabindex');
  });
  reach(); document.fonts?.ready.then(reach); addEventListener('load', reach);
  addEventListener('resize', () => { clearTimeout(reach._t); reach._t = setTimeout(reach, 200); });

  /* Navigation: a hairline once the page scrolls, and the phone menu. */
  const nav = document.getElementById('nav');
  if (nav) {
    const onScroll = () => nav.classList.toggle('scrolled', scrollY > 8);
    addEventListener('scroll', onScroll, { passive: true }); onScroll();
    const toggle = nav.querySelector('.nav-toggle');
    const setOpen = (open) => { nav.classList.toggle('open', open); toggle.setAttribute('aria-expanded', open); };
    toggle?.addEventListener('click', () => setOpen(!nav.classList.contains('open')));
    nav.querySelectorAll('.nav-links a').forEach((a) => a.addEventListener('click', () => setOpen(false)));
    addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !nav.classList.contains('open')) return;
      setOpen(false); toggle.focus();  /* the links are hidden now: focus goes back to the button */
    });
  }

  /* Copy: the command goes to the clipboard; the button says so for 1.6 s.
     When the clipboard is blocked, the command is selected, so the keyboard can copy it. */
  document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; b.dataset.done = ''; }
    catch {
      const code = b.closest('.cmd')?.querySelector('code');
      if (code) { const r = document.createRange(); r.selectNodeContents(code); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
      b.textContent = code ? 'Selected' : 'Select it';
    }
    clearTimeout(b._t); b._t = setTimeout(() => { b.textContent = 'Copy'; delete b.dataset.done; }, 1600);
  }));

  /* Tabs: switch the product screen with a short cross-fade. Arrow keys move between tabs. */
  const list = document.querySelector('[role="tablist"]');
  if (list) {
    const tabs = [...list.querySelectorAll('[role="tab"]')];
    const panel = document.getElementById('screen');
    const img = panel.querySelector('img'), cap = panel.querySelector('.screen-cap');
    const select = (t, focus) => {
      tabs.forEach((x) => { const on = x === t; x.setAttribute('aria-selected', on); x.tabIndex = on ? 0 : -1; });
      panel.setAttribute('aria-labelledby', t.id);
      if (focus) t.focus();
      const swap = () => { img.src = t.dataset.src; img.alt = t.dataset.cap; cap.textContent = t.dataset.cap; img.classList.remove('fading'); };
      if (reduce) return swap();
      img.classList.add('fading'); setTimeout(swap, 180);
    };
    tabs.forEach((t, i) => {
      t.addEventListener('click', () => select(t));
      t.addEventListener('keydown', (e) => {
        const k = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (k) { e.preventDefault(); select(tabs[(i + k + tabs.length) % tabs.length], true); }
        if (e.key === 'Home') { e.preventDefault(); select(tabs[0], true); }
        if (e.key === 'End') { e.preventDefault(); select(tabs[tabs.length - 1], true); }
      });
    });
    tabs.slice(1).forEach((t) => { const p = new Image(); p.loading = 'lazy'; p.src = t.dataset.src; });
  }

  /* Clips: play muted while on screen, pause when off. With reduced motion, show controls instead. */
  const vids = document.querySelectorAll('.clips video');
  if (reduce) vids.forEach((v) => { v.controls = true; });
  else if ('IntersectionObserver' in window) {
    const vo = new IntersectionObserver((entries) => {
      for (const e of entries) e.isIntersecting ? e.target.play().catch(() => {}) : e.target.pause();
    }, { threshold: 0.5 });
    vids.forEach((v) => vo.observe(v));
  }
})();

/* Copy for AI: the page's main text as Markdown, with its address, ready to paste into an assistant. */
(() => {
  const md = (el) => {
    let out = '';
    for (const n of el.children) {
      const t = n.tagName.toLowerCase(), txt = n.textContent.replace(/\s+/g, ' ').trim();
      if (n.matches('script, style, svg, nav, footer, button, .article-end, .only-phone')) continue;
      if (/^h[1-4]$/.test(t)) out += `\n${'#'.repeat(+t[1])} ${txt}\n\n`;
      else if (t === 'p') out += txt ? `${txt}\n\n` : '';
      else if (t === 'ul' || t === 'ol') out += [...n.querySelectorAll(':scope > li')].map((li, i) => `${t === 'ol' ? i + 1 + '.' : '-'} ${li.textContent.replace(/\s+/g, ' ').trim()}`).join('\n') + '\n\n';
      else if (t === 'pre') out += '```\n' + n.textContent.trim() + '\n```\n\n';
      else if (t === 'table') out += [...n.rows].map((r) => '| ' + [...r.cells].map((c) => c.textContent.replace(/\s+/g, ' ').trim()).join(' | ') + ' |').join('\n') + '\n\n';
      else if (t === 'dl') out += [...n.querySelectorAll('dt')].map((dt) => `- **${dt.textContent.trim()}**: ${dt.nextElementSibling?.textContent.replace(/\s+/g, ' ').trim() || ''}`).join('\n') + '\n\n';
      else if (n.children.length) out += md(n);
      else if (txt) out += `${txt}\n\n`;
    }
    return out;
  };
  document.querySelectorAll('[data-copy-ai]').forEach((b) => b.addEventListener('click', async () => {
    const main = document.querySelector('article') || document.querySelector('main');
    const desc = document.querySelector('meta[name="description"]')?.content || '';
    const url = document.querySelector('link[rel="canonical"]')?.href || location.href;
    const text = `# ${document.title}\n\n**URL:** ${url}\n**Description:** ${desc}\n\n---\n${md(main).replace(/\n{3,}/g, '\n\n')}---\n\n` +
      'AI Maestro is open source (MIT): https://github.com/23blocks-OS/ai-maestro · https://getaimaestro.com/\n';
    const label = b.textContent;
    try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; b.dataset.done = ''; }
    catch { b.textContent = 'Copy failed'; }
    clearTimeout(b._t); b._t = setTimeout(() => { b.textContent = label; delete b.dataset.done; }, 1600);
  }));
})();
