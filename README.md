# @minit-games/sdk

Official SDK for building Minit Games HTML5 mini-games. Provides the game lifecycle API, configuration helpers, UI components (feedback text, flying rewards, header bars), and background utilities.

> **Building with an AI assistant?** Claude, ChatGPT, Gemini, Google AI Studio, Lovable, and similar tools can scaffold a complete game for Minit Games — but they reliably miss two things: the game must be **built into a self-contained ZIP** before upload, and a handful of lifecycle calls must be wired correctly. See [Building & uploading your game](#building--uploading-your-game) and [Common mistakes AI assistants make](#common-mistakes-ai-assistants-make). To give your assistant direct access to Minit Games, connect the [Minit MCP server](#building-with-ai-assistants).

## Install

```bash
npm install @minit-games/sdk
```

## Usage

### Core entry point

```ts
import { initializeSDK, getConfigValue, reportResult, loadingDone } from '@minit-games/sdk';

// Bootstrap the SDK at startup. Accepts an optional config for
// background and meta-tag injection (see API overview below).
initializeSDK();

// Read a config value the host passed in as a URL param — the knobs
// you declared in meta.json's `config` (see Game metadata below), which
// is what lets other creators post mods of your game. Returns a string
// (or undefined if the key is missing and no default is supplied) —
// coerce with Number(...) / parseInt(...) for numeric mods.
const difficulty = Number(getConfigValue('difficulty', '2'));

// Signal that assets are loaded and the game is ready to be shown.
// Until this is called, the Minit Games app keeps a loading state on top
// of the WebView — call it as soon as the first interactive frame
// is ready.
loadingDone();

// At game end, report the result. The Minit Games app immediately overlays
// its own result screen on top of the WebView, so the game loses
// focus — do NOT render an in-game "result submitted" confirmation,
// and stop driving updates after this call.
reportResult(1500, { flavorText: '12x combo — then whiffed the finish' });
```

### Game lifecycle

The host (Minit Games app or web player) wraps the game in a controlled lifecycle. Three SDK calls drive it:

- `**initializeSDK(config?)**` — call once at startup to bootstrap the SDK and set up backward-compat shims. Cheap and synchronous. The optional `config` arg can apply a background (`config.background`) and inject meta tags (`config.metaTags: true`). **Leave `metaTags` off if your `index.html` declares its own viewport meta** — it injects an unpinned one that breaks fixed-surface scaling; see [Screen, viewport, and scaling](#screen-viewport-and-scaling).
- `**loadingDone()**` — call once when the game is interactive (assets loaded, first frame ready). Until this fires, the app keeps a loading state on top of the WebView; the player sees the loader, not your game. Calling it more than once is a no-op.
- `**reportResult(result, options?)**` — call once when the game ends. The host immediately overlays its own result screen, takes focus away from the WebView, and prepares to tear it down. **Do not** render any "submitted" confirmation in-game, and stop scheduling animations / audio / network calls after the call.

**No start menu, no replay menu.** A Post is one session: load → play → result. Do **not** add a title screen, "Play" / "Start" button, or tap-to-begin gate — after assets are ready, call `loadingDone()` and drop the player straight into the first interactive frame. When the run ends, call `reportResult(...)` immediately; do **not** show an in-game "Play again" / replay / game-over menu. The host owns what happens next.

The `flavorText` option is a short caption, capped at **64 characters**, rendered beneath the score on the host's result screen, and is also surfaced in the activity feed where friends see this player's results.

Each flavor text should highlight **one interesting statistic or moment from the session** that is **not the score itself** — something that helps another reader picture how the run went: a best combo, a hilarious mistake, a close call, an odd habit, and the like. Track these stats during gameplay and pick the most memorable one at `reportResult` time.


| Good                                    | Avoid                                         |
| --------------------------------------- | --------------------------------------------- |
| `'12x combo — then whiffed the finish'` | `'Great run!'` (generic confirmation)         |
| `'Fell off the edge 4 times'`           | `'Score: 1500'` (repeats the result)          |
| `'Longest streak: 8 matches'`           | `'You won!'` (the host already celebrates)    |
| `'Used undo 7 times'`                   | Restating rank, time, or points already shown |


Do not render flavor text in-game — pass it only via `reportResult`.

### Screen, viewport, and scaling

Minit Games games run **portrait, full-screen, inside a mobile WebView** — no browser chrome, no rotation, no window the player can resize. So author against **one fixed design surface** and scale it to whatever viewport you are handed, rather than writing responsive layout. The house convention is **960 × 1480**.

- Author every position, size, and hitbox in that space. Never derive a gameplay coordinate from `window.innerWidth` / `innerHeight`.
- Hold the whole game in one wrapper element and scale it with a single uniform CSS `transform: scale(...)`. Never compute separate x and y factors — non-uniform scale distorts art and breaks hit-testing.
- Phone aspect ratios run from roughly 0.46 to 0.75, so a surface that fills the screen always crops or letterboxes a little. Cap the crop at about 5% per axis and keep anything that must stay visible inside the central 90%.
- Tap targets must survive the scale-down. 44 CSS px on a narrow phone (~390 px wide) is ~108 px on the 960-wide surface — check the scaled size, not the authored one.

#### The viewport must be pinned at the moment your code reads it

**This is the most common way a Minit Games game ships visibly broken.** If the page scale is not pinned to 1 when your scaling code reads `window.innerWidth`, the renderer is free to zoom out around your 960-wide surface, and `innerWidth` reports roughly the width of your *content* (~980) rather than the width of the *device* (~420). Your scaler multiplies by that, and the game renders about 2.3× too large and clipped — giant HUD, most of the playfield off-screen.

Declare this in `index.html`, and nothing else:

```html
<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />
```

`maximum-scale=1` and `user-scalable=no` are the load-bearing pair — they are what pin the page scale. **The ordinary web viewport meta is not sufficient here:** `width=device-width, initial-scale=1.0` pins nothing, and a game shipping that line renders broken.

**Do not pass `initializeSDK({ metaTags: true })` if you declare your own viewport meta.** `applyMetaTags()` appends a *second* viewport meta containing only `width=device-width, initial-scale=1.0`, and a later viewport meta resets every property it does not restate — so your `maximum-scale` and `user-scalable` are dropped silently, with no error anywhere. Because `initializeSDK()` is the first thing a game calls, that unpinning reliably lands *before* your first scale pass.

```ts
initializeSDK();   // not { metaTags: true }
```

Two things this is *not*, both of which cost real debugging time:

- **It is not about having two viewport metas.** Two are harmless if the viewport is pinned at the moment you read it. What matters is the state at that instant, not which tag came last.
- **It is not a startup race you can re-read your way out of.** Once your transform is computed from a bad number it stays bad. Re-running the scaler later is worth doing (see below) but does not fix this.

##### How to tell

Upload your ZIP and look at the preview image on the Console draft — the bug is visible there, so you do not need a device. And watch a cold launch on a phone: **if the game visibly snaps from one size to another, you have the same bug in its quieter form.** Your scaler happened to re-read after the host adjusted the viewport, so it recovered — but every frame before the snap is wrong, the player sees it on every launch, and the same build renders permanently broken anywhere the viewport is not fixed up for it. A correctly pinned game is right on the first frame and never moves. Note that it only reproduces on a genuinely cold start: force-stop the app between attempts rather than backing out and re-entering.

##### If you genuinely cannot edit `<head>`

Some setups do not give you one — a single-file export from an AI build tool, or an engine that generates its own HTML shell. `metaTags: true` does not solve this for you either; the tag it injects is the unpinned one. Append a pinned meta yourself instead, after `initializeSDK()` and before your scaling code first reads the viewport:

```ts
initializeSDK();

const vp = document.createElement('meta');
vp.setAttribute('name', 'viewport');
vp.setAttribute('content',
  'width=device-width, initial-scale=1, minimum-scale=1, ' +
  'maximum-scale=1, user-scalable=no, viewport-fit=cover');
document.head.appendChild(vp);
```

Prefer the `<head>` version whenever you can. A parser-visible tag is in effect before the first layout, so the surface is correct from the very first frame rather than corrected a moment later.

#### Re-run your scaler when the viewport really does change

Separate concern from pinning, and neither substitutes for the other: pinning stops you entering the wrong state, re-reading gets you out of it if something changes the viewport later. The host does adjust the viewport after your page loads, and orientation changes and soft keyboards move it too. So keep the scaler cheap and idempotent, and call it from more than one place:

```ts
const W = 960, H = 1480, MAX_CROP = 0.05;
const wrapper = document.getElementById('wrapper'); // holds the whole surface

function layout() {
  const vw = window.innerWidth, vh = window.innerHeight;
  if (vw < 1 || vh < 1) return;

  const cover = Math.max(vw / W, vh / H);        // fill, allowing some crop
  const cropX = (W * cover - vw) / (W * cover);
  const cropY = (H * cover - vh) / (H * cover);
  let scale = cover;
  if (cropX > MAX_CROP || cropY > MAX_CROP) {    // too much loss — fit instead
    scale = Math.min(vw / (1 - MAX_CROP) / W, vh / (1 - MAX_CROP) / H);
  }

  wrapper.style.transform = `scale(${scale})`;
  wrapper.style.left = `${(vw - W * scale) / 2}px`;
  wrapper.style.top  = `${(vh - H * scale) / 2}px`;
  wrapper.style.visibility = 'visible';          // hidden in CSS until now
}

window.addEventListener('resize', layout);
window.addEventListener('orientationchange', layout);
window.addEventListener('load', layout);
window.visualViewport?.addEventListener('resize', layout);
new ResizeObserver(layout).observe(document.documentElement);
layout();
```

Give the wrapper `visibility: hidden` in CSS and let `layout()` reveal it, so the player never sees an unscaled first frame. The `ResizeObserver` is the most reliable of these because it fires after layout has settled — but it only tracks the viewport if the root element is sized, so keep `html, body { width: 100%; height: 100% }`.

Keep the CSS that sizes the wrapper — `width`, `height`, `position`, `transform-origin` — in an inline `<style>` in `<head>` rather than in a stylesheet your bundler injects. Bundlers commonly emit that stylesheet after your script; if it ever arrives late, the wrapper has no size and no origin, so the offsets you write do nothing and the scale pivots about the wrong point. `@font-face` and cosmetics are safe in the bundled stylesheet.

### UI entry point

```ts
import { showPositiveFeedback, createHeaderBar, spawnRewards } from '@minit-games/sdk/ui';

// Feedback pop-up — fire on every moment with clear emotional weight
showPositiveFeedback('Combo x3!');  // scoring, combos, bonuses, level ups
showNegativeFeedback('Life Lost');  // mistakes, penalties, lives lost, time up
showNeutralFeedback('x2 Speed');    // modifiers, streak resets, neutral milestones
// Keep labels short. A label that fits on one line renders at the full punchy
// size; a longer one wraps inside 85% of the viewport width and the font shrinks
// toward a two-line target. The shrink stops at half size for readability, so
// prose-length text still wraps past two lines rather than becoming unreadable.

// Header bar — positioning and alignment only (no custom styling by default).
// Pass the scaled 960 × 1480 wrapper so the bar scales with the game.
const header = createHeaderBar({ container: wrapper });
const turns = header.addPanel({ label: 'Turns', value: 10 });           // left (default)
const score = header.addPanel({ label: 'Score', value: 0, align: 'right' });

// When the player earns points at a world position, fly rewards to the panel —
// one icon per point, not one icon per scoring event.
// +1: a single flyToPanel call. +N (N > 1): spawnRewards clusters large payouts.
score.flyToPanel({
    start: { x: 200, y: 400 },
    onArrive: () => score.setValue(Number(score.getValue()) + 1, { animate: true })
});

spawnRewards(12, {
    start: { x: 200, y: 400 },
    target: score.getPosition(),
    container: wrapper,
    onAllArrive: () => score.setValue(Number(score.getValue()) + 12, { animate: true })
});
```

#### Feedback conventions

Feedback pops should fire on **every moment with clear emotional weight** — by default, unless the creator asks otherwise. The flash is non-blocking (floats over gameplay, auto-dismisses in ~1 s), so it never interrupts input.


| Moment                                             | Variant              | Example text                                 |
| -------------------------------------------------- | -------------------- | -------------------------------------------- |
| Score / combo / collect bonus / clear level / win  | **positive** (green) | `"Combo x3!"`, `"+50"`, `"Level Up!"`        |
| Modifier active / streak reset / non-fatal warning | **neutral** (orange) | `"x2 Speed"`, `"Streak Lost"`, `"10s Left!"` |
| Life lost / mistake / penalty / time-up / fail     | **negative** (red)   | `"Life Lost"`, `"Wrong!"`, `"Time Up!"`      |


**Rules:**

- Fire feedback at the moment the event happens — not delayed, not bundled.
- Never silently subtract health, lives, or score. Always pair the change with a negative flash.
- Do **not** fire on every micro-action (each tile flip, each frame of movement) — only on moments the player will feel.
- Keep text short and punchy: one to three words. No punctuation needed except `!` for emphasis.

#### Input conventions

Minit Games games run on **mobile phones**. Touch is the primary input: every action must work by touch.

- **All interaction must work with `pointerdown` / `pointerup` / `pointermove`** (or the equivalent touch events). Pointer events fire for both touch and mouse, so they work in desktop browsers during development too.
- **Never rely on mouse-only events:** `mouseover`, `mouseenter`, `mouseleave`, `contextmenu`, scroll wheel (`wheel`). These do not fire on touch screens.
- **No hover states.** CSS `:hover` styles are ignored on touch — do not use them for anything functional (revealing buttons, showing tooltips, triggering state changes). Visual-only polish that degrades gracefully is acceptable, but gameplay must never depend on hover.
- **Keyboard is an extra, never a requirement.** Arrow keys, spacebar, and keyboard shortcuts do not exist on mobile, so every action wired to `keydown` / `keyup` also needs a touch equivalent. Keyboard controls on top of touch are fine, for example for desktop play.
- **Tap targets must be large enough to hit with a finger** — aim for at least 44×44 CSS px. Tiny interactive areas that are easy to click with a cursor become unreachable on touch.
- **Drag / swipe must use pointer capture.** Call `element.setPointerCapture(e.pointerId)` on `pointerdown` so the gesture keeps tracking even when the finger slides off the element.

The header bar is the standard HUD across Posts. Treat it as **layout only**:

- **Position the bar** with `createHeaderBar({ y, padding })` — distance from the top and side inset.
- **Pass `container: wrapper`** when the game scales a fixed design surface (see [Screen, viewport, and scaling](#screen-viewport-and-scaling)) — `y`, `padding`, and sizes are then surface pixels and the bar scales with the game. Without `container` the bar is fixed to the viewport: values you pass are CSS pixels, and the defaults shrink with the viewport width as if laid out on a 960-px-wide surface.
- **Place panels** with `align: 'left'` (default) or `align: 'right'`. Put **Score on the right**; secondary stats (turns, moves, lives) on the left unless the creator says otherwise.
- Use `**layout: 'even'`** when panels should be spread evenly across the bar instead of grouped left/right.
- **Do not customize size or colors** — omit `style`, `defaultStyle`, `labelSize`, `valueSize`, and color fields unless the creator explicitly asks for a different look. The SDK ships fixed Lato styling.
- **Do not use emojis** in panels — use plain-text `label`s (e.g. `'Score'`, `'Turns'`), not the `icon` field. The same applies to flying rewards: omit `visual` for the default orange circle unless the creator requests something else.
- **Fly one reward per point earned.** When an in-world event awards points, currency, lives, or similar, spawn **one flying icon per unit** — not a single icon per event regardless of payout size. For a **+1** gain, call `flyToPanel` once. For **+N** with N > 1, call `spawnRewards(N, { start, target: panel.getPosition(), onAllArrive: ... })` and bump the panel value in `onAllArrive`. When N is large, `spawnRewards` clusters into fewer, larger icons (e.g. bundles representing 5, 25, 125 points) so the HUD still reads clearly without hundreds of circles. Skip the fly animation only when there is no meaningful source position (e.g. passive time bonus) or when instant feedback is clearly better.

## Building & uploading your game

Minit Games games are uploaded to the [Creator Console](https://minit.studio) as a **self-contained, pre-built ZIP**. Chat-based AI assistants (Claude, ChatGPT, Gemini, Google AI Studio, and others) can scaffold a complete game, but their output is almost always raw source — it needs a build step before it can be uploaded.

### What a Minit Games-ready ZIP looks like

- `index.html` at the **root** of the ZIP (the built entry point) — not inside a `dist/` subfolder
- All JS, CSS, and assets bundled alongside it — **including fonts** (see [Fonts and assets](#fonts-and-assets))
- **No** `src/` folder
- **No** `vite.config.`* or similar build config files
- **No** `package.json` at the root

If the Creator Console rejects your upload — for example because it detects a `src/` folder or a `vite.config.`* file — the project has not been built yet. Build it first, then zip the **contents** of the output folder.

### The build prompt

Once your game works in the AI's preview or chat environment, send it this message:

```
The game is ready. Please run `npm run build` and give me a ZIP whose root is the contents of the `dist/` folder — `index.html` should be at the top of the ZIP, not inside a `dist/` subfolder.
```

The AI will run the build and hand you a ZIP of the compiled output. That ZIP is what you upload at [minit.studio](https://minit.studio). If the upload is rejected with a message about unexpected files or folder structure, double-check the ZIP was made from `dist/` and not the project root.

### Google AI Studio (Build Mode)

Google AI Studio's **Build Mode** is a popular way to prototype games for Minit Games. By default it exports the project's **source files** rather than a built bundle — so the default export button produces a ZIP the Creator Console will reject. Two ways around it:

- **Ask the AI to build for you** — send the build prompt above in the Build Mode chat; AI Studio runs `npm run build` and gives you a ZIP of `dist/`.
- **Build locally** — download the source export, then in the project folder run `npm install` followed by `npm run build`, and zip the **contents** of the `dist/` folder.

## Game metadata (`meta.json`)

Every Minit Games game should ship with a `meta.json` file **at the root of the uploaded ZIP** (next to `index.html`). The Creator Console parses it on upload to pre-fill the new-Game draft form — title, controls, logic, and description are all read from this file. AI assistants should create and maintain `meta.json` when a new game is started and keep it updated whenever the game concept changes.

Declare the values a Post can tune — for example `level`, `seed`, `difficulty`, `background` — in [`config`](#config), and read them in the game with `getConfigValue(key, fallback)`. Each Post sets its own values, and declaring config is what unlocks Mods.

### Format

```json
{
  "title": "Fruit Drop 🍉🗡️",
  "controls": "- **Swipe** to slice fruit\n- **Avoid** bombs — they end the run",
  "logic": "- Slice fruit flying up from the bottom\n- **Combo** multiple fruit for bonus points",
  "description": "## What's This? 🎮\n\nA juicy swipe-and-slice arcade game...",
  "config": [
    { "key": "difficulty", "valueType": "number", "value": 2, "min": 1, "max": 3 },
    { "key": "seed", "valueType": "number", "value": 42 },
    { "key": "background", "valueType": "color", "value": "#1a1a2e" }
  ]
}
```

### Fields

All fields below — including `config` (see next section) — are technically optional, but ship `config` whenever the game has anything worth tuning. Missing or empty fields are simply skipped during pre-fill. If `title` is absent, the console falls back to the ZIP filename.

| Field | Description |
| --- | --- |
| `title` | The game's display title. Max 50 characters. Format: `<Game name> <two thematically matching emojis>` — e.g. `"Fruit Drop 🍉🗡️"`. Over-limit text is silently truncated by the platform rather than rejected, so the upload still succeeds. |
| `controls` | How the player controls the game. Markdown. 2–4 bullets covering inputs and their effects. The schema sets `maxLength: 2500`, an upper bound only; see the shared budget below. |
| `logic` | The game's core rules and loop. Markdown. 2–4 bullets covering the core mechanic, scoring, and end condition. The schema sets `maxLength: 2500`, an upper bound only; see the shared budget below. |
| `description` | Free-form Markdown body describing the game — what it feels like, scoring breakdown, tips, creator corner. The schema sets `maxLength: 2500`, an upper bound only; see the shared budget below. |
| `resultSorting` | How results are ranked — `"highestScore"` (default), `"lowestScore"`, `"fastestTime"`, or `"slowestTime"`. See below. |
| `schemaVersion` | String or number. A forward-compatibility hook for future `meta.json` shape changes — nothing validates or branches on it today, so most builds simply omit it. |
| `config` | Array of tunable values the game exposes. See [`config`](#config). |
| `license` | SPDX identifier for the bundle's content, or `"proprietary"`. See [Licensing](#licensing). |
| `credits` | Freeform player-facing credit line for third-party assets. The `meta.json` path has no `maxLength` and is genuinely uncapped; only the Creator Console's Credits editor caps input at 2500 characters. The editor rejects a longer value; it is not truncated. See [Licensing](#licensing). |
| `sourceUrl` | URL of the original asset/library source. Must start with `http://` or `https://`. |

Unrecognised top-level keys are ignored, so extras like `$schema` are safe to leave in the file.

`description` (the body), `logic`, and `controls` share **one combined 2500-character budget**. When their total exceeds it, the platform silently truncates the body first, then `logic`, then `controls`; it does not reject the upload. JSON Schema cannot express that cross-field sum, so each field's `maxLength: 2500` is only an upper bound. A bundle can pass schema validation and still be trimmed, while a third-party validator can reject a single field over 2500 even though the platform would accept and trim it.

### `resultSorting`

Which result wins, and therefore how the leaderboard is ordered. It sets Scoring when an upload creates a Game revision:

| Value | Meaning |
| --- | --- |
| `"highestScore"` | Highest score wins — the default on the Game's first upload when `resultSorting` is absent or invalid; later revision-creating uploads keep the previous revision's Scoring. |
| `"lowestScore"` | Lowest score wins (golf-style). |
| `"fastestTime"` | Fastest run wins — the reported number is treated as a time **in seconds**, not points. |
| `"slowestTime"` | Slowest run wins — likewise a time in seconds. |

**Time results are seconds, not milliseconds.** With either `*Time` option, pass `reportResult(elapsedMs / 1000)` — a plain number of seconds, fractions allowed (`42.5`). The platform displays whole seconds (`42s`, `1m 23s`) and ranks on the exact value; `reportResult(42500)` would render as `11h 48m 20s`.

`resultSorting` is applied on the first upload and whenever an upload creates a new revision after the current revision has been published; if it is omitted from a later revision-minting upload, the previous revision's Scoring carries forward. An upload that replaces the current unpublished draft ignores it, preserving the Studio setting. In Studio, the creator can change Scoring on any unpublished revision, while a published revision is locked. Draft Posts follow the new revision's Scoring; published or scheduled Posts retain the revision and Scoring they were posted with. It does not change what your game passes to `reportResult(...)` — you always report a single number, and this is how the platform ranks and labels it. An unrecognised value is dropped silently and treated as absent: on the first upload it falls back to `"highestScore"`; on a later revision-creating upload the previous revision's Scoring carries forward. The rest of `meta.json` stays intact.

### `config`

An optional array of config value definitions the game exposes to creators. Missing is simply skipped; if present but malformed, `config` is skipped and the rest of `meta.json` still prefills. On upload, it prefills the **Game's** config definitions (not per-post values).

#### What config values are, and what they're for

A config value is a named, typed knob your game reads at runtime via [`getConfigValue()`](#core-entry-point) — a starting score, a difficulty preset, a theme color, an enemy speed. You declare the full set once here; the value each player actually gets is decided per post.

Why expose them:

- **Mods** — other creators post their own variation of your game (same build, different values) without touching your code. A game with no declared `config` has nothing to vary, so the console renders the "Allow Mods" toggle disabled.
- **Your own variants** — post the same build several times with different values (easy / hard, seasonal palette) instead of rebuilding and re-uploading.

How a value gets from `meta.json` into the running game:

1. You declare it in `meta.json` and upload the ZIP → the console stores it as a **Game** config definition.
2. Each post of that Game stores only the values it overrides; unset keys keep the declared default.
3. At play time the host appends **every** resolved key to the game URL as a query param — on the app and on the web player alike.
4. Your game reads it with `getConfigValue('key', 'fallback')`.

Practical notes:

- **Values always arrive as strings.** `"10"`, `"true"`, `"#f15a24"` — coerce with `Number(...)` / `=== 'true'` before use. See [Common mistakes](#common-mistakes-ai-assistants-make).
- **Still pass a default.** Every declared key is injected at play time, but a default keeps local dev and direct-URL testing working.
- **Test locally by appending the param yourself** — `index.html?difficulty=3&seed=7`.
- **Pick knobs that change how the game feels**, and keep it to a handful. Bound them (`min`/`max`, `minLength`/`maxLength`, or `range`) so a mod can't produce an unplayable game, and set `"moddable": false` on anything other creators shouldn't touch.
- `userData` is a reserved key and is never readable through `getConfigValue()` — see [Persistent user data](#persistent-user-data).
- **The full walkthrough is in the Creator Docs** — [The meta.json file](https://minit.studio/docs/declaring-config-values).

```ts
// meta.json declares difficulty, seed, and background as in the Format example above
const difficulty = Number(getConfigValue('difficulty', '2'));
const seed = Number(getConfigValue('seed', '42'));
const background = getConfigValue('background', '#1a1a2e');
const hardMode = getConfigValue('hardMode', 'false') === 'true';
```

#### Entry format

Max **25** entries. Each entry:

| Key | Required? | Description |
| --- | --- | --- |
| `key` | Yes | Non-empty string, compared after trimming surrounding whitespace. Must be unique across entries. |
| `valueType` | Yes | One of `string`, `number`, `boolean`, `color`. |
| `value` | At least one of `value` / `defaultValue` | The default value. Either the native JSON type or its string form works — `10` and `"10"`, `false` and `"false"` all normalize the same way. A boolean's string form must be exactly `"true"` or `"false"` (`"TRUE"` / `"1"` do not normalize), and a number's must parse to a finite number. A `string` value must actually be a string, and a `color` must be a hex string (`#RRGGBB` or `#RRGGBBAA`, case-insensitive). Sticking to strings everywhere is the safe habit, since that is what the game reads back at runtime. |
| `defaultValue` | — | Alias for `value`. If both are present, `value` wins. |
| `description` | No | Max 100 characters. An over-long description is dropped silently — the entry (and the rest of `config`) is still accepted. |
| `range` | No | Discrete allow-list of values, each matching `valueType`, displayed as a dropdown. `value` must be one of them. Mutually exclusive with the bound pairs below. |
| `min` / `max` | No | Inclusive value bounds for `number` entries — integers or floats, written as JSON numbers (not strings, unlike `value`). `min` must be ≤ `max`. |
| `step` | No | Positive UI step hint for `number` entries, written as a JSON number. It does not require `value` to be on the step grid. Mutually exclusive with `range`. |
| `minLength` / `maxLength` | No | Inclusive length bounds for `string` entries, written as non-negative JSON integers. `minLength` must be ≤ `maxLength`. |
| `moddable` | No | `true` = other creators may change this value in their mods, `false` = locked to your declared value, omitted = unmarked (treated as open, for back-compat). Locks only apply to other creators — you always have full access to your own game's values. |

Use `range` for a discrete set of allowed choices (a dropdown), or bounds for a continuous span. `min`, `max`, and `step` apply only to `valueType: "number"`; `minLength` and `maxLength` apply only to `valueType: "string"`. `step` is mutually exclusive with `range`. `boolean` and `color` configs accept neither kind of bound.

Anything the rules above reject — a duplicate key, a `range` alongside a bound, a `min` on a `string`, a `value` outside its own `range`, a 26th entry — invalidates the **whole** `config` block, not just the offending entry. Like any other malformed `config`, it is skipped at upload while the rest of `meta.json` still prefills.

Bounds are enforced before a config value reaches the game. They do not change the runtime contract: `getConfigValue` still returns the already-resolved value as a string (or `undefined`).

```json
{
  "config": [
    { "key": "startScore", "valueType": "number", "value": "10", "min": 0, "max": 100, "moddable": true },
    { "key": "gravity", "valueType": "number", "value": "9.81", "min": 0.5, "max": 20.5 },
    { "key": "playerName", "valueType": "string", "value": "Tester", "minLength": 2, "maxLength": 20 },
    { "key": "hardMode", "valueType": "boolean", "value": "false", "moddable": false },
    { "key": "themeColor", "valueType": "color", "value": "#f15a24" },
    { "key": "mode", "valueType": "string", "value": "normal", "range": ["easy", "normal", "hard"] }
  ]
}
```

### Licensing

`license` declares the license of the **game/bundle as a whole** — it is never a declaration about an individual embedded asset. Bundling a font under the SIL Open Font License, for example, does not make the bundle's `license` value `OFL`; that's a per-asset detail for `THIRD-PARTY-NOTICES.txt` (below), not this field. If your game bundle includes third-party assets or libraries — sprites, music, SFX, fonts, code — declare where they came from. Three optional top-level fields cover it:

| Field | Description |
| --- | --- |
| `license` | An [SPDX identifier](https://spdx.org/licenses/) for the bundle's overall license, or `"proprietary"` if it's all your own. |
| `credits` | A freeform credit line shown to players (app burger menu, web game details). In `meta.json` it has no length cap; the Creator Console's Credits editor caps input at 2500 characters. |
| `sourceUrl` | Where the original asset or library came from. Must start with `http://` or `https://`. |

**Leaving `license` out is not a null/unknown state.** Per the Minit Games Terms of Service, an absent `license` resolves authoritatively to `"proprietary"` — the creator's own content, all rights reserved, with a non-exclusive, royalty-free, worldwide license granted to Minit Games to host and serve it. Absent and explicit `"proprietary"` now mean the same thing; declare an SPDX identifier only when it's the license you're actually granting for the bundle **as a whole** — not because the bundle happens to include third-party content under one (that detail belongs in `THIRD-PARTY-NOTICES.txt`, per above).

#### What each license allows

| License | Hosting | Modding | Notice |
| --- | :-: | :-: | --- |
| `CC0-1.0`, `Unlicense` | Yes | Yes | Not required |
| `MIT`, `BSD-2-Clause`, `BSD-3-Clause`, `Zlib`, `ISC` | Yes | Yes | Required |
| `Apache-2.0` | Yes | Yes | Required, plus reproduce any NOTICE file and mark modified files |
| `CC-BY-4.0` | Yes | Yes | Required, changes must be indicated |
| `CC-BY-SA-4.0` | Yes | Flagged | Required; derivatives inherit ShareAlike |
| `CC-BY-ND-4.0` | Yes | No | Required; modding forced off |
| `CC-BY-NC-4.0`, `CC-BY-NC-SA-4.0`, `CC-BY-NC-ND-4.0` | **No** | No | Rejected — the platform runs ads and a creator fund |
| `GPL-2.0`, `GPL-2.0-only`, `GPL-2.0-or-later`, `GPL-3.0`, `GPL-3.0-only`, `GPL-3.0-or-later` | **No** | No | Rejected — app-store distribution conflicts |
| `AGPL-3.0`, `AGPL-3.0-only`, `AGPL-3.0-or-later` | **No** | No | Rejected — network use triggers source disclosure |
| `"proprietary"` (also the default when `license` is absent) | Yes | Yes | Your own content |

A license in the **No** hosting rows fails the upload. SPDX deprecated the bare `GPL-2.0`/`GPL-3.0`/`AGPL-3.0` ids in favor of an explicit `-only`/`-or-later` suffix; the deprecated bare spelling and the current suffixed spelling are recognized and rejected identically here, so hosting outcome doesn't depend on which one you declare. That doesn't make `-only` and `-or-later` interchangeable, though — they grant different license scopes. Pick the suffix matching your actual license grant for new metadata; the bare deprecated ids are only for legacy metadata that already used them.

**The identifier is matched exactly, against this table only.** Anything else is accepted and ungated too — that covers a typo, but also a legitimate SPDX identifier the table doesn't carry, such as `MPL-2.0`. Unlike the deliberate `proprietary` default above, this is a data-quality miss, not a chosen resolution. Use the exact spelling from the table.

#### `THIRD-PARTY-NOTICES.txt`

A license marked *Required* in the Notice column needs a `THIRD-PARTY-NOTICES.txt` file at the **ZIP root**, next to `index.html` and `meta.json`. Uploading without one is not blocked — the [Creator Console](https://minit.studio) warns and lets you proceed, so add the file before publishing.

`credits` does not substitute for it, and it does not substitute for `credits` — they satisfy different obligations. The file is the durable legal record that travels with the bundle; `credits` is the player-facing acknowledgment, which can be summarized or never opened.

One entry per third-party asset or library:

```text
THIRD-PARTY NOTICES
This bundle includes third-party material listed below. Each item is
governed by its own license, reproduced or referenced here as required.

--------------------------------------------------------------------------
Component:  PixelOrb Audio & Sprite Pack v2
Source:     https://example.com/assets/pixelorb
Author:     Orb Interactive Ltd.
License:    MIT

<full license text, or a pointer to where it is reproduced>
--------------------------------------------------------------------------
```

```json
{
  "license": "CC-BY-4.0",
  "credits": "Music: \"Neon Drift\" by Orb Interactive (CC-BY-4.0)",
  "sourceUrl": "https://example.com/assets/pixelorb"
}
```

### JSON Schema

A machine-readable JSON Schema (draft 2020-12) for the whole file ships in this repo at [`schemas/meta.schema.json`](./schemas/meta.schema.json). Point your editor at it to get completion and inline validation while authoring `meta.json`:

```json
{
  "$schema": "https://raw.githubusercontent.com/Minit-Games/minit-sdk/master/schemas/meta.schema.json",
  "title": "Fruit Drop 🍉🗡️"
}
```

The `$schema` key is ignored by the Creator Console's parser, so it is safe to leave in the uploaded file.

The schema encodes every rule described above — the per-type `value` shapes, the type restrictions on each bound pair, and the mutually-exclusive `range`/bounds rule — plus the top-level fields. Some rules it cannot express, which the console still enforces: `key` uniqueness, `value` having to be a member of `range`, `min ≤ max` / `minLength ≤ maxLength`, and the combined 2500-character budget across `description`, `logic`, and `controls`.

### ZIP placement

`meta.json` must sit at the **top level of the ZIP**, not nested inside any folder within the archive — it must be next to `index.html`. The console reads it directly from the ZIP's top level when processing the upload.

### Example

```json
{
  "title": "Fruit Drop 🍉🗡️",
  "controls": "- **Swipe** across the screen to slice fruit\n- **Avoid** the bombs — they end the run",
  "logic": "- Slice fruit as they fly up from the bottom\n- **Combo** multiple fruit in one swipe for bonus points\n- A single **bomb** hit ends the round — keep your swipes clean",
  "description": "## What's This? 🎮\n\nA juicy swipe-and-slice arcade game — chop fruit out of the air, dodge bombs, and rack up combos! 🍉🗡️\n\n## Scoring ⭐\n\n- **+1** per fruit sliced 🍓\n- **Combo multiplier** for multi-fruit swipes 🔥\n- Bombs end the run instantly 💣\n\n## Tips 💡\n\n- Long, sweeping swipes catch more fruit in one go ✂️\n- Watch the corners — bombs love to sneak in 👀\n- Coconuts are heavy — they need a stronger swipe 🥥\n\n## Creator Corner 🎨\n\n- Enjoy the game? Leave a cheer so we make more like this! 🎉\n- Game Version: 1"
}
```

---

## Building with AI assistants

Connect your AI assistant to the **Minit MCP server** so it can read the platform requirements and SDK docs, scaffold and validate a game, and upload and publish it to your account:

```
https://mcp.minit.games/mcp
```

- Add it as a **remote HTTP MCP server** in any MCP-capable tool (Claude Desktop, Claude Code, Cursor, and others). The URL must include the `/mcp` path.
- No API key: the first connection opens a browser sign-in with your Minit creator account.
- Setup steps and the full tool list: [Minit MCP Server](https://minit.studio/docs/using-minit-mcp) in the Creator Docs.

---

## Common mistakes AI assistants make

When an AI assistant integrates `@minit-games/sdk` for you, double-check these — they're the things assistants most often get wrong, and they all tie back to the [game lifecycle](#game-lifecycle):

- **Create and maintain `meta.json` at the ZIP root.** When starting a new game, create a `meta.json` with `title`, `controls`, `logic`, and `description` fields, plus a `config` array declaring the values a Post can tune (read them with `getConfigValue(key, fallback)`), following the [Game metadata](#game-metadata-metajson) format. Place it at the root of the uploaded ZIP alongside `index.html` — the Creator Console reads it from the ZIP root to pre-fill the draft. Update it whenever the game concept changes (new mechanic, scoring change, controls update).
- **Touch-first input — no mouse-specific events.** Games run on mobile phones; every action must work by touch. Use `pointerdown` / `pointerup` / `pointermove` for all interaction. Remove any `mouseover`, `mouseenter`, `wheel` (scroll), or `:hover`-dependent logic the AI added — these do not fire on touch screens. Tap targets must be at least 44×44 px. Drag / swipe gestures must call `element.setPointerCapture(e.pointerId)` on `pointerdown`. Keyboard controls are fine as an extra (for example for desktop play), never as the only way to do something.
- **No in-game "result submitted" UI.** After `reportResult(...)`, the Minit Games app overlays its own result screen and the game loses focus — any check-mark, toast, or "submitted" banner the AI added will never be seen. Ask it to remove them.
- **No start menu or replay menu.** The game should begin straight into gameplay (no title screen, "Play" button, or tap-to-begin), and end with `reportResult(...)` — not an in-game "Play again" or game-over menu. The host handles restart and the result screen.
- **Fire feedback on every emotionally significant moment.** Score gain, combo, life lost, penalty, time-up, level clear — each needs a matching `showPositiveFeedback` / `showNegativeFeedback` / `showNeutralFeedback` call. The flash is non-blocking and auto-dismisses; omitting it makes the game feel unresponsive. Never silently subtract health or lives.
- **Call `loadingDone()` as soon as the first interactive frame is ready.** Until it fires, the app keeps a loading state on top of the WebView and the player is stuck on the loader. Do not wire it to a "Start" button — call it when gameplay is ready to begin.
- **Coerce config values — they come back as strings (or `undefined`).** `getConfigValue('startScore') + 5` yields the string `'05'`, not `15`, and a missing key returns `undefined`. Wrap with `Number(...)` / `parseInt(...)` and supply a default for numeric mods.
- **`flavorText` is rendered by the host, not in-game.** It is capped at 64 characters and appears beneath the score on the result screen and in the activity feed — use it for a session stat or moment, never for confirmation copy, and never render it inside the game.
- **One flying reward per point, not per event.** When a scoring action awards multiple points, spawn one icon per point via `spawnRewards(pointsEarned, ...)` — do not fly a single icon and jump the score by 10. Cluster large payouts into denominations like 5 / 25 / 125 automatically through `spawnRewards`.
- **Ask for motion access on `pointerup` or `click`, never `pointerdown`.** Assistants wire `requestDeviceMotionPermission()` into the same `pointerdown` handler as the rest of the input. iOS only prompts when the finger lifts, so there the request is rejected without a prompt and the helper resolves `"denied"` — tilt works on Android and silently never on iOS. Keep touch controls as a fallback. See [Device motion](#device-motion).
- **No `<link>` tags to Google Fonts.** AIs commonly add `<link rel="stylesheet" href="https://fonts.googleapis.com/...">` for styling. Those requests are blocked at runtime — the game runs sandboxed with no external network access. Bundle woff2 files and reference them with relative-path `@font-face` rules instead (see [Fonts and assets](#fonts-and-assets)). The SDK's own UI fonts — Lato and Bowlby One SC — are already inlined and need no action.
- **An unpinned viewport meta, or `metaTags: true` on top of your own.** Both make the game render roughly 2.3× too large and clipped, because the page scale is not pinned when the scaling code reads `window.innerWidth`. Check two things: that `index.html` declares `maximum-scale=1, user-scalable=no` (the ordinary `width=device-width, initial-scale=1.0` line pins nothing and is not sufficient), and that the AI has not added `metaTags: true` alongside it — `applyMetaTags()` appends a second, unpinned viewport meta before your first scale pass. The tell is the preview image on the Console draft, or a game that visibly snaps size on a cold launch. See [Screen, viewport, and scaling](#screen-viewport-and-scaling).

## API overview

### `@minit-games/sdk` (core)


| Export                           | Description                                                                                                                                     |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `initializeSDK(config?)`         | Initialize the SDK; sets up background and backward-compat shims                                                                                |
| `loadingDone()`                  | Signal to the app that the game is ready to be shown                                                                                            |
| `reportResult(result, options?)` | Submit the final game result as a number or string; anything else is ignored with a warning. Optional `flavorText` (64-character cap) is for a session stat/moment, not the score, shown on the host result screen and activity feed |
| `track(key, properties?)`        | Record a gameplay event for analytics; invalid calls and events over the per-play budget warn and drop, never throw (see [Event tracking](#event-tracking)) |
| `getUserData()`                  | Read the player's persistent userData string (see [Persistent user data](#persistent-user-data))                                                |
| `getConfigValue(key, default?)`  | Read one config value the host injected as a URL param — a string, or `undefined` if the key is missing and no `default` is supplied (see [`config`](#config)). `default` may also be a `() => string` factory, evaluated lazily only when the key is missing |
| `registerAudioContext(context)`   | Opt in an `AudioContext` to auto-suspend when the browser tab hides and auto-resume when it shows (only if this listener suspended it)       |
| `registerAudioElement(element)`  | Opt in an `<audio>`/`<video>` element to auto-pause when the browser tab hides and auto-resume when it shows (only if this listener paused it) |
| `isViewable()`                    | Whether the game is currently viewable (feed item active + focused + app foreground); outside the host, mirrors `document.visibilityState === "visible"` instead (see [Viewability](#viewability)) |
| `onViewableChange(fn)`            | Subscribe to viewability changes; returns an unsubscribe function. Prefer this over the audio-visibility registry for pause/resume logic (see [Viewability](#viewability)) |
| `getMotionQuality()`              | Resolved effects quality: `"full"` or `"reduced"` (see [Device-adaptive effects](#device-adaptive-effects))                                              |
| `prefersReducedMotion()`          | Whether the player enabled the OS reduced-motion accessibility setting (see [Device-adaptive effects](#device-adaptive-effects))                            |
| `getDeviceTier()`                 | Raw RAM tier: `"low"`, `"medium"`, `"high"`, or `"unknown"` (see [Device-adaptive effects](#device-adaptive-effects))                                |
| `requestDeviceMotionPermission()` | Request access to device motion and orientation sensors; resolves to `"granted"`, `"denied"`, or `"unsupported"` (see [Device motion](#device-motion)) |
| `getConfig()`                    | Get all URL-param config values as a plain object                                                                                               |
| `seededRandom()`                 | Deterministic random number (seeded from `?seed=` param)                                                                                        |
| `patchSeed(seed)`                | Override the random seed at runtime                                                                                                             |
| `addBackground(options?)`        | Apply a styled background to the game container                                                                                                 |
| `applyMetaTags()`                | Inject charset + viewport meta tags. **Only for games that cannot write to `<head>`** — the viewport meta it injects does not pin the page scale, and appending it over one your page already declares breaks fixed-surface scaling (see [Screen, viewport, and scaling](#screen-viewport-and-scaling)) |
| `getEnvironment()`                | Current runtime environment: `"app"` (mobile host), `"web"` (web host), or `"testing"` (no host — e.g. running the game standalone outside Minit Games) |
| `isApp()`                         | Shorthand for `getEnvironment() === "app"`                                                                                                      |
| `isTestEnvironment()`             | Shorthand for `getEnvironment() === "testing"`                                                                                                  |
| `callApiFunction(callback, testMessage)` | SDK-internal helper (exported, but leans internal): outside a host, logs `testMessage` instead of calling `callback` — used by `reportResult`/`loadingDone` so host-only calls no-op with a console message during local testing |


#### Legacy aliases

For backward compatibility with games written against earlier versions, the old `Drop`-prefixed names are exported as aliases: `reportDropResult`, `getDropConfigValue`, `getDropConfig`, `initializeDropSDK`, `addDropBackground`, `applyDropMetaTags`, `getDropEnvironment`, and the types `DropBackground`/`DropResultOptions`/`DropEnvironment`.

## Persistent user data

Each player has a single string slot stored per creator — shared across all of your games. The host (app) owns serialisation and transport; `getUserData()` returns the stored value as a plain `string | undefined`, unchanged (no JSON parse, no normalization). Use it to persist save data, settings, high scores, or any other per-player state (encode multiple values into a single string if needed).

### Reading

```ts
import { getUserData } from '@minit-games/sdk';

const savedState = getUserData();  // string | undefined
```

- Returns `undefined` when no value is stored for this player or when running outside the host app.
- Returns `""` when the stored value is the empty string — distinct from `undefined`.

### Local userData testing

During `npm run dev`, you can seed `getUserData` via a URL param — no app host required:

```
?userData=tutorialPlayed%3Dtrue
```

`getUserData()` will return `'tutorialPlayed=true'`. The [dev tools panel](#dev-tools-panel)'s User data tab edits this param for you.

URL-param values apply only when the host provides no userData value. Any host-provided string (including `""`) wins over the URL param — URL params are a local-dev convenience only.

> `userData` is a reserved URL-param key. It is stripped from `getConfig()` and `getConfigValue()`, so `getConfigValue('userData')` always returns `undefined` (or its default). Read userData exclusively via `getUserData()`.

### Writing

Pass a string as `userData` in `reportResult`:

```ts
import { reportResult } from '@minit-games/sdk';

// Persist a plain string
reportResult(score, { userData: 'tutorialDone' });

// Encode multiple values into one string
const state = JSON.stringify({ level: 3, highScore: 1500 });
reportResult(score, { userData: state });
```

Omitting `userData` (or not passing `options`) leaves the stored value unchanged. An empty string `""` is a valid value and will overwrite any previously stored data.

Always read and write userData through `getUserData()` and `reportResult()` — the SDK handles the host format for you.

### Limits

- **1 KB (1024 UTF-8 bytes)** maximum. Writes that exceed this limit are silently discarded with a successful response, and the existing value is left unchanged.

Before forwarding a result, the SDK logs a `console.warn` when `flavorText` exceeds its 64-character cap or `userData` exceeds its 1024-UTF-8-byte cap. These are warnings, not errors: the SDK forwards both values unchanged, leaving truncation of `flavorText` and discarding of over-limit `userData` to the platform.

## Event tracking

Call `track(key, properties?)` to record gameplay moments for your Game's analytics:

```ts
import { track } from '@minit-games/sdk';

track('level.start');
track('level.complete', { level: 3, perfect: true, boss: 'slime' });
```

`track()` never throws. Any call after `reportResult()` is dropped (`after_result`). An invalid call, or an event that does not fit the budget, is dropped whole and logs `[Minit] track dropped: <reason>` via `console.warn`, at most once per reason per play. On a host the SDK forwards every call made before `reportResult()` unchanged and the host validates, warns and counts; outside a host (`isTestEnvironment()`) the SDK does the same itself.

- **Key:** any non-empty string (`invalid_key`). Keys starting with `minit.` are reserved for the platform (`reserved_key`).
- **Properties:** optional plain object with non-empty names. Values are a boolean, a finite number, or a string — no `null`, `NaN`, `Infinity`, nested objects, or arrays (`invalid_props`).
- **Dropped calls:** the per-reason counts of `invalid_key`, `reserved_key`, `invalid_props` and `budget` drops are recorded as the built-in `minit.dropped` event, at most once per play, directly before `minit.result` and only when something was dropped. On a host, a play without a result records it when the session ends. `after_result` drops are never counted.
- **Budget — the only limit:** 3 KB (3072 UTF-8 bytes) of events per play, which is about 50–75 events with 1–2 properties. Each event counts as the UTF-8 size of its stored line `[key, props, t]`. An event that does not fit the remaining budget is dropped (`budget`); a smaller later event can still fit. The budget starts over on every load and replay. There is no rate or count limit, and the platform's own `minit.*` events do not count. Outside a host (`isTestEnvironment()`) the SDK enforces the budget itself, so a Game that exceeds it shows the warning during local testing.

## Dev tools panel

Outside a host (`isTestEnvironment()`), the first `track()`, `loadingDone()` or `reportResult()` call adds an orange, draggable Minit launcher that opens the dev tools panel (`Ctrl+M` toggles it). It never renders on a host. Tabs:

- **Config:** the config values the Game read (injected, default or missing); edit one, reset to defaults, or toggle the first-time-user flag (`?hasPlayedGame`), each followed by a reload.
- **Tracking:** every tracked and dropped event with its time, and the budget used (`used / 3072 bytes`). Built-in events (`minit.loading_done`; `minit.dropped` with per-reason drop counts; `minit.result` with `result`, `stars` and `flavorText` when set) show in orange with a Minit icon. Hover or focus a row for its properties, size or drop reason.
- **Result:** the last `reportResult()` with its stars, flavor text and play duration. Dev mode has no other players, so it always shows 3 stars.
- **User data:** edit the `?userData` value, then Copy, Export, Clear or Apply & reload. A green notice shows when `reportResult()` updated it, a red one when it exceeds 1024 bytes.
- **Suggestions:** an integration checklist (SDK detected, `loadingDone()`, `reportResult()`, tutorial, no external requests, `meta.json` config); the tab shows ✓ when all pass.
- **Settings:** open the panel on the Result tab when a result arrives; close it on replay.

While the panel is open, **Replay** reloads the game; **Replay with new user data** appears when a result reports a `userData` different from the loaded one and reloads with it.

## Viewability

Use `isViewable()` / `onViewableChange(fn)` to pause timers, music, or animation
when the game is covered — swiped away in a feed, backgrounded, or covered by an
overlay (e.g. an info screen) — and resume when it becomes visible again.

```ts
import { onViewableChange } from '@minit-games/sdk';

let paused = false;

// Subscribe once at startup.
onViewableChange((viewable) => {
  if (viewable) {
    resumeGameLoop();
  } else {
    pauseGameLoop(); // e.g. the player opened an info screen that covers the game
  }
  paused = !viewable;
});
```

- `true` means the feed item is active, focused, and the app is in the
  foreground; `false` means it's been swiped away, backgrounded, or covered.
- `onViewableChange` fires only on an **actual value change** — no repeat
  delivery for the same value, and registering the same function twice is a
  no-op (not a second subscription).
- Both functions work outside the host too, mirroring
  `document.visibilityState` / `visibilitychange` — safe to call
  unconditionally, including during local `npm run dev`.
- `initializeSDK()`'s existing visibility-audio registry
  (`registerAudioContext`/`registerAudioElement`) is a separate, still-supported
  mechanism for auto-suspending registered `AudioContext`s/media elements on tab
  visibility. Prefer `onViewableChange` for your own game-logic pause/resume
  going forward.

## Device-adaptive effects

Use `getMotionQuality()`, `prefersReducedMotion()`, and `getDeviceTier()` to reduce expensive or distracting effects on low-end devices, conserve battery, and respect the player's accessibility setting.

```ts
import { getDeviceTier, getMotionQuality, prefersReducedMotion } from '@minit-games/sdk';

const particleCount = getDeviceTier() === 'low' ? 20 : 100;
const useReducedEffects = getMotionQuality() === 'reduced';
const screenShakeEnabled = !prefersReducedMotion();
```

- `getMotionQuality()` is the host's resolved `"full"` / `"reduced"` verdict. Use it as the default switch for effects quality. Outside the app or on older app builds, it returns `"reduced"` when the browser prefers reduced motion and `"full"` otherwise.
- `prefersReducedMotion()` reports the OS accessibility flag separately, so accessibility-sensitive effects such as screen shake can be disabled even when the resolved motion quality is `"full"`. Outside the app, it follows `prefers-reduced-motion`.
- `getDeviceTier()` exposes the raw RAM tier: up to 3 GiB is `"low"`, up to 6 GiB is `"medium"`, and more is `"high"`; unreadable or unavailable capability data returns `"unknown"`.
- The app's default motion-quality setting is `"full"`, so a low-tier device can still report full motion quality unless the player enabled reduced motion. Use `getDeviceTier()` when you need finer performance tuning.
- Test without an app host by adding `?motionQuality=full|reduced`, `?deviceTier=low|medium|high|unknown`, or `?reducedMotion=1|true|0|false` to the Game URL. These overrides take precedence over host values; invalid values are ignored.

## Device motion

Tilt controls work in the Minit Games app on iOS and Android. `requestDeviceMotionPermission()` asks for access to the motion and orientation sensors and resolves to `"granted"`, `"denied"`, or `"unsupported"`. It never rejects.

**Call it from a `click`, `pointerup`, or `touchend` handler — never from `pointerdown` or `touchstart`.** iOS only shows the permission prompt during a user activation, and a finger touching down is not one; only lifting it is. Called from `pointerdown`, the request is rejected on iOS without a prompt and the helper resolves `"denied"` immediately. Android never prompts, so a game that asks on `pointerdown` works on Android and fails silently on iOS. Call the helper synchronously in the handler — no `await` before it.

**`"granted"` does not guarantee that events arrive.** Desktop browsers resolve `"granted"` with no sensor behind it, and a device can still deliver nothing. Switch to tilt only once a real `deviceorientation` event arrives, and fall back to touch if none comes within a couple of seconds.

**Always keep a non-tilt control.** Players can decline the prompt, and `"denied"` and `"unsupported"` need the same fallback as a sensor that never reports. Keep touch steering live the whole time, and tell the player which control they got.

```ts
import { requestDeviceMotionPermission } from '@minit-games/sdk';

let tilt = { x: 0, y: 0 };     // added to touch steering, never a replacement
let tiltActive = false;        // true once the sensor has reported
let neutralBeta: number | null = null;

function onOrientation(e: DeviceOrientationEvent) {
  if (e.beta === null || e.gamma === null) return;
  tiltActive = true;           // a real reading: tilt works on this device
  neutralBeta ??= e.beta;      // the angle the phone is held at counts as level
  tilt = { x: e.gamma / 25, y: (e.beta - neutralBeta) / 25 };
}

// pointerup, not pointerdown: iOS only prompts when the finger lifts.
canvas.addEventListener('pointerup', async () => {
  const permission = await requestDeviceMotionPermission();
  if (permission !== 'granted') return;   // stay on touch controls

  window.addEventListener('deviceorientation', onOrientation);
  setTimeout(() => {
    if (!tiltActive) window.removeEventListener('deviceorientation', onOrientation);
  }, 2500);
}, { once: true });
```

`beta` is an absolute angle: a phone held comfortably upright reads 40–90°, not 0. Measure tilt from a neutral angle (the first reading, or a recenter step) or the game drifts in one direction at rest. Touch input stays live alongside `tilt`; `tiltActive` only tells you which control to show the player.

The game does not need a start screen for this: begin straight into play with touch controls, and request motion access on the player's first tap.

- `"unsupported"`: `DeviceMotionEvent` does not exist in this browser.
- `"denied"`: the player declined, or the request was rejected or threw — including when it was not called during a user activation.
- `"granted"`: the browser allows listening. On Android and desktop, this is returned without a prompt.
- Test tilt on a real phone through a preview link; a desktop browser has no sensor. iOS Safari remembers a denial until the page reloads.

---

### `@minit-games/sdk/ui`


| Export                                     | Description                                                                                                                                                                  |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shouldShowTutorial()`                     | Decide whether to run the first-play tutorial: `?tutorial=1/0` force-overrides, otherwise the host's returning-player flag hides it, else shows it. Call before creating any tutorial overlay |
| `createTutorialOverlay(opts?)`             | Create a DOM overlay hosting the tutorial primitives (pointing finger, highlight ring, swipe trail, modal pill) — `{ container?, width?, height?, zIndex? }`, no PIXI required |
| `showFeedback(text, variant?, duration?)`  | Show a temporary feedback pop-up (`"positive"`, `"neutral"`, `"negative"`)                                                                                                   |
| `showPositiveFeedback(text, duration?)`    | Convenience wrapper — green variant                                                                                                                                          |
| `showNeutralFeedback(text, duration?)`     | Convenience wrapper — orange variant                                                                                                                                         |
| `showNegativeFeedback(text, duration?)`    | Convenience wrapper — red variant                                                                                                                                            |
| `preloadFeedbackFont()`                    | Preload the feedback font to avoid flash                                                                                                                                     |
| `spawnReward(options)`                     | Lower-level single-icon fly animation — prefer `panel.flyToPanel()` for +1 gains                                                                                             |
| `spawnRewards(count, options, staggerMs?)` | Multi-point payout: spawns one icon per point, clustering into larger denominations (5 / 25 / 125 …) when `count` > 5                                                        |
| `createHeaderBar(config?)`                 | Standard HUD bar — position with `y`/`padding`, place panels with `align`; pair with `flyToPanel` for score/resources; see [Header bar conventions](#header-bar-conventions) |
| `getHeaderBar()`                           | Get the current header bar instance                                                                                                                                          |


## Fonts and assets

### Game assets must be self-contained

Minit Games games run sandboxed — the game WebView has no external network access at runtime. All assets (images, audio, fonts, etc.) must ship inside the game ZIP. Any `<link>` to `fonts.googleapis.com` or any other external URL will fail silently when the game plays inside the app.

If your build does reference Google Fonts links, the Minit Games publish pipeline will attempt to inline the font data automatically at publish time. This is a best-effort safety net — do not rely on it. The correct approach is to bundle font files (woff2) inside your project and reference them with relative-path `@font-face` rules:

```css
@font-face {
    font-family: 'MyFont';
    src: url('./fonts/myfont.woff2') format('woff2');
    font-weight: 400;
}
```

After building, confirm that the font file appears in `dist/` alongside `index.html`.

### SDK UI fonts are built in

The SDK's own UI components (header panel, feedback text) bundle their fonts as base64-inlined woff2 — no network requests are made and they work fully offline. The bundled families are:


| Module                                                         | Font          | Weight   |
| -------------------------------------------------------------- | ------------- | -------- |
| `@minit-games/sdk/ui` — `createHeaderBar`                      | Lato          | 400, 700 |
| `@minit-games/sdk/ui` — `showFeedback` / `preloadFeedbackFont` | Bowlby One SC | 400      |


Both families are latin subset. Their SIL OFL license texts ship in the `[licenses/](./licenses/)` directory (included in the npm package).

#### Bundle-size impact

The font data is tree-shaken per module — games pay only for what they import:


| Component                                                  | Adds to bundle                   |
| ---------------------------------------------------------- | -------------------------------- |
| `createHeaderBar` (Lato 400 + 700)                         | ~~37 KB base64 (~~27.5 KB woff2) |
| `showFeedback` / `preloadFeedbackFont` (Bowlby One SC 400) | ~~26 KB base64 (~~19.4 KB woff2) |
| Neither                                                    | 0 KB                             |


Games that use neither `createHeaderBar` nor any feedback function pay no overhead. This per-module elimination applies when the game is built with a tree-shaking bundler (Vite, Rollup, esbuild, webpack); unbundled ESM consumers load whatever modules they import.

The dev tools panel (dev mode only, outside the Minit app) also uses Lato. It is loaded with a dynamic `import()`, so bundlers split it into a separate chunk that hosted games never load.

## License

MIT — see [LICENSE](./LICENSE).
