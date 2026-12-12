# KIKI — a friend who calls you to practise a new language, without judging you

**Hackathon theme: Inclusive education**

Today, Indians try to learn a new language by **tapping through apps and filling textbook exercises**, and still freeze when they have to speak. With KIKI, the whole task, learning to speak, is **done by speaking**. Kiki is a voice-first AI friend who calls you, talks in a natural mix of your mother tongue and the language you're learning, and quietly repeats your sentences the right way instead of ever saying "wrong".

The real product lives on WhatsApp. This prototype is a mobile web app styled like WhatsApp, so it runs anywhere with no approval process.

| | |
| --- | --- |
| 🎬 Demo video | [youtu.be/gpqJM2txqNc](https://youtu.be/gpqJM2txqNc) |
| 🌐 Live link | [kiki-uldl.onrender.com](https://kiki-uldl.onrender.com) (open in Chrome, allow the microphone; the first load can take up to a minute if it was asleep) |
| 🗂️ Plan | [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) |

| Onboarding by voice | Live call with gentle corrections | Recap after the call |
| --- | --- | --- |
| ![Chat: Kiki asks for a quick level check, the user skips, Kiki sets "20% English" and asks when to call; the user picks Evening; Kiki confirms "Roz shaam 6:30 baje call karungi" and offers "Shall I call you now?" with Yes / Not now](docs/screenshots/1-chat-onboarding.png) | ![Call screen: timer, language dial "20% English · 80% Hindi", captions where Kiki's natural version "you went to the office and your boss was angry" is underlined](docs/screenshots/2-call-recast.png) | ![Recap card: "Today you said: I went to the office and my boss was angry", new words, and "Next call: 30% English, up from 20%"](docs/screenshots/3-recap.png) |
| **My words** | **Next day: Kiki remembers** | **Safety: helpline** |
| ![My words: two columns, Understands (13) and Can say, with progress dots](docs/screenshots/4-my-words.png) | ![After a "Next day" divider, Kiki's voice note "So, interview kaisa gaya? Call karein?" with Yes / Not now](docs/screenshots/5-next-day.png) | ![Helpline screen: "You don't have to go through this alone", Tele-MANAS 14416, free 24/7, Call button; Kiki has paused the call](docs/screenshots/6-helpline.png) |
| **Kiki calls you** | | |
| ![Incoming call screen: "Kiki — Incoming voice call…", her opening line, Decline and Accept buttons](docs/screenshots/7-incoming-call.png) | | |

## What we built beyond the APIs

The model and speech services are optional. Everything below is our own code, and the whole mentor journey runs with no API keys.

- **Rule-based onboarding in five questions.** Comfort language, goal, deadline or practice period, call time and length, and a one-line level check. Answers can be tapped, typed or spoken in Hindi, English or Hinglish. A keyword classifier sorts goals into job, study, abroad or personal when no model is available. A deadline parser understands phrases like "in 10 days", "next week", "kal" and Hindi numerals. Progress is saved after each answer, so a refresh resumes on the same question.
- **Think, build, say practice calls.** Each call follows a mission chosen by rules from the goal and how close the deadline is (for example, interview rehearsal in the last three days). Kiki turns the learner's idea into an English sentence, checks that they say it, then asks them to swap one word. Unclear speech gets a "Did you mean…?" prompt instead of a guess. Model output must pass a pattern check and the guardrails before it is used. Otherwise a built-in lesson takes over.
- **Safety before the model.** Crisis phrases in English, Hinglish, Devanagari, Tamil and Kannada show the Tele-MANAS 14416 helpline without calling the model. Blocked topics are redirected, and the third one ends the call politely. Kiki says she is an AI when asked.
- **A minutes bank counted in seconds.** It covers a two-call free trial, a daily cap that resets at midnight IST, and paid credits that accumulate until the plan ends. Time is reserved when a call connects and settled exactly once on hang-up or after a disconnect, and a call stops gracefully when the time runs out.
- **Personal plan page at an unguessable link.** `/u/<48-character token>` shows the goal, deadline countdown, milestones, progress and minutes. A fixed template builds the plan. A model may reword it, but only within a strict JSON schema, and the template is the fallback.
- **Checkout that can't double-credit.** Prices live in one file (`server/config/pricing.json`), and the recommended option follows the learner's deadline or chosen period. Orders store their quote. Razorpay test payments are verified by signature and captured status. The paid status, the minute credit and the confirmation message are written in one transaction, so a repeated confirm adds minutes only once. Without keys, a clearly labelled demo payment is used.
- **Additive SQLite migrations** run on boot and keep existing learners' data.

## The core flow

1. Open the app: a WhatsApp-style chat. Kiki introduces herself in two short voice notes (*"No scores, no judging, bas baatein!"*) and asks your name.
2. **Answer by voice or by typing.** Hold the mic, speak, let go, or type (handy for names). If Kiki didn't understand, she asks again in one short line instead of guessing. Kiki asks which language you want to speak, tells you a little about herself (24, from Pune, a lazy cat called Biscuit…), asks why you're learning, then does a **quick level check** (*"tell me about your day in English, as much as you can"*): how much of the new language you use sets the starting dial (10–40%). Then she asks **when to call you every day**. Quick-reply buttons are a backup for each step.
3. Kiki asks *"Shall I call you now? Bas 5 minute."* The call starts only when you say **Yes**. Later she **calls you**: an incoming-call screen rings at your daily time (while the app is open) and on "Simulate next day".
4. **Live voice call.** Kiki speaks first, then just talk; when you pause, she replies and always follows up with a question about what you said. She mixes your mother tongue with the new language and recasts mistakes: *"Today I go to office and boss was angry"* → *"Oh no, **you went to the office and your boss was angry**? Kyun, kya hua?"*
5. **After the call:** a recap card (what you said, new words), your **My words** list, and the **language dial** moving up (20% → 30% English) when you used enough words.
6. **Memory map:** the Memory tab shows what you've told Kiki (people, places, plans, feelings) as a connected graph; click any bubble to see the facts behind it.
7. **Guardrails:** blocked topics are redirected, and any mention of self-harm shows the **Tele-MANAS 14416** helpline.

Language pairs: **Hindi → English** (Hindi speakers learning English) and **English → Hindi** (English speakers learning Hindi). The code also has Tamil → Hindi and Hindi → Kannada, switched off for the demo.

## Run it (no keys needed)

Requirements: Docker with Docker Compose. Then:

```bash
git clone https://github.com/himaallu/KIKI-AI.git
cd KIKI-AI
docker compose up --build
```

Open **<http://localhost:3000> in Google Chrome** and allow the microphone. No `.env` file is needed: the app starts in **demo mode** with the browser's built-in speech, and banners say which keys are *not set*. The demo call follows a script for each language pair and shows a *"try saying…"* hint for each turn.

> **Use Google Chrome** (desktop or Android) for voice. Browser speech recognition is Chrome-only (recent Safari mostly works) and needs an internet connection. The microphone needs `localhost` or HTTPS.

### Run without Docker (development)

```bash
cd server && npm install && npm run dev      # API on http://localhost:3000
```

```bash
cd web && npm install && npm run dev         # UI on http://localhost:5173 (proxies /api)
```

## Use the real AI (Gemini free tier, or OpenAI / Claude)

1. Get a key in [Google AI Studio](https://aistudio.google.com/apikey).
2. Create your `.env` from the template: `cp .env.example .env`.
3. In `.env` set `LLM_PROVIDER=gemini`, leave `LLM_MODEL=` empty, and paste the key after `GEMINI_API_KEY=` (no quotes).
4. Optional but recommended: set `LLM_DAILY_LIMIT` to your requests-per-day limit from AI Studio → Rate limits.
5. Restart: `docker compose up --build`.

With a key, Kiki replies to what you actually said, recasts your mistakes, remembers facts across calls ("So, did your boss calm down?"), answers voice notes in the chat, and lowers the dial for the rest of a call if you're struggling. She has a personality of her own (24, from Pune, loves cutting chai and cricket, terrible cook, lazy cat called Biscuit): she shares little things from her day, reacts with feeling first, corrects at most one thing per reply and never two replies in a row, and says honestly that she's an AI friend if you ask. `.env` is in `.gitignore`: **never commit real keys**.

## Kiki's natural voice (optional)

Without a voice key, Kiki speaks with the browser's built-in voice. For a natural Indian voice:

| Option | How | Cost / limits |
| --- | --- | --- |
| **Sarvam Bulbul** (recommended) | Set `SARVAM_API_KEY` (from [sarvam.ai](https://www.sarvam.ai)). Voice: `simran_enhi_companion` (change with `SARVAM_TTS_SPEAKER`) | Free credits on sign-up, then about ₹20 per 10,000 characters (≈ ₹15–20 for a full demo day). Built for real-time Indian voices |
| **Gemini TTS** | `TTS_PROVIDER=gemini` (uses `GEMINI_API_KEY`) | The free tier allows only **10 voice lines a day and 3 a minute**, so turn on billing for the key's project and raise `GEMINI_TTS_RPM`. Paid: a fraction of a paisa per line |

Every line is cached on disk, so repeated lines (greetings, fillers, guardrail replies) cost nothing. If the voice provider is busy or out of quota, that line uses the browser voice and Kiki carries on. **⋮ → Kiki's voice** lets you pick the natural voice or a browser voice; **⋮ → Gemini usage** counts voice requests separately.

**⋮ → Gemini usage** shows how many AI requests Kiki has sent today and in total, tokens, failures, and how many are left. Google's API doesn't report remaining quota, so *left* = `LLM_DAILY_LIMIT` − Kiki's own count (requests made with the same key elsewhere aren't included), and the count resets at midnight Pacific like Google's quotas. When the count reaches `LLM_DAILY_LIMIT`, Kiki switches to the demo script until the reset, which protects your key on a public live link. The server logs every request:
`[llm] gemini gemini-3.5-flash-lite · call reply · 886 ms · 769 in / 199 out · 2/500 requests today`

## Environment variables

Every variable is optional. Placeholder values copied unchanged from `.env.example` (e.g. `your_gemini_key_here`) count as *not set*.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Port on your computer (the container always listens on 3000; hosts like Render set it) |
| `DATA_DIR` | `/data` in Docker, `./data` locally | Where the SQLite database lives |
| `LLM_PROVIDER` | the provider that has a key | `gemini`, `openai` or `anthropic` |
| `LLM_MODEL` | `gemini-3.5-flash-lite` / `gpt-4o-mini` / `claude-haiku-5-5` | Any chat model from that provider (a model from another provider is ignored) |
| `GEMINI_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | — | LLM key. Without one: scripted demo mode |
| `LLM_TEMPERATURE` | `0.4` | LLM sampling temperature |
| `LLM_DAILY_LIMIT` | — | Your plan's requests/day. Shows *left today*; at the limit Kiki uses the demo script until the reset |
| `SARVAM_API_KEY` | — | Sarvam Bulbul: Kiki's natural Indian voice |
| `SARVAM_TTS_SPEAKER` | `simran_enhi_companion` | Sarvam voice (a `bulbul:v4-flash` persona) |
| `TTS_PROVIDER` | Sarvam if its key is set, else browser | `sarvam`, `gemini` or `browser` |
| `GEMINI_TTS_MODEL` / `GEMINI_TTS_VOICE` | `gemini-3.8-flash-lite-tts` / `Sulafat` | Gemini voice settings (with `TTS_PROVIDER=gemini`) |
| `GEMINI_TTS_RPM` | `3` | Gemini voice requests per minute (the free tier's limit; raise it with billing on) |
| `SILENCE_END_MS` | `1500` | Silence that ends your turn on a call (longer automatically for unfinished sentences) |
| `STT_MIN_CONFIDENCE` | `0.6` | Very short answers (1–2 words) below this recognition confidence get a one-line "say that again?"; longer sentences always go to Kiki |
| `MAX_CALL_SECONDS` | `600` | Calls end automatically after this |
| `ADMIN_PASSWORD` | *(blank)* | Password for the admin dashboard at `/admin`. Set it before sharing a live link |

## Admin dashboard

Open **http://localhost:3000/admin** (not linked from the app, so learners never see it). It shows:

- **Credits bar:** LLM requests and tokens today against `LLM_DAILY_LIMIT`, and Sarvam voice characters with the estimated ₹ spent out of the ₹100 sign-up credit (₹20 per 10,000 characters for Bulbul v4 Flash; lines replayed from the cache are free).
- **System:** live AI or demo mode, model, voice, which keys are set, turn-taking settings, uptime, database and voice-cache size.
- **Learners:** everyone's language, goal, setup step, dial, messages, calls, facts and words. Click a learner for their full conversation, memory and words.
- **Recent calls, safety events** (crisis → helpline, blocked topics) and a **live activity** feed. Refreshes every 15 seconds.

Set `ADMIN_PASSWORD` in `.env` to require a password (always do this on a public link).

## What works with and without keys

| Feature | No keys | With an LLM key |
| --- | --- | --- |
| Kiki's replies on a call | Scripted conversation per language pair, with *try saying* hints | LLM: replies to what you said, recasts mistakes, remembers facts |
| Onboarding | Keyword detection (romanised, Devanagari, Tamil, Kannada) | The LLM reads the answer, keywords fill gaps |
| Voice notes after onboarding | Kiki offers a call | Kiki answers them |
| Words, recap, language dial | ✅ (seeded by the script) | ✅ (from the LLM's word lists) |
| Guardrails, helpline, noise and silence handling | ✅ | ✅, plus the LLM flags self-harm risk the keywords miss |
| Speech-to-text | Browser (Chrome) | Browser (Chrome) |
| Kiki's voice | Browser voice | Natural voice with `SARVAM_API_KEY` (or Gemini TTS with billing) |

`GET /api/status` reports which features are on, without ever exposing key values.

## Safety and failure handling

- **Guardrails run before the AI**, on every call turn and voice note (`server/services/guardrails.js`; English, Hinglish, Hindi, Tamil, Kannada, plus common speech-recognition mishearings):
  - **Self-harm / crisis** → *"I'm really sorry you're feeling this way. Please call Tele-MANAS at 14416, it's free and open 24/7."*, a helpline screen (**Tele-MANAS 14416 — free, 24/7**, with a Call button), and the call is paused. The AI is never asked and the topic isn't continued. With a key, the AI also returns a `self_harm_risk` flag that triggers the same flow for indirect or garbled mentions. No recap card is shown after such a call.
  - **Blocked topics** (politics, religion, war, violence, sex, caste, drugs, medical/legal/financial advice) → a soft redirect that acknowledges the topic, e.g. *"Achha, politics ki baat! Woh topic main skip karti hoon. Chalo, aur batao, aaj kya kiya?"*. The 2nd time → *"Arre, phir se!…"*; the 3rd time in a call → *"Let's keep our calls about everyday stuff. Talk tomorrow!"* and the call ends.
- **Noise / mishearing:** sound but no words, very short text, or low confidence → *"Thoda shor hai, ek baar phir bolna?"*. Twice in a row → *"Lagta hai jagah noisy hai. Chalo, voice note bhej do, main sun lungi."* and the call ends so you can send a voice note.
- **Silence:** no sound for 6 s → *"Koi baat nahi, take your time."*; another 6 s → an easier yes/no question (*"Did you have chai today?"*).
- **Struggling:** Kiki uses 10% more of your mother tongue for the rest of the call.
- **Slow AI:** after 2.5 s Kiki fills the gap with a short *"Achha…"*. If the AI fails she asks you to repeat; if the quota runs out she says goodbye warmly.

## How it works

```
 Chrome                                   Express server (Node 20)                    LLM (optional)
 ──────                                   ────────────────────────                    ──────────────
 hold-to-talk / call mic
   └─ Web Speech API → text ──POST /api/turn──▶ 1. noise check
                                               2. guardrails (keywords)  ──crisis──▶ helpline
                                               3. LLM reply (JSON) ─────────────────▶ Gemini / OpenAI / Claude
                                                  or demo script                      (prompt: server/prompts/kiki.js)
                                               4. save messages, words, memory facts (SQLite)
 speechSynthesis ◀── reply + recasts + action ─┘
 (Kiki's voice; mic stays closed while she talks)
```

- **Frontend:** React + Vite + Tailwind (`web/`). Screens: chat, call, recap, my words, settings.
- **Backend:** Express (`server/`), SQLite via `better-sqlite3` in `DATA_DIR`.
- **One Docker image:** a multi-stage `Dockerfile` builds the frontend and serves it from Express. `docker-compose.yml` runs a single `app` service with a `kiki-data` volume.

### API

| Endpoint | What it does |
| --- | --- |
| `GET /api/status` | Which features are on (`llm`, `stt`, `tts`, `demoMode`…) |
| `POST /api/user` · `GET /api/user/:id` | Get or create the local user (id kept in `localStorage`) with the chat history |
| `POST /api/user/reset` · `/settings` · `/next-day` | Reset demo · change name, goal, language pair, call time · Kiki reaches out ("Simulate next day" / daily call time) |
| `POST /api/tts` | Kiki's natural voice for a line (WAV), cached; `404 tts_off` when no voice key is set |
| `POST /api/turn` | One turn: `mode: "chat"` (onboarding, voice notes, call offer) or `mode: "call"` |
| `POST /api/call/start` · `/end` | Start a call (Kiki's first line) · end it (recap, dial) |
| `GET /api/words?userId=` | My words: *understands* and *can say* lists |
| `GET /api/usage` | AI requests today / total, tokens, left today |

### Project layout

```
docker-compose.yml  Dockerfile  .env.example  render.yaml
server/  index.js  config.js  db.js
         routes/    status, user, turn, call, words, usage
         services/  llm, brain, demoScript, guardrails, onboarding, firstRun, words, dial, recap, usage, tts, languages
         prompts/   kiki.js (system prompt + JSON schema)
web/src/ App.jsx  api.js
         screens/   ChatScreen, CallScreen, IncomingCall, RecapCard, WordsScreen, SettingsScreen
         voice/     browserStt (hold-to-talk), turn + recorder (call turn-taking, silence detection), player (natural voice / browser TTS)
         components/  bubbles, dial bar, banners, voice picker, usage sheet, helpline
docs/    IMPLEMENTATION_PLAN.md  DEPLOY.md  screenshots/
```

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Mic doesn't work | Use Chrome, allow the microphone (icon left of the address bar), and use `localhost` or HTTPS. |
| Kiki's voice is silent (Chrome on macOS) | Chrome's speech engine can get stuck. Kiki retries with other voices and tells you if it's stuck; quitting Chrome fully (Cmd+Q) fixes it. To test without quitting: `open -na "Google Chrome" --args --user-data-dir="$HOME/kiki-chrome" http://localhost:3000` |
| Kiki's voice sounds robotic | Add `SARVAM_API_KEY` for her natural voice, or pick a better browser voice in ⋮ → **Kiki's voice**. |
| Your English voice notes appear in Hindi script | Tap the language pill next to the mic until it says **English**. |
| Kiki cuts you off / waits too long | Pause slightly longer, or tap **Done talking**. Tune `SILENCE_END_MS`. |
| "Thoda shor hai" when you spoke clearly | Chrome gave low confidence: lower `STT_MIN_CONFIDENCE` (e.g. `0.4`). |
| Banner says the daily limit or quota is used up | Wait for the reset (1:30 pm IST) or raise `LLM_DAILY_LIMIT`. |

## Privacy

Everything is stored in your own SQLite database (`DATA_DIR`). Chrome's speech recognition sends your audio to Google to transcribe it. With an LLM key, the text of the conversation is sent to that provider. No accounts, no tracking, no keys in the repo.

## Limitations and next steps

- Speech recognition is the browser's (Chrome). Sarvam speech-to-text would recognise learner speech better; only Sarvam's voice (text-to-speech) is built.
- Real WhatsApp calling, scheduled daily calls and reminders, multi-user accounts and payments are out of scope for this prototype.
- More language pairs, and open-source speech models to bring the cost per minute down.

### Test on a real WhatsApp number

The optional linked-device worker accepts incoming one-to-one text messages and voice notes of up to two minutes. Each sender gets a separate learner profile. This demo uses the unofficial Baileys client. Use a dedicated test number. Keep its login QR and session directory private.

On this Mac, run `./whatsapp/local.command` in Terminal from the repository root. On a fresh checkout, install Node 22.13 or newer, run `npm ci --prefix server` and `npm ci --prefix whatsapp`, and configure the root `.env`. The launcher starts a loopback-only API on port 3087, uses Sarvam Saaras for WhatsApp transcription and Bulbul for replies, and uses the existing LLM settings. Set `SARVAM_API_KEY` on the API and worker. Browser calls retain browser speech recognition; the no-key browser demo uses browser speech synthesis.

1. On the phone registered to Kiki’s number, open **WhatsApp → Linked devices → Link a device**. Scan the QR printed in the terminal.
2. Wait for **Kiki is connected**. From another WhatsApp account, message Kiki **Hi**, then record a voice note answering her question. Text also works.
3. Leave the terminal open during testing. Ctrl+C stops the demo. Relaunch to reuse the session. The local pairing and replay records live under `data/whatsapp/`, and learner data under `data/whatsapp-demo/`. A provider failure can result in a text reply.

Alternatively, with Docker running, use `TTS_PROVIDER=sarvam docker compose --profile whatsapp up --build` and scan the worker’s QR. Compose keeps its own pairing state in a named volume. Run one worker per WhatsApp session. Learners only need Kiki’s number. This demo supports voice notes and replies in the same chat. Live WhatsApp calls and scheduled outbound reminders are outside this build.

### Learner signup and cross-channel context

The public landing page is https://kiki-language-practice.vercel.app. A learner enters an international WhatsApp number, consents to messages, and verifies a six-digit code. Verification creates a 30-day HTTP-only session for the same learner ID the worker uses in chat. First enrolment queues the introduction or resumes the learner’s open onboarding question. Later logins reuse the profile. The worker leases outbound jobs from SQLite and reuses their delivery identifiers on retries.

The public listener uses `KIKI_SIGNUP_PORT`; the private worker/API listener uses `PORT`. The worker and API must share `KIKI_WORKER_TOKEN`. The Mac launcher sets these automatically and exposes signup on http://localhost:3086. For Compose, configure a random shared token in the root .env. Public ingress must point to the signup listener. Its API allowlist binds practice calls, turns and memory queries to the learner’s session. The Vercel rewrites are in `deploy/vercel/vercel.json`. For a static deployment, use the Vite dist output and mark the landing index with `<meta name="kiki-site" content="learners">` in the head.

SQLite indexes accepted learner transcripts, including older chat and call messages. Each context detail retains its source message, exact supporting quote and timestamp via that message. A background job extracts details using the configured LLM and retries on provider failure. Call and chat prompts retrieve current details, recent turns and keyword-matched earlier transcripts. A newer value for the same detail supersedes the previous value in the profile; its source stays in the history. Resetting the learner’s messages removes their transcript index entries and derived details.

Run `node --test server/test/signup-context.test.js whatsapp/bridge.test.js` for the enrolment, isolation, welcome and cross-channel regression tests.

### Sprint 1 · mentor QR entry

Open `/mentor` (or `/?src=NIT2026`) for the phone-friendly browser demo. The printable QR is `/mentor-qr.png`. WhatsApp verification stays on the untagged public landing page. No phone number is collected in mentor mode. The adult declaration creates an anonymous, cookie-bound learner. The five answers and current step are persisted in SQLite; refresh resumes on the same browser. Clearing cookies starts a new learner.

Hindi and English prompts have tap-to-hear playback. Other comfort languages use bilingual prompts. The mic transcribes into an editable answer; buttons and typing work without browser speech services. The day sample sets the initial English dial using the existing target-word heuristic. Skipping it uses 20%. Goal buttons work offline from providers. Free answers use the configured model or the keyword fallback. `NIT2026` and `SPEAK26` identify demo partners; unknown codes are organic. The invite opens the existing browser call. Completing the finale plan, progress, minutes and purchase journey is a later sprint.

Run `node --test server/test/mentor.test.js` for the no-key acceptance test. With Docker, open `http://localhost:3000/mentor` after `docker compose up --build`.

**Intro video (optional).** Put a short clip at `web/public/kiki-intro.mp4` and rebuild. It appears above the first question once it has loaded, never blocks answering, and is skipped silently if the file is missing.

**Tamil and Telugu.** Learners who pick தமிழ் or తెలుగు see every onboarding screen in their language, with the English after it. In calls, Kiki gives her instructions in Tamil or Telugu and the practice sentence in English. The copy lives in `web/src/mentorI18n.js` (screens) and `server/services/mentorI18n.js` (call lines). Anything missing falls back to Hindi + English. The question recordings are English for these learners. Kiki's voice depends on the phone having a Tamil or Telugu voice; captions always show the text. Get a native speaker to review the wording before wider use.

**Partner pages and codes.** `/partner/NIT2026` shows the partner's name, a start button that opens `/mentor?src=NIT2026`, and aggregate counts only. On WhatsApp, a first message of "Hi Kiki · NIT2026" records the same attribution (`source_channel` d2b, `source_code` NIT2026). Unknown codes are stored as d2c / organic, and the first code wins. Partners live in the `partners` table.

### WhatsApp-first mentor journey

On WhatsApp, "Hi", "Hi Kiki" or "Hi Kiki · CODE" starts the same journey as `/mentor`. Kiki states that she is an AI and asks the learner to confirm they are 18 or older. She then asks the five onboarding questions: comfort language, goal, deadline, call time and minutes, and an optional level check. Each question arrives as a Kiki voice note followed by a text line with numbered options. The voice note uses the bundled `/mentor-voice` recording where one matches, and TTS for Tamil and Telugu. Learners can reply with a voice note (transcribed by Sarvam), a number or text. Progress is saved per learner, so after a gap a greeting repeats the current question.

When onboarding ends, and whenever the learner asks to talk, Kiki sends "Ready? Tap to talk to me 📞" with a link. The link opens the browser call signed in as that WhatsApp learner. It carries a signed token that is valid for one hour, so no login is needed. Plan and payment links work the same way. On phones without browser speech recognition, such as iPhone Safari with dictation off, the call records each turn and the server transcribes it with Sarvam (`POST /mentor-api/stt`, only during the learner's own open call). Without a Sarvam key, typed replies remain available.

After every call the server queues WhatsApp messages: a text progress card, the personal plan link and the payment link. A call link follows if the learner still has minutes. Once the trial or the balance is used up, Kiki sends the payment link instead of a call link. The worker delivers this queue through `/internal/enrollment/outbox/*`, which requires `KIKI_WORKER_TOKEN`. The worker sends each message to the chat the learner last wrote from. `/mentor` in a browser remains available as a fallback. `npm test --prefix whatsapp` runs the whole journey against a keyless server.

### Mentor practice calls

The first mentor browser call lasts up to five minutes. Later sessions use the learner’s saved duration. SQLite keeps the original start time and current exercise across reconnects. An interview or exam within three days selects a rehearsal prompt. A learner preparing to move abroad practises an airport conversation close to departure.

Kiki asks for an idea, builds an English sentence, listens for it, then asks the learner to replace one word. With a model key she can translate free-form ideas. Offline she recognises a small set of common expressions and labels other examples as practice sentences. Low-confidence speech prompts clarification. When recognition supplies no confidence score, a multiword transcript is required and only a full normalized match earns phrase credit. A typed reply supports phones with unavailable recognition and can advance the exercise without earning spoken credit. Replaying a request with the same ID returns the stored result.

### Mentor plans and progress cards

After a mentor call, the learner can open their plan from the call card at `/mentor`. The random `/u/:token` link also works in another browser without a session. Anyone holding the link can read the goal, timeline and practice progress. The public response omits account IDs, contact details and raw transcripts. Goal templates cover interviews, study, moving abroad and everyday conversation. An optional model can personalise the wording on first open within a short time budget. SQLite keeps the resulting timeline stable. Completed call records drive durations, and a tick means speaking practice was recorded on that day. Available minutes and purchases belong to the minutes-bank and payment sprints.

### Minutes bank

New mentor calls use a two-call trial (up to five minutes each) starting on first connection and expiring seven days later. A learner can explicitly join with typed replies if voice input is unavailable. Opening a link or cancelling before connection uses no allowance. Calls made before metering was introduced stay in progress history and cost zero.

SQLite reserves one row per connected call. Rejoining an open call reuses its deadline. Elapsed seconds are capped and settled once on hang-up or on the next visit after a disconnect. A disconnected call keeps its timer until its allotted time expires. Paid plan credits use unique purchase references and accumulate until plan expiry. Current balance, preferred duration, time before expiry and the daily limit all constrain call length. The India practice day resets at midnight IST; calls crossing that boundary end there and can be restarted. The signed-in owner can go from the plan to the call invitation. Payment checkout and scheduled reminders are separate integrations.

### Sprint 5 checkout

Finish a mentor call, open the personal plan in the same browser and select **Choose a plan or top up**. Prices and minute allowances are placeholders in `server/config/pricing.json`. Orders snapshot the offer in INR paise. A top-up uses the existing plan expiry. A plan purchase preserves a later existing expiry. The daily practice cap still applies.

With both payment keys empty, **Demo payment** simulates success. To exercise the Razorpay sandbox, configure `RAZORPAY_KEY_ID` (test prefix only) and `RAZORPAY_KEY_SECRET`, and enable automatic capture for the test account. Optionally register the `payment.captured` event at `/mentor-api/payment-events` with the matching `RAZORPAY_WEBHOOK_SECRET`. The server verifies the signed checkout result and captured payment, or accepts a signed capture event. Refreshing checkout recovers the order. Paid status, a single credit, and the in-app confirmation are written together in SQLite. See the [Razorpay checkout integration](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps/) and [webhook verification guide](https://razorpay.com/docs/webhooks/validate-test/).

The mentor onboarding listen button plays bundled recordings generated by the WhatsApp worker’s voice API. After changing the question copy or the WhatsApp voice, run `KIKI_API_URL=http://127.0.0.1:3000 python3 scripts/render-mentor-questions.py` against the configured Kiki server, then rebuild the web app. The renderer uses afconvert or ffmpeg. Playback requires no speech synthesis keys.
