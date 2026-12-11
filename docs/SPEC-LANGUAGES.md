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

## Korean

A first draft by a machine: `lib/i18n/ko.json`. No Korean speaker has read it. Keep it as a draft, never chosen automatically, until one has.

**Verdict.** Feasible, and no screen changes for it. The text costs less than Spanish did (one plural form, most texts shorter than the Spanish). What remains is a proofreading and the IME check below.

**What it needs beyond the dictionary and the Japanese groundwork**

- **Enter while typing.** Hangul is always being composed, and one Enter must both finish the last syllable and send. Chrome on a Mac gives two Enter events for that one key press: the first while composing, the second right after. Without a guard, a message can go twice, the second time with only its last syllable. So: ignore Enter while `isComposing` is true (or `keyCode` is 229), and never "for some milliseconds after `compositionend`", a common fix for Japanese that would swallow Korean's real Enter. Test Chrome, Safari and Firefox on a Mac, and Chrome on Windows: one press sends once.
- **Fonts.** Our web fonts are Latin only, so Hangul comes from the system: Apple SD Gothic Neo, Malgun Gothic on Windows, Noto Sans KR elsewhere. With `<html lang="ko">` the browser picks them. If `:lang(ja)` gets a font list, do the same for `:lang(ko)`. Hangul has no italics and is dense: check the 8 to 10 px labels.
- **Line breaks.** Korean breaks between words: `:lang(ko) { word-break: keep-all; overflow-wrap: anywhere }`, the second part for long paths. Scope the Japanese rules to `:lang(ja)`. Places with the class `break-all` keep it.
- **Particles.** 이/가, 을/를, 은/는 and (으)로 depend on the last sound of the name before them. No text puts one after a `{placeholder}`: say `{name}에게`, `{name}에서`, `{label}: …`, or add a noun (`{name} 모듈을`). Never `을(를)`.
- **Sentences in pieces.** A few are joined in English order and read stiffly: the relations of an organization (A, "waits on", B), the sentence that says what will be created, the night window ("from … to …"). They use arrows, labels and `~` here. A better text needs whole sentences in the source.
- **Shortcuts.** Ctrl+K and Ctrl+E compare the letter typed (`e.key`). With the Hangul keyboard on, some systems report `ㅏ`; `e.code` would be safe. Not tested.
- **Search.** Filters in the interface work, but the last syllable arrives half composed, so results jump while typing. Message and memory search is weaker: words are split at spaces and must match exactly, so 메모리 does not find 메모리를, and the embedding model (`bge-small-en`) is for English. This holds for agents that speak Korean whatever the interface shows. Japanese has it worse, since it has no spaces.
- **Short messages.** The proof that a long paste was submitted (`paneSubmittedPrefix`) wants a first line of 12 characters. A Korean line is often shorter, so a retry is a little more likely.
- **Not a translation:** the languages an agent hears (Agent profile, Speech) do not include Korean.

**Style.** 합니다체 for sentences, `-하세요` for requests, nouns or `-기` on buttons and labels. No 당신: leave the person out, or 사용자. Spaces between words (띄어쓰기) as the standard asks; counters close (`{n}개`). No em dashes.

| English | Korean | Note |
|---|---|---|
| agent, session, terminal | 에이전트, 세션, 터미널 | |
| host | 호스트 | 컴퓨터 only for "this computer" |
| wake | 깨우기 | **proofread** |
| hibernate, hibernated | 휴면 전환, 휴면 중 | **proofread**; not 최대 절전 (a Windows word), not 재우기 (childish) |
| Working | 작업 중 | status |
| Needs you, Attention | 확인 필요 | **proofread**; status and page |
| Ready | 준비됨 | **proofread**; 대기 중 would mix with "waiting" |
| Offline | 오프라인 | |
| waiting, blocked, on hold | 대기, 차단됨, 보류 중 | |
| Careful, Balanced, Hands-off | 신중, 균형, 자율 | **proofread** |
| Supervised, Plan Only, Trust Edits, Smart Auto, Full Autonomy | 감독, 계획만, 편집 허용, 스마트 자동, 완전 자율 | |
| owner; assignee | 소유자; 담당자 | **proofread**: 소유자 may be too legal for a card |
| team, meeting, task, card, board | 팀, 회의, 작업, 카드, 보드 | "task", "work" and "working" are all 작업 |
| vault, secret, credential | 보관함, 시크릿, 자격 증명 | |
| memory, consolidation, recall | 메모리, 통합, 불러오기 | **proofread**: 통합 may read as "integration"; 정리 is the other choice |
| subconscious, cerebellum | 잠재의식, 소뇌 | **proofread** |
| voiceprint | 음성 지문 | |
| delivered; forward | 전달됨; 전달 | one word for both |
| approve, reject, deny | 승인, 거절, 거부 | |
| Do first, Schedule, Delegate, Delete | 먼저 하기, 일정 잡기, 위임, 삭제 | matrix |
| Doctor, Pop Out, X-Ray, Companion | 진단, 새 창으로 열기, 엑스레이, 컴패니언 | |

Loanwords: 스킬, 프롬프트, 플러그인, 토큰, 커밋, 풀 리퀘스트, 웹훅, 훅, 게이트웨이, 칸반, 백로그, 캔버스, 마켓플레이스. In Latin letters: Zoom, Docker, tmux and product names.

**Who must proofread.** A native speaker who works with developer tools, in the running dashboard and not in the file: the words marked above, then the statuses, the permission modes, deleting and approving, then the rest.
