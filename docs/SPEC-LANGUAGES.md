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

## Text the server writes

An API error, a Doctor check or a status line arrives in English; where the screen shows it, `serverText(text)` (`lib/server-text.ts`) translates it. To add one, add `msg('…')` to the list in that file, with `{name}` for a value, `{n}` for a number and `{error}` or `{reason}` for a text that is translated too, and its translation to each `lib/i18n/*.json`. Show a new server text through `serverText()`. `tests/server-text.test.ts` fails when the English in the source changes and the list does not.

### Phone notifications: the design, not built

The host writes the words (`lib/push-expo.ts`) and sends them through Expo to each paired phone, so the host must know the phone's language. The app does not send it yet.

1. **The app** adds one field to the pairing it already sends, `PUT /api/people-devices/:deviceId`: `"language": "es"`.
2. The value is a BCP 47 tag (`es`, `es-CO`): the language chosen in the app, else the phone's (`Intl.DateTimeFormat().resolvedOptions().locale`, no new dependency). The app pairs again every 30 seconds or so, so a change arrives by itself.
3. Absent leaves what is stored, `null` clears it. A host without this feature ignores the field, so the app can send it first.
4. **The host** validates it (`/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/`), stores it in `PersonDevice.language` and documents it in `docs/api/paths/work.json`.
5. `deliver()` in `lib/push-expo.ts` hands the device to `make`, not only its token, and each text becomes `t('{name} needs you', { name })`, with `t = await pushT(device.language)`.
6. `pushT` uses `pickLanguage(null, [language], …)` and `makeT` with the JSON file: the same dictionary. The server's own `getT()` stays English.
7. The date in the weekly limit push is written in that language too. The time zone stays the host's.
8. Calls need nothing: the ring relay and the Android data push carry a name and no words. Only the fallback alert ("is calling") is text.
9. The names of the Android notification channels are the app's own text.
10. Not the `Accept-Language` header: only an iPhone may send it, and it ignores the language chosen in the app.

## Add a language

Add `lib/i18n/fr.json` (copy `es.json` and translate the values) and one line in `LANGUAGES` in `lib/i18n/languages.ts`. Right-to-left languages need layout work first.

## What stays English

- Agent names, commands, code, logs, what programs print, the status line of a program, and all text sent to an agent.
- Protocol words and API values. Never translate a string that code compares; translate only where it shows.
- What the API answers: it is public, and always English. The screen translates it (next section). A text that is not in the list shows in English, and so do the names of the Doctor's checks, which are identifiers.
- Notifications on a phone (see the design below).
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
