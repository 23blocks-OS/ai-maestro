# The interface in several languages (F152)

The dashboard, on a desktop and on a phone, shows English or Spanish. Code: `lib/i18n/`.

## The approach, and why

1. **The English text is the key**: `t('Wake agent')`. The English screens stay exactly as they were, a missing translation shows the English, and the source stays readable.
2. **No id keys**: each new id would need a second edit in a shared English file, and parallel pull requests would collide in it.
3. **One sorted JSON file per language.** Adding a language touches no screen.
4. **About 80 lines of our own, no dependency.** A library adds URL routing, message formats and a provider that this app does not need. Plurals come from the browser (`Intl.PluralRules`).
5. **A test finds what is missing** (`tests/i18n.test.ts`): a key without a translation, a key nobody uses, a lost `{placeholder}`, a missing plural form.

The choice (Automatic, English, Español) is in Settings, Language, and in the footer on a phone. It stays in this browser (`localStorage`, `aimaestro-language`). "Automatic" follows the browser's language. The server renders English; in another language the page stays hidden for the moment its dictionary needs to load, so no English text shows first.

## Add a text

```tsx
const t = useT()                                     // in a helper: getT()
t('Wake {name}', { name })                           // whole sentences, never pieces joined together
t.n(count, '{n} task', '{n} tasks')                  // counts; the second text is the key
rich(t('Press {key}'), { key: <kbd>Enter</kbd> })    // elements inside a sentence
date.toLocaleDateString(t.locale())                  // dates and numbers
```

Text in a table outside a component: `msg('Ready')` there, `t(row.label)` where it shows. Two meanings of one word: `t('Open||verb')`; what follows `||` is never shown. Then add the translation to each `lib/i18n/*.json`; the test prints what is missing. If you do not speak the language, translate it as well as you can and say so in the pull request.

## Add a language

Add `lib/i18n/fr.json` (copy `es.json` and translate the values) and one line in `LANGUAGES` in `lib/i18n/languages.ts`. Right-to-left languages need layout work first.

## What stays English

- Agent names, commands, code, logs, what programs print, the status line of a program, and all text sent to an agent.
- Protocol words and API values. Never translate a string that code compares; translate only where it shows.
- Text the server writes: phone notifications, error messages from the API, the Doctor's checks. The server does not know who reads it. To translate it later, the server sends a code and the screen finds the words.
- Not done yet: see F152.

Modules: a module's own page is not covered. It is on the same origin, so it can read `aimaestro-language` (or copy `<html lang>`) and bring its own texts.

## Spanish

Formal "usted", neutral Latin American, short. No em dashes. Say what the person does, not a word-for-word copy.

| English | Spanish | Note |
|---|---|---|
| agent | agente | |
| host | computadora | "equipo" is taken by Team |
| Hosts (phone tab) | Lista | the tab lists the agents |
| team | equipo | |
| meeting | reunión | |
| task, card, board | tarea, tarjeta, tablero | |
| wake, hibernate | despertar, hibernar | |
| Working | Trabajando | status |
| Needs you | Atención | status; the Attention page has the same name |
| Ready | Listo | status |
| Offline | Desconectado | status |
| session | sesión | |
| dashboard | panel | |
| owner | responsable | |
| tag | etiqueta | |
| vault | bóveda | |
| credential, login | credencial, cuenta | |
| Careful, Balanced, Hands-off | Cuidadoso, Equilibrado, Autónomo | |
| Supervised, Plan Only, Trust Edits, Smart Auto, Full Autonomy | Supervisado, Solo planear, Ediciones libres, Automático con criterio, Autonomía total | |
| Do first, Schedule, Delegate, Delete | Hacer primero, Programar, Delegar, Eliminar | matrix |
| Doctor | Diagnóstico | |
| Pop Out | Ventana aparte | |
| X-Ray | Rayos X | |
| Companion | Acompañante | |

Kept as they are: chat, skill, prompt, plugin, token, commit, pull request, webhook, streaming, hook, gateway, Kanban, Backlog, Canvas, Docs, WorkTree, Zoom, Marketplace, terminal.
