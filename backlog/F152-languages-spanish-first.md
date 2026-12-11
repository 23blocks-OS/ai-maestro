# F152 — The interface in several languages, Spanish first

**Status:** In Progress
**Type:** Feature
**Created:** 2026-12-11

## Description

The dashboard, on a desktop and on a phone, shows each person the language of their browser, or the one they choose in Settings. Spanish is first. A new language is one file and one line.

## Why It's Needed

Every text is English. People who run agents in Spanish read the interface in a second language.

## Business Case

It opens AI Maestro to Spanish-speaking teams, and the next languages cost a translation, not a development.

## Implementation Plan

How it works, how to add a text or a language, and the Spanish words: [docs/SPEC-LANGUAGES.md](../docs/SPEC-LANGUAGES.md).

**Done:** the language setting; Spanish for the header and sidebar, the agent list, the agent page and its tabs, chat and its cards, messages, tasks, boards, projects, the matrix, Attention, Zoom, Org, teams, agent profiles, Settings, the dialogs to create, wake and delete an agent, and the phone versions.

**Still English** (texts, counted in the source):

- First run: the onboarding guides (about 520) and the organization setup (49)
- Agent page: Memory (about 85), Canvas (64), Docs (44), Graph (60), conversation detail (46), transcript export (26), Playback (22)
- Meetings and team dialogs (116)
- Agent profile extras: voice enrollment (69), home devices (62), transfer (53), import and export (42), email dialog (27)
- Pages: World (174), People (72), Marketplace and Plugin Builder (145), Companion and Immersive (36), Help (23, plus its tutorials)
- Text from the server: phone notifications, API errors, the Doctor's checks. The server must send a code, not words, first.

**Korean:** a first draft of every text is in `lib/i18n/ko.json`. Still to do: a native speaker proofreads it, and the Hangul IME, fonts and line breaks are checked in real browsers ([evaluation](../docs/SPEC-LANGUAGES.md#korean)).

Add each area in its own pull request. Keep a page in English until all of it can be translated.
