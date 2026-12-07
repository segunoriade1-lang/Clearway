# Clearway 2

Voice-first CTrain crossing assistant for 50, 58 and 61 Ave on Macleod Trail. This is a rebuild of the single-file `Clearway.html` as a typed, tested app.

```
npm install
npm run dev        # http://localhost:5173
npm test           # turn-taking + intent tests
npm run build
npm run deploy     # test, build and publish to GitHub Pages (main)
```

The live site is https://segunoriade1-lang.github.io/Clearway/. `npm run deploy` builds this branch and publishes `dist/` to `main`, which GitHub Pages serves. The original single-file app stays available at `/legacy.html`.

Use Chrome or Safari, and allow the microphone. Speech recognition is the browser's Web Speech API.

## Stack

- **Vite + React 19 + TypeScript (strict)** for the UI. Screens are small components; no router or state library is needed.
- **Engine** (`src/engine`): schedule queries, the trip planner and intent parsing. These are plain TypeScript modules with no DOM code.
- **Simulator** (`src/sim`): `world.ts` holds the road, train and traffic model, `drive.ts` runs loops and live trips, and `render.ts` draws the canvas.
- **Voice** (`src/voice`): the turn-taking agent and its browser adapters (Web Speech, speechSynthesis or the ElevenLabs pack, and a mic-level VAD).
- **Vitest** runs the turn-taking scenarios on fake timers, a fake recogniser and a fake speaker.

Saved data uses the same localStorage keys and IndexedDB database as the old file, so places, prefs, trips and voice packs carry over.

## Turn-taking

The old flow used several flags (`wSpeaking`, `wAsking`, `wExpect`, `wAwaitUntil`) and fixed timeouts. It also relied on a hard-coded list of phrases to spot its own echo. `VoiceAgent` (`src/voice/agent.ts`) replaces all of that with one state machine that tracks who has the floor:

`idle` (wake word only) → `speaking` → `listening` (your turn) → `userTurn` (you are talking) → …

- **End-of-turn detection** (`endOfTurn.ts`): your turn ends after a silence, and the length of that silence depends on what you have said so far:
  - A complete answer ends after about 0.55 s.
  - A trailing "um", "and" or "take…" waits 2.2 s.
  - "fifty…" waits to hear whether it becomes 58.
  - The mic level (VAD) keeps the turn open while you are still making sound.
- **Echo filter** (`echo.ts`): it only considers words Clearway has already said and that started while it was talking. When the recogniser joins your answer onto the echo, the answer is kept.
- **Barge-in**: talk over Clearway and it stops. Safety calls are the exception; they finish unless you say "Clearway". You can switch barge-in off in Settings, which gives strict half-duplex.
- **No talking over you**: normal speech waits until your turn ends. An urgent call waits 1.5 s and then cuts in. If an urgent call cuts off a question, the question is asked again afterwards.
- **Follow-ups**: after Clearway answers, you have 5 s to follow up without the wake word, for example "what about 61?". After you answer a question, the same window lets you correct yourself ("no, work").
- **Questions during a question**: if you say "Is 58 clear?" while Clearway is waiting for your choice, it answers and keeps waiting.
- **Self-corrections**: "home, no wait, work" → work. "not 58" is never read as a choice of 58.

The Conversation panel (Settings → "Show the conversation log") shows the current floor and every turn decision.

## The driver decides

Clearway recommends a crossing, but it never chooses one for you.
- **Simulated drive (live):** you are the driver, so the car stays parked until you pick a crossing. Answers like "58", "ok" or "yes" (to take the suggestion), or "you pick" all count. If you say nothing, Clearway asks again twice. After that it says it will wait.
- **Real drive with GPS:** if you don't answer, Clearway follows whichever avenue you actually drive.
- **Run loops:** these have no human driver, so a scripted test driver follows Clearway's call. That is the point of the loops: they score Clearway's predictions.

## Typing mode (for testing)

Settings → "Type instead of talking" is on by default for now. During a trip you get a chat box instead of the Talk button, and Clearway's replies show as text. You can turn "Read replies aloud" back on in Settings. Turn-taking runs through the same agent:
- Typing counts as speaking. While you type, your turn stays open, and it closes 1.5 s after you stop typing.
- If you send "um" or "take…", Clearway waits for the rest, the same way it does for speech.
- You don't need the wake word. Anything you send while the floor is idle is treated as a request.
- Messages you send during an urgent call are held and handled after the call finishes.
- The quick buttons (Home, Work, 58, Is 58 clear?, Um…) send common turns with one tap.

In dev builds, `__cw.hear('work')` in the console injects what the recogniser "heard", so you can test without a mic.

## Not carried over

The old **Testing lab** has not been rebuilt: the legacy simulator, gate watch and test loop. Voice-pack setup and the Mapbox token moved into Settings.
