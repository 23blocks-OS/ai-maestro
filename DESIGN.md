---
name: AI Maestro Docs
description: The public docs site at aimaestro.sh, in the look it shares with getaimaestro.com.
colors:
  paper: "#FAFAF8"
  sheet: "#FFFFFF"
  vellum: "#F2F1ED"
  hairline: "#E7E6E1"
  ink: "#16140F"
  graphite: "#45413A"
  stone: "#6E695F"
  mist: "#A3A19A"
  brass: "#A07A3F"
  brass-deep: "#7A5A26"
typography:
  title:
    fontFamily: "Newsreader, \"Iowan Old Style\", Georgia, serif"
    fontSize: "clamp(36px, 4.2vw, 56px)"
    fontWeight: 380
    lineHeight: 1.08
  section:
    fontFamily: "Newsreader, \"Iowan Old Style\", Georgia, serif"
    fontSize: "clamp(26px, 2.4vw, 34px)"
    fontWeight: 400
    lineHeight: 1.18
  lede:
    fontFamily: "Newsreader, \"Iowan Old Style\", Georgia, serif"
    fontSize: "clamp(20px, 1.7vw, 24px)"
    fontWeight: 380
    lineHeight: 1.5
  body:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(17px, 1.25vw, 18px)"
    fontWeight: 400
  label:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 520
    letterSpacing: "0.08em"
    textTransform: "uppercase"
  code:
    fontFamily: "\"Geist Mono\", ui-monospace, Menlo, monospace"
    fontSize: "15px"
rounded:
  control: "4px"
  command: "6px"
spacing:
  gutter: "clamp(24px, 4.5vw, 64px)"
  column: "960px"
  measure: "44em"
---
# Design System: AI Maestro Docs

## Overview

aimaestro.sh is where people install AI Maestro, run it and extend it. getaimaestro.com says what it is and why. Both sites use one look, from one stylesheet: `maestro.css`. The docs add one layer on top, `docs.css`.

The look is light, quiet and exact. Warm paper, near-black ink, thin rules, a serif for titles and a sans for reading. Open source does not mean cheap.

This file covers the docs site only. The dashboard at localhost:23000 has its own theme.

**Key characteristics**
- Paper ground (`#FAFAF8`). White only for things you copy or read as code.
- Newsreader for titles and ledes. Geist for body, navigation and controls. Geist Mono for code.
- One column, 960px at most. Running text stops at about 44em.
- Regions meet on a 1px hairline. No shadows, no gradients, no coloured cards.
- Brass marks one thing per screen: the current place, a step number, focus.
- Light appearance only.

## Sources

- `assets/css/maestro.css`: tokens, fonts, navigation, buttons, the command row, the footer. Shared with getaimaestro.com. Change it there, not here.
- `assets/css/docs.css`: the docs layer: place line, column, headings, tables, code, the directory and guide parts.
- `assets/js/maestro.js`: the menu, Copy, and Copy for AI.
- Fonts are self-hosted, SIL Open Font License 1.1. Licences sit next to the files in `assets/fonts/`.

## Colours

- **Paper** `#FAFAF8`: the page.
- **Sheet** `#FFFFFF`: the command row and code blocks.
- **Vellum** `#F2F1ED`: the ground of inline code.
- **Hairline** `#E7E6E1`: every rule between regions.
- **Ink** `#16140F`: text, links, the filled button.
- **Graphite** `#45413A`: ledes and secondary text you still read.
- **Stone** `#6E695F`: labels, place line, descriptions in the directory.
- **Mist** `#A3A19A`: list markers and link underlines at rest.
- **Brass** `#A07A3F` and **Brass deep** `#7A5A26`: the current nav item, step numbers, the focus ring. One use per screen.

**The Hairline Rule.** A region ends with a 1px hairline. A coloured box is not a region.

## Type

- **Title** (H1): Newsreader 380, clamp(36px, 4.2vw, 56px), line-height 1.08. The home title uses the display size.
- **Section** (H2): Newsreader 400, clamp(26px, 2.4vw, 34px).
- **Sub-section** (H3): Geist 560, 18px.
- **Lede**: Newsreader 380, clamp(20px, 1.7vw, 24px), Graphite, 36em wide.
- **Body**: Geist 400, 17–18px.
- **Label**: Geist 520, 12px, uppercase, tracked 0.08em, Stone. Table heads and directory groups.
- **Code**: Geist Mono. 15px in a command, 14px in a block, 0.86em inline.

**The Two Voices Rule.** Serif for what a page is about. Sans for how to do it. Code is always mono.

## Layout

- A sticky navigation bar over one column.
- The column is `960px + 2 × gutter`. The gutter is clamp(24px, 4.5vw, 64px).
- Running text stops at 44em, so a line holds about 70 characters.
- A guide page: navigation, the place line ("Guides · Peers"), the quickstart band or the page head, then the guide in sections ruled by a hairline.
- The home page: the install sheet, then the directory of every page.
- Under 860px the navigation folds into a Menu button. Grids fall to one column on their own (`auto-fit`, 240px minimum).

## Components

### Command row
The signature part. A white row, a 1px hairline, 6px radius. The command in Geist Mono on one line, scrolling sideways when it is too long. Copy is a filled ink button at the end. Copy says Copied. When the clipboard is blocked, it selects the command and says Selected. The label returns after 1.6s.

### Place line
Under the navigation, 14px Stone. The section link in Graphite, a middle dot, then the page name.

### Directory
The list of pages on the home page. Each row has a hairline below it. Two columns: the link (560 weight, Ink), then a one-line description (Stone). One column on a phone.

### Cells
Groups of short facts sit in a grid of cells. Each cell is a hairline on top, a 16px title and 15px text. No box, no icon.

### Code block
White, a 1px hairline, 6px radius, 14px Geist Mono. A line above it says when it is an example and not real output.

### Tables
A header row in Label style over a 1px Ink rule. Body rows ruled by hairlines. Tables scroll sideways on a phone; the page does not.

### Footer
The same footer as getaimaestro.com, with the docs columns: This site and Project. It holds Copy this page for AI.

## Motion

Only what helps: the Copy label, the menu, link underlines. 180ms, `cubic-bezier(0.22, 1, 0.36, 1)`. Under reduced motion every transition stops.

## Do

- Do keep each page's address, title, description, canonical and JSON-LD when you change its look.
- Do write in plain words, and say only what the product does today. Name the source.
- Do mark an example as an example.

## Don't

- Don't load Tailwind, Google Fonts, GSAP or any CDN. Everything is self-hosted.
- Don't add drop shadows, gradients, coloured pills or icon tiles.
- Don't use Brass on more than one thing per screen.
- Don't add a dark mode.
