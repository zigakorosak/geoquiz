# Geography Quiz — Design Document

## Goal

A browser game for guessing geographical items: given some fact about a
place (its name, its location, later its capital, flag, etc.), guess
another fact about it. The player picks a **question mode** (what's shown)
and an **answer mode** (what they must supply) independently, and any
compatible pair can be mixed and matched — e.g. "show the country name →
click it on the map" or "highlight a country on the map → type its name".

The whole system is data-driven: new facts (attributes), new answer
widgets, and new datasets (a different map/region, or a non-map topic) are
meant to be addable without touching the wizard, engine, or game-screen code.

## Tech stack

- Vanilla JavaScript (ES modules), no UI framework.
- [Vite](https://vite.dev/) for dev server + build.
- [d3-geo](https://d3js.org/d3-geo) + [topojson-client](https://github.com/topojson/topojson-client) to project and render the world map as SVG.
- [d3-zoom](https://d3js.org/d3-zoom) + [d3-selection](https://d3js.org/d3-selection) for scroll-wheel/pinch/drag zoom on the map.
- [d3-delaunay](https://d3js.org/d3-delaunay) to build assist hit-area hulls and split overlapping ones along their Voronoi boundary (see "Map" below).
- No backend — fully static, data fetched from `public/data/*.json` at runtime.

npm was not preinstalled on the dev machine; it's now installed system-wide (Arch `npm` package).

## Architecture

The core idea: **attributes** describe quizzable facts, **datasets**
describe collections of items, and a generic **engine** + **game screen**
drive rounds by looking up widgets by kind. No module hardcodes "name" or
"location" outside of `attributes.js` itself.

```
src/
  core/
    attributes.js   — attribute registry (the data-driven core)
    datasets.js      — dataset registry (items + map topology + which attributes apply)
    subjects.js       — "what to quiz about" roadmap list (only countries built so far)
    regions.js          — region filter registry, two-level tree (region/subregion predicates)
    sovereignty.js        — All / All Sovereign filter (the `independent` field)
    settings.js             — persistent app-wide preferences (localStorage)
    engine.js                 — QuizSession: generic round/scoring logic
  map/
    WorldMap.js                 — reusable SVG map (topojson -> paths), highlight/click/feedback API
  ui/
    screenKit.js                  — shared full-screen "pick one of these" component
    home.js                         — main hub: Games / Map / Settings
    gameWizard.js                     — the Games flow's sequence of choice screens
    mapExplore.js                      — free-explore map screen
    settingsScreen.js                   — settings screen
    game.js                               — round loop: renders prompt + answer widgets, scores, shows summary
    prompts.js                             — prompt widget registry, keyed by attribute.promptKind
    inputs.js                               — answer-input widget registry, keyed by one of attribute.answerKinds
  main.js                                     — app bootstrap (top-level screen router)
  style.css
public/
  data/
    countries.json          — quiz items (generated, see below)
    world-50m.json           — topojson world map (generated, see below)
scripts/
  generate-data.mjs           — regenerates public/data/*.json from upstream npm packages
```

### Navigation (`main.js`, `ui/home.js`, `ui/gameWizard.js`)

`main.js` is a minimal top-level router with four destinations: `home`,
the games wizard, map explore, and settings. Each destination is just a
function call (`renderX(container, ...callbacks)`); there's no URL
routing or history API, since the whole app is one page and "navigation"
just means replacing `#app`'s contents.

The **games wizard** (`ui/gameWizard.js`) is a sequence of full-screen
choices, each rendered via the shared `renderChoiceScreen` (`ui/
screenKit.js`): subject → question type → answer type (→ *how* to answer,
if that attribute has more than one `answerKinds` entry → *how many
options*, if multiple choice was picked, or *region vs. capital*, if
"Drop a pin" was **and** the subject deals in capitals at all — see "Pin
drop" below) → region (→ a sub-region screen
if the region has children, e.g. Africa → North/Southern Africa) →
sovereignty → the game itself. Back-navigation is continuation-passing,
not a history stack: every step function takes a `goBack` closure, and
when it advances to the next step it constructs a *new* `goBack` that
just re-renders itself with the same accumulated config — so going back
never loses earlier choices, and the chain naturally unwinds all the way
to `onExit` (home) from the first step. Nothing about this pattern is
specific to games — `screenKit.js` and the same continuation style would
work for any future multi-step flow.

Subject is asked *first*, specifically so every later step can be scoped
to it: question/answer type read `resolveAttributes(meta.attributeKeys)`
(the chosen subject's dataset, not the global attribute registry), so a
subject with a narrower or different attribute set just sees fewer/
different options there — no reconciliation step needed, no risk of
picking a question/answer combination the subject doesn't actually
support. With only one subject (countries) built so far this doesn't
change what's shown, but the scoping is real and already wired up for
when a second one exists.

A region step's options can be a **branch** (`children`, not directly
selectable — Africa, America) or a **leaf** (`match`, directly
selectable — Europe, Asia, Oceania, World). Picking a branch shows a
second region screen for just its children; picking a leaf skips straight
to the sovereignty step. Whether the region/sovereignty steps show at all
is gated per-subject by the chosen dataset's `supportsRegionFilter` /
`supportsSovereigntyFilter` flags (same pattern as attribute-scoping
above) — a subject without geographic data would skip both and go
straight from subject to the game.

`goToRegionOrSkip` — reached right after answer type (and, for multiple
choice, option count) is settled — is where the dataset's *items* get
loaded (`loadItems`), *not* the wizard's last step: every region and
sovereignty option shows the player how many items it'd actually leave
them with (`"All (236)"`, `"Europe (54)"`, …), and that needs the real
loaded item list, not just the dataset's static `datasetMeta` flags.
Deliberately items only: `datasets.js` caches and fetches items and
topology *separately*, because they have very different weights and very
different consumers — the items file is small (~100KB for countries) and
these counting steps need it early, while the map topology is the heavy
part (~750KB for the 50m world, 88% of the total payload) and nothing
renders a map until the game screen itself. So the wizard never requests
the big file at all; it starts downloading on `startGame`'s own Loading
screen, right before gameplay. `regionCount()` computes a leaf region's
count as `loadedItems.filter(region.match).length`, a branch's as the
union of its children's own matches, and returns `null` (no count shown)
for an option that switches to a *different* dataset entirely rather than
filtering the current one (the Caribbean region's "US States" sibling) —
there's no shared count to show against items from a different dataset.
The sovereignty step's counts are scoped one step further, to
`regionItems` (post-region, pre-sovereignty) rather than the whole loaded
set, so switching *which* sovereignty option looks selected never changes
what region you're counting within. `startGame` (the wizard's actual last
step) awaits the full `loadDataset` — the items half comes straight from
cache, so this costs exactly the one topology fetch — and is *still* the
only place `loadSettings` (the persisted zoom preference) gets read,
since that's a display-time concern for the game screen, not something
any wizard step needs to know about. (Both caches hold promises, so
concurrent callers share one in-flight fetch, and a failed fetch is
evicted so backing out and retrying re-attempts instead of replaying the
cached rejection.)

A subject without any region/sovereignty filtering at all (US states)
skips this load entirely and goes straight from answer type to the game,
same as before — nothing to show a count against, so nothing to load
early for.

### Attributes (`core/attributes.js`)

Each attribute entry describes one quizzable fact about an item:

| field | meaning |
|---|---|
| `key` | field name on the item |
| `label` | shown in the wizard |
| `canBePrompt` / `canBeAnswer` | which roles this attribute can play |
| `promptKind` | which widget in `prompts.js` renders it as a question |
| `answerKinds` | which widget(s) in `inputs.js` can collect/check it as an answer |
| `getValue(item)` | raw value used for comparison |
| `checkAnswer(guess, item)` | correctness check |
| `formatAnswer(item)` | human-readable value for feedback |

Eight attributes: `name`, `capital`, `currency`, `language` and `region` (all text
prompt; answerable by typed-guess, with accent/case/punctuation-
insensitive matching, *or* multiple choice — `answerKinds: ["text-guess",
"multiple-choice"]`); `location` (map-highlight prompt / map-click *or*
map-pin answer — `answerKinds: ["map-click", "map-pin"]`, see "Map"/
"Widget registries" below); and `flag`/`emblem` (image prompt —
`promptKind: "image"` — answerable only by `"picture-choice"`, an
image-grid analog of multiple choice, see "Widget registries" below —
there's no sensible way to *type* a flag, so text-guess/multiple-choice
aren't offered). **Adding a new attribute** means adding one entry here —
reusing an existing `promptKind`/`answerKinds` if an existing widget is
enough (as `currency`/`region` did, reusing `text`/`text-guess`+
`multiple-choice` wholesale — a plain string, no new UI needed at all),
or registering a new widget kind in `prompts.js`/`inputs.js` if not (as
`flag`/`emblem` did, adding `"image"`/`"picture-choice"`). The wizard,
engine, and game screen need no changes either way.

`language` is a list per item (every official language, from
world-countries, a few names normalized in generate-data.mjs). Its value
is the whole list joined ("French, German, Italian, Romansh"), which is
what a prompt or a multiple-choice option shows; a typed answer counts if
it names any one of them (or an alias, `LANGUAGE_ALIASES`). Its optional
`typeableValues(item)` gives text-guess one suggestion per language, and
multiple choice drops any distractor its own `checkAnswer` would accept
(France's "French" as an option for Switzerland). The Languages subject
pairs it with `name` and `location`.

`flag`/`emblem` both check correctness by *item identity*
(`checkAnswer: (guessId, item) => guessId === item.id`), not by their
value (a URL string) — like `location`, not like `name`/`capital`/
`currency`/`region` — since what's actually being asked is "which country
is this", regardless of which fact (shape, flag, emblem) was used to ask
it. `picture-choice` (inputs.js) reports the *option the player picked*,
not its picture's URL, for exactly this reason.

**`region` and the picture-choice attributes don't pair.** A question
attribute's value doesn't have to identify one specific item for *every*
answer to make sense of it — only for whichever answer it's actually
paired with. `region` only has 6 values across 237 countries (Africa
alone covers 58), so it can't identify a specific country — "Europe, pick
its flag" has no well-defined correct picture, and neither does "Europe,
pick its emblem." But "Europe, name a country here" (typed or multiple
choice) and "Europe, click it on the map" (see `map-region-click` below)
are both fine, coarser questions that were never claiming to identify one
country in the first place — same value, different expectation from the
answer. The first attempt at fixing this made `region` itself
`canBePrompt: false`, which overcorrected: it removed the broken pairing
by removing every pairing, name/typed included, that never had a
problem. The actual fix is `gameWizard.js`'s `answerAttributesFor`
excluding specifically `flag`/`emblem` as answers to a `region` question
(`INCOMPATIBLE_ANSWER_PAIRS`, a small set of `"question:answer"` string
pairs) — narrower than a per-attribute flag, since the incompatibility is
about the *pairing*, not either attribute alone.

**`map-region-click`** (`region`'s third `answerKind`, alongside
text-guess/multiple-choice) is `location`'s `map-click` widget with a
coarser *checker*, not a different picker: same real per-country click
targets, same select-then-reclick-to-confirm interaction, but the guess
reported is the clicked country's own `region` (via `attr.getValue` on
the clicked item, looked up from `dataset.items`) instead of its id — so
clicking *any* country in the right continent counts, not only the
round's own specific one, and `region`'s existing `checkAnswer` (a plain
string comparison, same as text-guess/multiple-choice already use) needs
no changes to handle it. The reveal reuses `WorldMap.markResult(guessId,
correctId)`'s existing id-equality coloring with a choice of arguments
that makes it do the right thing for a *region* match instead of an
*item* match: `markResult(clickedId, clickedId)` when correct marks only
what was actually clicked, in the correct color (equal ids → no "wrong"
mark fires); `markResult(clickedId, item.id)` when wrong marks the click
red *and* additionally reveals the round's own specific target country in
green — one concrete example of what would have counted, not the only
one, which the feedback text says explicitly (a single highlighted
country can't visually represent "any of Europe's 52" by itself).

**`region` can only be asked inside a World game.** The region *filters*
(`core/regions.js`) narrow the playable set by matching the exact same
`item.region`/`item.subregion` fields `region`'s own `checkAnswer`
compares against — so filtering to, say, Europe and then asking `region`
as the answer makes the quiz self-defeating: virtually every playable
country already carries `region: "Europe"` (bar a couple of named
cultural exceptions — see "Regions" below), so nearly any guess reads
back as correct, with no per-guess check able to tell a wrong
region-filtered guess apart from a right one (verified directly: a
Europe-filtered Flags→Region game scored 15/15 random map clicks
"correct"). Not a scoring bug — `checkAnswer` stays a plain strict
comparison — the filter and the attribute were just two views of the same
field. Fixed in `gameWizard.js`'s `goToRegionOrSkip`: whenever `region` is
this round's question *or* answer attribute, the "Choose a map" step is
skipped entirely and World is forced, the same "this step doesn't apply
here" pattern already used for datasets with no region filter at all
(`regionAttrInPlay`). `region` paired with anything else (`name`,
`flag`/`emblem`/`currency` as the question) is unaffected and still
offers the full region picker.

Not every item necessarily has a value for every attribute — a few
countries have no recorded capital (Macau, Heard Island and
McDonald Islands), and District of Columbia has no state capital of its
own (a federal district, not a state). `gameWizard.js`'s `isAskable(item,
questionAttr, answerAttr)` filters these out of the actual playable item
set (and the region/sovereignty step counts) rather than attributes.js or
the engine needing to special-case a missing value — see "Navigation"
above.

`answerKinds` is a list because one attribute can support more than one
*way* to answer with it. The wizard shows a picker between them only when
there's more than one (see "Navigation" above); with just one, it's used
automatically and no extra screen appears. `game.js` receives the
specific kind the wizard resolved to as `answerKind` (falling back to
`answerAttr.answerKinds[0]` if that's ever omitted) — it's not read off
the attribute directly, since the attribute alone no longer determines a
single kind.

### Datasets (`core/datasets.js`) and Subjects (`core/subjects.js`)

A dataset pairs a list of items with a map topology and declares which
attribute keys apply to it (`attributeKeys`), plus capability flags
(`supportsRegionFilter`, `supportsSovereigntyFilter`) the wizard uses to
decide which steps to show, and an optional `projection` key (see "Map"
below) for topologies that aren't world-scale lon/lat. Two datasets exist:
`countries` (235 UN-recognized-ish countries with map shapes at 50m
resolution, plus 3 opt-in extra territories — see "Data" below) and
`us-states` (51 US states + DC, `supportsRegionFilter`/
`supportsSovereigntyFilter` both false — see below for why it's reached
differently from every other dataset).

`subjects.js` is one level above this — the wizard's "what to quiz about"
list, deliberately broader than `datasetMeta`: it includes subjects with
no dataset built yet (Flags, Emblems, Currencies, Cities), listed disabled
with a "Coming soon" hint so the wizard communicates the roadmap. Only
`available: true` entries reference a real `datasetKey` into
`datasetMeta`; picking one is what triggers `loadDataset` at the end of
the wizard. `us-states` deliberately has **no** entry in `subjects.js` —
it's not picked from the subject step at all, only reached via the region
step (see "Regions" below), so it never shows up there.

Countries and Capitals both point at `datasetKey: "countries"` — the same
data fetch, since every item already carries a name, a location, *and* a
capital — but each subject also carries its own `attributeKeys`
(`["name", "location"]` / `["capital", "location"]`), which
`gameWizard.js`'s `promptAttributesFor`/`answerAttributesFor` prefer over
the dataset's own (broader) `attributeKeys` when scoping the question/
answer steps. This is what makes them read as two distinct games rather
than one that bundles every fact together, without needing a second
dataset or fetch. Since the override lives on the *subject* rather than
being baked into the dataset, picking "US States" (which swaps
`datasetKey` but keeps the rest of the subject object intact — see
"Regions" below) carries whichever subject's attribute scoping was
already chosen straight into US states too, as long as its own items
actually have that attribute (state capitals are hand-curated directly in
`generate-us-states-data.mjs`, since `us-atlas` carries no attribute data
beyond id/name the way `world-countries` does for the countries dataset).

### Regions (`core/regions.js`)

A separate small registry from attributes: a two-level tree over
`region`/`subregion` (the UN geoscheme fields `world-countries`
provides). A **leaf** entry (`{ key, label, match(item) }`) is directly
selectable in the wizard's region step — Europe, Asia, Oceania, World. A
**branch** entry (`{ key, label, children }`) isn't itself selectable;
picking it shows a second screen listing its children instead. Two
branches exist: Africa (North / Southern Africa, split on the UN's own
"Northern Africa" subregion vs. everything else) and America (North /
South / Caribbean / **US States** — Central America folds into North
America at the traditional Panama/Colombia boundary, so the first three
are a 3-way split of world-countries' 4 Americas subregions, not 1:1 with
them). `getRegion(key)` searches both levels and falls back to `"world"`.

A leaf can optionally carry `fitExclude` (a `Set` of item names) — Europe's
only user so far, currently `{"Russia", "France", "Norway", "Spain",
"Netherlands", "Portugal"}`. This narrows *only* the map's initial framing
(`game.js` derives a `focusIds` from it, threaded through to
`WorldMap`'s `focusIds` — see "Map" below), not the region's own
`match`/membership: every excluded country is still fully in Europe's
item count, still rendered, still clickable/playable, exactly as if
`fitExclude` didn't exist. Without it, fitting the initial view to
Europe's whole bbox would zoom out to cover whichever member's own
topology shape reaches furthest — Russia's eastern extent, but also a
repeating pattern of countries whose single topology shape bundles a
far-flung overseas territory in with the mainland: France (French Guiana,
Réunion, ... spanning nearly the full range of longitude and into the
southern hemisphere), Norway (Svalbard, ~9° further north than its own
mainland), Spain (the Canary Islands, ~8° south of the mainland), the
Netherlands (Aruba/Curaçao/Sint Maarten in the Caribbean — by far the
single biggest outlier of the six, ~56° of longitude and ~20° of latitude
from the mainland), and Portugal (Madeira and the Azores, ~600km further
west than the mainland's own westernmost point, and south of it too) —
nothing like the "standard map of Europe" framing a player expects on
landing. With all six excluded, the *remaining* members' own natural
extremes land almost exactly on that standard framing with no further
hand-picked bounding box needed — verified directly (jsdom, 800×500
viewport) by projecting Cyprus (anchors the south), Georgia (east),
Iceland (west), and Finland (north, nowhere near Svalbard) and confirming
each lands at or just inside the viewport's own edges, while every
excluded country's own mainland capital (Madrid, Lisbon, Amsterdam, ...)
still projects comfortably in view. Fit scale (a rough proxy for "how
zoomed in"), measured incrementally as each was added: 184 (nothing
excluded) → 291 (+ Russia) → 442 (+ France) → 476 (+ Norway) → 476 (+
Spain, no further change at that point — France/Norway/Russia alone
already defined a tighter box, but Spain was kept since it costs nothing
when it isn't the binding constraint) → 734 (+ Netherlands) → 848 (+
Portugal). `fitExclude` lets the *starting* zoom/pan look normal while
leaving what the region actually contains untouched (reachable by
panning, same as always).

Asia has the same problem for the same reason and the same fix, just with
one member instead of six: Russia (via `ASIA_BONUS`, above) is native
`region: "Europe"` in world-countries' own data but spans the antimeridian
(lon -180 to 179.88 — the topology's full width) regardless of which
region offers it. `fitExclude: new Set(["Russia"])` is Asia's whole list;
measured directly, excluding it alone takes the fit scale from 1.25x world
scale to 2.91x, and the resulting frame's own natural anchors (Kazakhstan
north, Indonesia south, Japan east, Türkiye west) needed no further
exclusions the way Europe's did.

America's fourth child, `us-states`, is a different *kind* of entry: it
has `datasetKey: "us-states"` instead of `match` — it isn't a filter over
the countries dataset at all, it switches the whole game to a different
one. `gameWizard.js`'s sub-region step checks for this specifically (see
"Navigation" above): picking it swaps `config.subject`/`meta` to the
`us-states` dataset and re-enters the normal region/sovereignty skip
chain, which then auto-skips both (that dataset declares neither
supported) straight into the game. This is why "US States" sits inside America's *region* step (a sibling
of North America, South America, and Caribbean, not nested inside any of
them) rather than being its own top-level Subject: that's the placement
asked for, and the existing skip-chain machinery already handled "this
dataset needs fewer steps than usual" cleanly, so reusing it here needed
no new plumbing.

A couple of countries get an explicit override rather than following
their raw `subregion`: Trinidad and Tobago and Grenada are UN-classified
as "Caribbean" (so `region`/`subregion` alone would put them in the
Caribbean bucket), but both sit on or just off the South American
continental shelf and are commonly grouped there instead — named
explicitly in a `SOUTH_AMERICA_OVERRIDES` set, excluded from both North
America and Caribbean, checked to keep all three Americas buckets
mutually exclusive and together covering every Americas country.

Every pair of leaves/branches partitions its items with **one deliberate
exception**, per explicit user direction: Georgia, Türkiye, Cyprus, and
Russia are Europe-only for the purposes of Europe's own membership (world-
countries files Georgia/Türkiye under `region: "Asia"`; overridden by name
in `EUROPE_ONLY`, added to Europe's `match`, and excluded from Asia's own
— Cyprus/Russia need no override, they're natively `region: "Europe"`
already), but all four are *also* offered when the player picks Asia
(`ASIA_BONUS`, a second name set added to Asia's `match` on top of its own
`region === "Asia"` minus the two just excluded). So Europe never sees
these four twice and always counts them; Asia counts everyone functionally
Asian *and* these four as an explicit bonus, without actually claiming
them as Asia's own. This is the only overlap anywhere in the region tree;
Africa's and America's splits are still checked disjoint. The asymmetry
(Europe gets ownership, Asia gets a bonus, not the reverse) came from
walking through a specific target-count table with the user rather than
being inferable from the countries alone — worth re-reading `LOG.md` if
this ever needs adjusting, since the reasoning isn't obvious from the code
alone.

### Sovereignty (`core/sovereignty.js`)

A second, independent wizard step (gated by the dataset's own
`supportsSovereigntyFilter` flag) controls whether non-sovereign items are
included at all: `"All"` (no filter) vs. `"All Sovereign"`
(`item.independent === true`). This reuses the `independent` field
`world-countries` already provides rather than introducing a separate
flag, and it's a more principled replacement for what used to be an ad
hoc "extra territories" toggle keyed off a hand-set `isExtraTerritory`
flag: `independent` is `false` for ordinary dependent territories (Puerto
Rico, Bermuda, Hong Kong, ...) *and* for Somaliland/Northern Cyprus, and
`null` for Kosovo's contested status — so "All Sovereign" excludes all of
them in one principled filter instead of two overlapping concepts. (The
data generator still tags the three hand-curated entries with
`isExtraTerritory: true`, but purely as provenance metadata now — nothing
in the app reads it for filtering.) 237 items total (Antarctica is excluded outright by the generator — not a country, no government or real flag; its map shape stays, muted and unplayable), 193 of them
`independent === true` — close to the commonly-cited ~195 sovereign
states, a reasonable sanity check that the field means what it's expected
to.

Region and sovereignty are **not** simply chained together into one
filtered list, and that distinction matters: the wizard computes
`regionItems` (region match only) separately from the final `dataset.items`
(region match *and* the sovereignty filter). `game.js` uses `regionItems`
for the map's initial framing (`focusIds`, below) and `dataset.items` for
both the quiz pool and the map's playable gate (`playableIds`, below). A
sovereignty-excluded member of the chosen region (Kosovo/Somaliland/
Northern Cyprus under "All Sovereign") therefore still counts toward
where the view opens, exactly as it still renders — just muted and
unclickable, rather than silently dropping out of the framing it visually
belongs to.

### Engine (`core/engine.js`)

`QuizSession` is generic: given a dataset, a question attribute, and an
answer attribute, it shuffles a round pool, tracks score/history, and
exposes `currentItem` / `submitAnswer(guess)` / `advance()`. It has no
knowledge of maps, text inputs, or countries specifically. `roundCount`
defaults to `dataset.items.length` — a game always covers every item in
whatever's currently in play (after region/sovereignty filtering), never
an arbitrary fixed number — though the constructor still
accepts an explicit smaller `roundCount` if something ever wants a
shorter game.

### Map (`map/WorldMap.js`)

A reusable SVG map: takes any topojson topology + object key, projects it,
and renders one `<path>` per feature. Exposes `highlight(id)` (prompt
display), `select(id)` (provisional pick, before confirming),
`setClickable(enabled, onClick)`, and `markResult(guessId, correctId)`
for right/wrong feedback — each a distinct CSS class so "this is the
question subject", "this is what you're about to submit", and "this is
what you actually submitted" never look the same. Not specific to the
`countries` dataset — the `us-states` dataset reuses it with only one
extra piece of config (below).

Which projection to use is per-dataset (`dataset.projection`, a string
key resolved against a small `PROJECTIONS` map so `datasets.js` itself
never has to import d3): `"naturalEarth1"` (the default) expects raw
lon/lat input and is right for anything world-scale, like `countries`.
`"identity"` is a pass-through for topologies that arrive *already*
projected — `us-states`' topology is pre-built by `us-atlas` using Albers
USA (Alaska and Hawaii relocated into their conventional insets, which a
generic world projection has no notion of), so rendering it just needs
`fitSize` to scale those existing flat coordinates to the viewport, not
project them a second time.

The US states data specifically comes from `us-atlas`'s pre-projected
`states-albers-10m.json` (51 features — the 50 states + DC) rather than
its raw `states-10m.json` (56 features, since that one also includes
Puerto Rico, Guam, and other territories scattered across the whole
Pacific/Caribbean — out of range for what Albers USA's fixed three-conic
multiplex is built to project, and not what "US States" means here
anyway). See `scripts/generate-us-states-data.mjs`.

**Infinite horizontal scroll.** Any lon/lat-projected view — a continent
crop and a region-scoped game included, not just an unrestricted World one
— wraps infinitely left/right (`this.wrapEnabled`, checked once at
construction, is `false` only for the pre-projected `"identity"`
projection — US states' fixed Albers multiplex has no periodic lon/lat
structure to wrap). A cropped region's "world-width" here is just whatever
that region's own bbox renders to, tiling seamlessly next to itself — it
doesn't reconstruct a real geographic globe, just guarantees panning never
hits a wall in any mode. `this.wrapEnabled` gates three side-by-side
copies of the map's content instead of one: a "home" copy (the only one
with click listeners on its own real `<path>` elements, and the only one
with the tiny-country hit-area assist system below) flanked by a ghost
copy one world-width to either side. All home content lives in an inner,
untransformed `contentGroup` (the `homeGroup` wrapper above it carries the
zoom/pan transform), and each ghost copy is exactly **one** `<use>` of
that group's id. A `<use>` re-renders whatever its target currently looks
like, *live* — dynamically toggled classes (`markResult`'s
`.country--correct`), attribute changes, and any element added to the
content group later — so ghosts stay in sync by construction, and the
whole "forgot to clone the new element into the ghosts" bug class (which
bit twice: the pin-confirm hit-area, the capital marker) is gone. It's
also the map's biggest paint optimization: the previous per-element ghost
clones were ~480 extra DOM nodes on the world map, the bulk of what the
compositor had to rasterize at every gesture start.

Ghosts are fully inert (`pointer-events: none`, one CSS rule). A click
over ghost content falls through to the `<svg>` itself, and the whole-map
click listener resolves it *geometrically*: fold the click's x back into
the home period, `projection.invert`, then point-in-polygon
(`_findContainingId`) — the exact mechanism pin mode has always used,
now shared by map-click mode for any click whose target is the svg (home
paths and hit-areas are more specific targets and still handle their own
clicks first; ocean and terrain resolve to no id and are no-ops). So
every visible instance of a country remains clickable without the ghosts
carrying listeners at all.

Touch and pen taps don't go through click events at all (`map/taps.js`).
A tablet's click after a touch is unreliable: Chrome's touch adjustment
can move it onto a neighboring element, and a click can be dropped, or a
quick select-then-confirm read as a double tap. `onTap` recognizes a tap
from pointer events instead (one pointer, under 12px of movement, under
800ms) and hands over the touch-down point (fingers drift as they lift).
WorldMap resolves it with `_activateAt`, the same geometric path as a
ghost or ocean click (`_resolveIdAt`; pin drop/confirm in pin mode).
The browser's own click that follows is ignored by every map listener
(`isTapClick`: within 700ms and 60px of the tap, not a mouse). Mouse
clicks keep the element listeners. A click that lands on the svg (the
press and release targets differed) resolves at the press position, so
2px of drift across a border no longer picks the neighbor. In
`_resolveIdAt`, a visible tiny-island dot (`_findTinyDotIdAt`) wins over
an assist hull when the point is on no country's land. `game.js` does the
same for its "tap anywhere to advance" shortcut (`onTap` on the root, round
area only, not buttons), and the confirm click's own suppression is now
a 150ms window instead of a one-shot flag that a dropped click would have
left armed.

`translateExtent`'s x bound is set to `[-Infinity, Infinity]` when
wrapping is on (still `[0, width]` for y — panning off the top/bottom
stays blocked as before) — d3-zoom's own clamping math degrades to a
no-op at infinite bounds (confirmed directly against its `defaultConstrain`
source, not assumed) rather than producing `NaN`, so this is a real,
tested way to let d3-zoom's own tracked transform grow unbounded as the
player keeps panning one direction, with no wall to hit. That raw,
ever-growing transform is *not* what gets rendered, though: every "zoom"
event first runs through `_wrapTransform`, which — only when the home
copy has drifted more than `WRAP_WINDOW` (half a world-width) off-register
— shifts it by exactly one world-width in the direction that reduces the
drift. A whole-world-width shift is invisible on screen precisely because
a ghost copy already occupies the position being shifted *to*. `_wrapPeriod`
(one world-width) and `_homeLeft` (its left edge), both in projected px at
the map's current `fitSize` scale, are recomputed every `_reflow` via
`pathGen.bounds(this.geojson)` — needed since they change with zoom level,
window resize, or (for a differently-scaled dataset) feature count.
`WRAP_WINDOW` is kept at half rather than a full world-width specifically
so the home copy — the only fully-assisted, click-precise copy — never
drifts so far that *neither* it nor a ghost covers more than half the
viewport; a full-period window would let it drift to the very edge of the
ghosts' coverage, leaving the player looking mostly at ghost content with
nothing to click until the next snap.

Only one extra step is needed for pin-drop mode's click handling to keep
working correctly under wrap: `this.currentTransform.invert(...)` (already
used to convert a screen click into the *home* copy's own projected
pixel space) is only correct as-is for a click that visually landed on the
home copy — one that landed on a ghost needs its x folded back into the
home copy's `[_homeLeft, _homeLeft + _wrapPeriod)` range first (a plain
modulo), since ghost content is a repeat of the exact same geography one
or more world-widths over. The modulo is a no-op for a home-copy click (or
whenever wrapping is off), so this doesn't change anything for the
non-wrapped case — the only one that existed before this feature.

An earlier version of this also toggled a `.world-map--panning` class
during an active gesture (via `zoomBehavior.on("start"/"end", ...)`) that
set `shape-rendering: optimizeSpeed` for the duration — a well-established
SVG performance technique, dropping rendering quality (no antialiasing)
for faster per-frame repaints while dragging. Removed: antialiasing turned
out to be load-bearing, not just cosmetic — with it off, adjacent
same-color country edges (both pin mode's deliberately-borderless
countries, see "Pin drop" below, and ordinary bordered countries' own real
borders) shifted by sub-pixel amounts differently frame to frame and
flickered against each other, a "z-fighting"-like artifact reported twice
before the trick was removed outright rather than scoped further.
`will-change: transform` on each copy group remains — a compositor hint
telling the browser ahead of time which layers move every frame, unrelated
to antialiasing.

The performance work that *did* stick attacks the actual per-tick costs
instead of rendering quality:

- **Frozen zoom: zoom ticks are compositor-only.** The moment a live
  gesture changes `k`, the map stops touching the SVG entirely: the inner
  groups keep the gesture-start transform (`_frozenBase`), and every
  further tick is expressed as a CSS transform on the `<svg>` *element*
  (delta `D` chosen so `D ∘ base = t`, meaning screen positions still
  match `currentTransform` exactly — clicks work mid-gesture). This
  exists because per-tick transform updates on inner SVG `<g>`s repaint
  the whole ~240-path scene: browsers — Chromium in particular — don't
  reliably compositor-promote inner SVG elements even under `will-change`
  (an earlier round put `will-change` on the copy groups and the zoom lag
  survived it, which is how this was found). The `<svg>` element itself
  is an ordinary compositable box in every engine, so scaling it is pure
  compositor work at any tick rate. Costs, all deliberate: the scaled
  gesture raster is blurry until settle, and (see the overscan margin
  below for how far this is pushed back) a fast-enough zoom-out can still
  run past what's pre-rendered, showing plain ocean beyond it until the
  settle repaint — the untransformed `.world-viewport` wrapper clips and
  paints ocean so any such gap never shows page background. Wrap-snapping
  is deferred to the bake (a mid-gesture snap would move
  the frozen raster by a visible world-width; d3's internal transform is
  re-synced, hook-suppressed, if the snap moved x). The settle
  (`GESTURE_SETTLE_MS`, 200ms — longer than d3's ~150ms wheel-idle
  window, so a multi-notch wheel zoom bakes once, not per notch) runs
  `_bakeFrozenZoom`: one full vector repaint at the final transform,
  which is also exactly what makes the zoomed view sharp. The zoom
  listeners live on the wrapper, not the svg — d3 derives pointer
  coordinates from the listener element's own rect, which must not move
  while the svg is CSS-transformed. Pure pans (k unchanged) stay on the
  live path: they repaint, which was measured as acceptable, and in
  exchange never show edge gaps.
- **Zoom-out overscan margin, so the shrinking raster keeps showing real
  geography.** The frozen raster (above) is a picture of exactly what was
  on screen at gesture start — CSS-scaling it *down* for a zoom-out
  shrinks that picture toward its own top-left corner, and without more
  pre-rendered content around the edges, the area it stops covering has
  nothing behind it. Reported as looking "weird": even with the wrapper's
  ocean color matching the svg's own (so it was never a literal color
  seam), a map that visibly shrinks into a smaller floating picture reads
  as broken in a way "zooming out reveals more ocean" doesn't. The fix
  (`ZOOM_OVERSCAN_RATIO` = 0.75, in `_reflow`) makes the svg's own
  rendered box — and its viewBox — bigger than the wrapper's visible
  window by 75% on every side, positioned (`left`/`top` = `-margin`) so
  its content still lines up with the wrapper exactly at rest. This is
  real map content, not anything new drawn for the purpose: the full
  dataset (and, horizontally, the ghost copies) was always there in the
  DOM at every zoom level — overscan is purely a matter of how much of
  that existing scene the svg's own box reveals, so a zoom-out gesture
  now keeps showing genuine geography, degrading to plain (matching-color)
  ocean only past a real burst — tolerance is `scale ≥ 1/(1+2×0.75) = 0.4`,
  i.e. any single gesture that doesn't shrink k by more than 2.5× (a
  wheel/pinch burst shrinking to 40% of its starting zoom within one
  ~200ms gesture window is already an aggressive input). Introducing the
  margin makes the frozen-branch CSS transform delta need a correction
  term neither pure algebra shortcut nor approximation — worked out by
  expanding `screen = boxPosition + D(pixelInBox)` against the desired
  `screen = t.x + t.k·worldX` (full derivation in `ZOOM_OVERSCAN_RATIO`'s
  own comment) — of `-margin·(scale−1)` per axis, exact at any scale.
  Skipping it isn't a smaller version of the same bug: at typical zoom
  factors the map would visibly drift by hundreds of px, zoom-in
  included — this is why the term applies unconditionally, not only when
  zooming out. Everything in the "zoom" handler
  beyond the transform updates exists only to counter-scale against `k`
  (pin/capital marker radii) — so when `k` didn't change (a drag, by far
  the most common gesture), all of it is skipped via a one-line
  `k === _lastCounterScaleK` check. Assist-hull re-padding — the
  expensive counter-scale, rebuilding `points` strings for ~80 polygons —
  doesn't run on live ticks *at all* any more: it happens once per
  gesture, in `_onGestureSettle`. Mid-gesture the hulls carry the
  previous gesture's padding, which is unobservable — they're invisible
  hit-assists, and nobody clicks a microstate mid-pinch.
- **Off-screen ghost copies don't get painted.** `_applyTransform` culls a
  ghost (via `visibility: hidden` — skips paint and hit-testing without
  the layout/compositor-layer teardown `display: none` would cause) when
  its entire world-width lies outside the viewport, which is almost always
  once zoomed in even slightly, since a ghost sits a full world-width from
  the home copy. That's up to two-thirds of the scene (~480 of ~720
  country elements) the browser no longer has to consider per frame,
  precisely in the zoomed-in state where panning jank was felt. A hidden
  ghost's transform also stops being updated until it's back. At k=1 with
  the seam on screen, ghosts overlap the viewport and stay visible exactly
  as before — this only ever skips paint the player couldn't see. (The
  culling is per-ghost and independent of the home copy, which matters:
  Asia's default framing shows its content *via* the left ghost — that one
  stays visible while the right one culls.)

The map's own colors (`--map-ocean`/`--map-land`/`--map-land-muted`/
`--map-border` in `style.css`) are deliberately separate variables from
the general `--bg`/`--surface-raised`/`--border` trio the rest of the UI
(buttons, cards) uses — measured (WCAG-style luminance contrast ratio),
not just eyeballed, before choosing new values: the general trio's
ocean-vs-land contrast was only 1.31:1 and country-stroke-vs-fill 1.15:1,
both far too low to tell land from water or one country from its
neighbor on an unbounded map with no border to lean on the way a button
has. The map-specific values push those to ~2.9:1 and ~3:1 respectively,
without touching how buttons/cards look elsewhere (they read fine as-is,
leaning on their own border + spacing rather than fill-vs-background
contrast).

**One map for every region.** There is no such thing as a regional map
here: every game renders the *entire* dataset through the *same*
projection (`fitSize` against the whole `geojson`, never a subset), and a
region expresses itself as two much smaller things — which features are
playable, and where the view starts. Picking Europe doesn't build a
Europe map; it builds the world map, greys out everything that isn't
Europe, and opens it zoomed to Europe. The rest of the world is a pan or
a zoom-out away, always.

This replaced an earlier model where a region was a **hard crop**:
non-members were dropped from the geojson entirely and the projection was
re-fit to whatever remained. That worked, but it quietly made "zoom" mean
something different per region, because `scaleExtent`'s `k=1` means
"whatever `fitSize` produced" — Europe's own fit is ~5.7x tighter than
the world's, so the same nominal 10x ceiling was ~57x of world scale in a
Europe game but only 10x in a World game, which is why the World map
refused to zoom in anywhere near as far. It also needed a second
projection fit and a derived `scaleExtentMin` purely to let the player
zoom back out past a narrowed default framing. Both of those disappear
with a region-independent projection: zoom is now absolute.

- `focusIds` — which features the **initial view frames itself on**, and
  nothing else. `_defaultTransform` takes their projected bounds and
  derives a plain zoom/pan transform (`k` = how many times the focus box
  fits the viewport, clamped into `[MIN_ZOOM, MAX_ZOOM]`, then centred),
  which is what the map opens at and what a genuine resize resets to.
  `game.js` builds it from `regionItems` minus `region.fitExclude`
  (`core/regions.js`) — the six Europe members whose far-flung overseas
  territories would otherwise wreck the framing. Those six stay fully
  rendered and fully playable; they're just not what the view centres on.
  `null` (a World game, or a dataset with no region concept) frames
  everything, i.e. plain identity.
- `MIN_ZOOM` / `MAX_ZOOM` — a single absolute zoom range, `[1, 50]`, the
  same for every region and dataset. `k=1` is always the whole dataset
  fitted to the viewport; `MAX_ZOOM` is chosen to comfortably exceed the
  tightest view the old per-region maxima allowed (Europe's ~46x of world
  scale), so nothing that used to be reachable stopped being reachable —
  while the World map gained the ability to zoom in properly rather than
  stopping at 10x a whole-world baseline.
- `playableIds` — a **soft gate**, always passed by `game.js` (derived
  from whatever `dataset.items` currently is, after all filtering). A
  feature only gets a click listener, normal styling, and a hit-area
  (below) if it's in this set. A real country that isn't renders as an
  inert, muted `.country--unplayable` shape — this is what makes the
  sovereignty setting work: Kosovo/Somaliland/Northern Cyprus have real,
  permanent ids in the topology (see "Data"), but only count as playable
  when "All" (not "All Sovereign") includes them in `dataset.items`.

  A feature with **no id at all** is a third case, not a disabled country:
  two topology shapes (Indian Ocean Ter., Siachen Glacier) are terrain, not
  governed places, and can never be playable under any setting. They render
  as `.country--terrain` — the *ordinary* land fill, no pointer events —
  rather than muted, so they blend into whatever surrounds them. Painting
  them like a disabled country instead left a stray grey triangle sitting
  between fully-playable India, Pakistan and China (Siachen Glacier is
  exactly at that trijunction), which read as a rendering artifact. Pin
  mode needs the same distinction for the same reason: `_reflow`'s
  playable-overlay merge includes id-less features (`!f.id ||
  playableIds.has(f.id)`), so the muted base never shows through at them.

Tiny islands are drawn bigger than they are. Most island territories
(French Polynesia, Kiribati, the Caribbean) are subpixel at world and
region zoom, so their fill alone shows nothing. A feature whose largest
part is under `TINY_AREA_PX` (12 px²) at k=1 is a candidate, as long as
no land neighbor is more than `TINY_NEIGHBOR_RATIO` (4×) its size — on
Vatican, Monaco or Luxembourg a land-colored blob would paint over the
borders that show where they are (Saint Martin / Sint Maarten still
qualify). `_layoutTinyIslands` (every `_reflow`) draws each part of each
candidate again in `tinyGroup`, between the country paths and
`borderGroup`: the outer ring only (an atoll's lagoon would make the dot
a ring), `.country--tiny`, outlined in its own fill color. Per part, not
per feature, because French Polynesia's atolls need a dot long after
Tahiti doesn't. `_updateTinyIslands` (after a reflow and once per settled
gesture) sets each dot's outline so it never gets smaller as you zoom
in: the dot aims for 2.5px × k^0.6 across, capped at 8px, and the outline
makes up whatever the islet's own width (√area × k) doesn't; once the
islet is bigger, its dot is hidden. Dots take the country's hover and
mark classes (`_mark`, `_forEachMarked`, `_setHoveredId`) and are
clickable like its path. In pin mode they sit over the merged landmass
(`.pin-tiny`, muted or playable, not clickable) and the revealed target's
dots turn green with it. 237 dot paths on the world map; French
Polynesia's 21 grow 2.5px (k=1) → 4.8 (k=3) → 8 (k=8), with 12 still
dots at k=40 and none at k=80.

True microstates (Vatican City, Monaco, San Marino, Liechtenstein, Malta,
...) and archipelagos/multi-part countries with no single dominant,
easily-clickable landmass (Maldives, Philippines, Bahamas, Brunei, ...)
get an invisible assist hit-area — a padded convex hull, `<polygon>` —
layered on top of their path (stacked last in DOM order, so it wins
pointer hit-testing even over a larger neighboring country). Built in
`_reflow`, in two passes:

- **Pass 1** decides which playable features *qualify*, from the
  feature's projected bounding box (`pathGen.bounds`), area
  (`pathGen.area`), and — for multi-part features — each individual
  part's own area (`_largestPartAreas`, `pathGen.area` run once per
  `MultiPolygon` coordinate entry, keeping the two biggest): a
  single-blob feature qualifies if its area is under `AREA_RATIO_SINGLE`
  (0.0007×) of the map's own **even-split reference area** —
  `(viewport width × height) / playable feature count`, i.e. the area
  each feature would have if the map were divided evenly among all of
  them. A multi-part feature's own biggest part is checked against that
  same reference too, but in **two tiers**, not one — total area and
  part count still aren't the signal either way, whether any one part is
  already a comfortable click target on its own is, but "comfortable"
  alone isn't quite sufficient either (see below):
  - Under `LARGEST_PART_TIER1_RATIO` (0.018×), it qualifies
    unconditionally — genuinely small regardless of what its other parts
    look like (Philippines' 48 islands and Washington DC's own single
    part both ultimately reduce to this same "is the biggest piece
    small" question, just applied per-part vs. to the whole feature).
  - Between that and `LARGEST_PART_TIER2_RATIO` (0.035×), it needs a
    second part too — one that's at least `SECOND_PART_RATIO` (0.15×) of
    the biggest part's own area, not a negligible speck. This is the
    fix for a real bug the plain single-tier version had: Portugal's
    mainland (0.030×) sat just as close to the qualifying side of a
    single 0.035× cutoff as Philippines' Luzon (0.031×) did, so both
    qualified — but Portugal's *second* part, the Azores, is a genuine
    afterthought (0.008× mainland Portugal, ~52px away), while
    Philippines' second-biggest island, Mindanao, is 0.88× the size of
    its biggest, Luzon — a real second landmass, not a speck. Filling
    the "gap" between Portugal and the Azores produced a hull 18× larger
    than Portugal's own real area (bigger than Philippines' own hull,
    despite Portugal not being any kind of real archipelago) — exactly
    the "redundant, doesn't make sense" hitbox this two-tier check
    exists to catch. Croatia, Ireland, Cuba, and similar "one dominant
    mainland plus an afterthought" countries hit the same fix the same
    way.
  Above `LARGEST_PART_TIER2_RATIO`, nothing qualifies regardless of a
  second part's size — Indonesia, Greece, the UK, Norway, Japan,
  Malaysia, and every large country with a couple of stray offshore
  islets (Russia, Canada, USA, Brazil, Australia, China, France, ...)
  all have one part alone well past that, so their own path is already a
  fine click target and doesn't need a hull spanning their full extent.
  Either way, a feature whose bounding box's larger dimension is at or
  past `HULL_BBOX_CAP` (150px, a fixed px value — see its own comment in
  `WorldMap.js` for why that one doesn't scale like the ratios) is
  skipped even if it would otherwise qualify — this catches the rarer
  case of a small *part* scattered far from the rest (Netherlands'
  Caribbean islands) as well as topology data that wraps around the
  antimeridian (Kiribati, Fiji).

  A separate, unrelated bug shared the same symptom (a hit-region that
  didn't make sense) and got fixed alongside this: the actual topology
  data assigns Ashmore and Cartier Is. the same id as Australia itself
  ("036" — most likely because the uninhabited territory was never given
  its own code upstream). `hitAreasById`, keyed by id like `featuresById`,
  only has one entry per id — without a guard, whichever of the two
  features `_reflow`'s per-feature pass visited *last* silently decided
  what that shared entry's qualification/hull looked like, which in
  practice meant Ashmore and Cartier's own tiny single-part shape (which
  trivially "qualifies" as tiny) was overwriting mainland Australia's
  correct, and correctly non-qualifying, one. A `processedHitAreaIds` set
  in `_reflow` now skips every occurrence of an id past the first —
  harmless, since both features already get their own click listener
  pointed at the same id regardless (a click on either correctly
  resolves to "Australia"), so nothing about clicking either shape
  changes; only which one gets to define the *hit-region* does.

  Measuring against the map's own even-split area, rather than a fixed
  px² value, is what lets the same two ratios work correctly for both
  datasets `WorldMap` renders — the world map fits ~240 countries into
  800×500px, the US states map only 51 states into the same 800×500px,
  so a country and a state at the "same" px² size mean very different
  things about how visually/physically small they actually are.
  Washington DC (~4.4px² at that scale — bigger than *every* country
  microstate's own area) is the case that surfaced this: a fixed
  threshold carried over from the countries dataset would never flag it
  as tiny, yet DC is exactly as disproportionate among US states
  (0.00057× that map's even-split area) as Mauritius is among countries
  (0.00056× the countries map's) once each is measured against its own
  map's scale. Both ratio constants were calibrated against measured
  data, not guessed — see the comments above them in `WorldMap.js` for
  the exact figures and boundary cases (in both datasets) that motivated
  each cutoff. This deliberately excludes ordinary small-but-real
  single-blob features (Luxembourg, Cyprus, Kosovo, Qatar, Jamaica,
  Connecticut, ...) that are perfectly clickable at their true size.

  *(Earlier versions of this used fixed px² thresholds instead of
  ratios — one qualified every multi-part country unconditionally
  regardless of size, over half the dataset, including every large
  country with even one stray offshore islet, badly breaking click
  targeting for countries near them; the next fixed the qualification
  logic but calibrated its thresholds only against the countries
  dataset, so US states too small to click reliably — DC chief among
  them — still fell through uncaught. See LOG.md for both.)*
- **Pass 2** builds each qualifying feature's hit-area: every ring point
  of *every part* is projected and passed to `d3-delaunay`'s convex hull
  (`Delaunay.from(points).hull`, `_computeHull` — unpadded), then each hull
  vertex is pushed outward from the feature's own bbox-center by
  `HULL_PADDING` (3px) — `_padHull`, a separate step from computing the
  hull itself (see below for why). For a multi-part feature the hull
  already spans and fills the water between its islands (a straight click
  between two Maldives atolls, or between Luzon and Mindanao in the
  Philippines, now lands inside it); the padding on top guarantees even a
  naturally tiny hull (Maldives' own two atolls sit barely 2.6px apart)
  ends up comfortably tappable rather than merely "as big as its own
  coastline already was". For a compact single-blob microstate, the hull
  is close to the country's own outline, so padding it is effectively the
  old fixed-size circle, just shaped like the country instead of a perfect
  circle.

  The hull and its padding are split into two steps (`_computeHull`
  returns the raw hull; `_padHull`, given separately, applies the margin)
  specifically so the padding can be *re-derived on every zoom tick*
  (`WorldMap`'s "zoom" handler) rather than baked in once at `_reflow`
  time. `HULL_PADDING` is a fixed amount in the map's own pre-zoom
  coordinate space — the same space every country path's `d` is in —
  which the whole home/ghost group then visually scales by the current
  zoom transform. Baking a *fixed* padding into the hull's static geometry
  therefore means its on-screen size scales right along with zoom: at the
  default view a 3px assist margin is unnoticeable, but zoomed in to
  `MAX_ZOOM` (50x) that same fixed value reads as ~150px — a hit-area that
  dwarfs the country's own real border entirely, reported directly as
  "the borders of any selected country are strange... some are oddly
  missing" (the border wasn't missing, its highlight was being swallowed
  by its own hit-area). `_hullBaseById` caches each qualifying country's
  *unpadded* hull + centroid once per `_reflow`; the "zoom" handler
  re-applies `_padHull` with `HULL_PADDING / transform.k` on every tick —
  cheap (a map over already-known vertices), unlike re-running the
  Delaunay hull itself — so the assist margin stays a genuinely constant
  few px on screen the same way the pin marker's own radius does (`PIN_RADIUS_PX
  / transform.k`, above), while the hull's own *shape* still scales
  naturally with zoom exactly like a country path would.

A hull built this way can, for some qualifying countries, still nominally
reach toward a real neighbor — Brunei's two enclaves are separated by
Malaysian territory. Rather than hand-picking exceptions, every qualifying
hull is clipped (`clip-path`, SVG `<clipPath>` + `<polygon>`, one
pre-built per playable feature) to its **Voronoi cell** — computed once
per `_reflow` over *every* playable country's bbox-center (not just
qualifying ones, so an ordinary neighbor like Malaysia still bounds a
qualifying country's hull even though it doesn't get a hull of its own),
via `d3-delaunay`. The cell boundary between two sites is exactly the
line equidistant from both, so a hull can never actually reach past the
midpoint toward a real neighbor's own territory, however far its raw
(unclipped) shape would otherwise extend. This is the same clipping
mechanism this project has used since the microstate-only version of this
feature (previously scoped to just the "tiny" subset of countries; now
computed over the full playable set so it can safely bound larger
multi-part hulls too) — a country with no nearby qualifying neighbor gets
a cell far bigger than its own hull, so clipping is applied uniformly but
is a geometric no-op for it. (SVG `clip-path` restricts pointer
hit-testing to the clipped region, not just paint, in every evergreen
browser, which is what makes this work for clicks and not just visuals —
unverified here since no real browser is available in this sandbox, see
"Environment notes".)

`highlight`/`select`/`markResult`/`clearMarks` all apply their CSS class
to both the real path *and* its hit-area (if any) — for a country small
enough to need one, the real shape is often too tiny to see any fill
change on, so the hit-area is what actually shows the player their
selection/result.

**Hover cue (map-click mode).** `.country--hovered` is applied the same
way, but not by `_mark` and not in response to a browser `:hover` match —
a `pointermove` listener on the (untransformed) wrapper computes the
hovered id itself, geometrically, via the same `_screenToLocalXY` +
`_findContainingId` pair the fallback click handler already uses for
ghost/ocean clicks (`_onPointerMoveForHover`/`_setHoveredId`), coalesced
to at most once per animation frame via `requestAnimationFrame` — a
pointermove stream can fire far more often than that, and re-running
`_findContainingId`'s O(features) point-in-polygon scan between two calls
landing in the same frame buys nothing. This replaced a plain `:hover`
CSS rule after it was reported to stop registering past a certain zoom
level, consistently, on every country, reversible by zooming back out —
while plain `click` events on those same elements kept working
throughout. No real browser was available to directly observe the
`:hover` failure (see MISTAKES.md), so the fix doesn't pin down the exact
mechanism; it sidesteps `:hover` (the one thing verified to differ from
click handling) entirely instead, using the same "prefer geometric
containment over browser hit-testing" pattern already established here
for ghost clicks and pin-mode confirm. A side effect worth having anyway:
ghost copies of a country now get the hover treatment too (a `<use>`
mirrors its target's classes live), which per-element `:hover` never
could, since ghosts are `pointer-events: none`.

**Marked-country border occlusion.** `feature()` gives every country its
own independent, closed ring — a shared border is duplicated, once per
side, rather than stored once — and SVG paints later DOM siblings over
earlier ones. Country paths sit in plain dataset order (`_reflow`'s
`insertBefore(path, this.borderGroup)` loop), which has nothing to do
with adjacency, so a marked country's own (thicker, colored) stroke only
actually wins along the sides whose neighbor happens to iterate earlier
in that order — the other sides show the *neighbor's* ordinary border
painted on top instead, reading as a patchy or partially-missing
highlight rather than a uniform one (reported directly: "not all sides
of the selected country look the same, some look like they are
missing"). `_mark` now re-inserts the marked path immediately before
`this.borderGroup` — the same insertion point `_reflow`'s own construction
loop uses — every time it applies a class, making it the *last* per-country
path regardless of original order, so its stroke wins on every side
unconditionally; disputed-border dashes in `borderGroup` still paint
above it, unaffected. `insertBefore` on an already-attached node moves it
rather than cloning it, and ghost `<use>` copies mirror `contentGroup`'s
live DOM order automatically, so nothing further was needed for wrapped
views. Verified structurally rather than visually (a compressed raster
comparison of a 1.5px stroke was too close to call by eye): for all 238
playable countries, `select(id)` now leaves that country's path at
exactly the position immediately before `borderGroup`, and — concretely,
the case that surfaced this — France paints over Germany, Switzerland,
Italy, Spain, Luxembourg, and Monaco already (its position happened to be
late enough), but *loses* to Belgium and Andorra pre-fix; after the fix
it wins against all eight.

Fixing this surfaced a second, previously-latent bug in the same area:
`featuresById`/`hitAreasById`/`hitClipsById` are each keyed by id with a
plain `.set()` — for the Ashmore/Australia id collision (see below),
whichever feature iterates *last* (Ashmore, a tiny islet) silently
overwrote Australia's own entry, so every highlight/select/mark for
Australia was landing on the invisible islet — the mainland never
changed appearance at all. Construction now keeps only the *first*
feature's entry per id in each of those three maps (mirroring the
`processedHitAreaIds` guard `_reflow` already had for the same
collision); the per-path click listener stays unconditional on both
features, since clicking either shape should still resolve to the id.

**Disputed borders.** An optional `dashedBorders` (array of `[idA, idB]`
country-id pairs, e.g. `[["688", "UNK"]]` for Serbia/Kosovo — see
`datasets.js`) renders *just the shared frontier* between two countries as
a dashed line, not their whole outline. This uses topojson's own
`mesh(topology, object, filter)`: because topojson stores a shared border
once as a single arc referenced by both neighboring geometries (that's
the whole point of the topology format), `mesh()` with a filter matching
exactly that pair of ids returns precisely their common boundary and
nothing else — no manual line-segment geometry needed. One `<path
class="border--disputed">` is pre-built per configured pair at
construction (in a `.border-lines` group, stacked above country fills but
below the click-priority hit-areas, `pointer-events: none` so it's
never itself a click target) and its `d` recomputed each `_reflow`. If
either side of a pair isn't part of the current region crop, the path
is cleared instead of drawn — e.g. no line renders on an Oceania-only map,
since neither Serbia nor Kosovo exist there.

This is deliberately data-driven rather than hardcoded: `WorldMap` only
knows "draw a dashed line for this id pair," not that it's Serbia and
Kosovo specifically — a different dataset (or a future dispute) is just
another entry in its `dashedBorders` config.

Also wires up `d3-zoom` on construction: mouse wheel, touch pinch, and
drag all zoom/pan the `<g>` of country paths (`scaleExtent` 1–10,
`translateExtent` clamped to the viewport so you can't pan the map away
entirely). `touch-action: none` on the `<svg>` stops mobile browsers from
treating a pinch as a page-zoom gesture instead. Country borders use
`vector-effect: non-scaling-stroke` so they don't get comically thick at
high zoom.

By default a fresh `WorldMap` starts at identity zoom, and a genuine
resize resets it — but the constructor also accepts an `initialTransform`,
and `getTransform()` reads back the current one at any time. This is the
"keep zoom between rounds" setting: since every round mounts a brand new
`WorldMap` instance (prompt or answer, whichever is map-based that round),
`game.js` reads `getTransform()` from the outgoing round's map right
before tearing it down and, if the setting is on (the default), feeds it
back in as `initialTransform` for the next round's map. When the setting
is off, it passes nothing and each round starts fresh instead.

Getting "reset on resize" and "keep the initial transform" to coexist
needed care: `ResizeObserver` fires its callback once, asynchronously,
right after `observe()` — even when nothing has actually changed size
yet. An earlier version reset zoom unconditionally on every callback,
which meant that spurious first firing silently clobbered the just-applied
`initialTransform` a moment after construction, and "keep zoom" did
nothing observable. Fixed by tracking the last container size laid out for
and only resetting when a callback's size actually differs from it — the
redundant initial callback (and any other same-size callback) is a no-op,
while a real resize still resets as before.

d3-zoom's default double-click-to-zoom is unbound
(`selection.on("dblclick.zoom", null)`) — it fought with clicking a
country to select/confirm it, since a quick double click fires as both two
"click"s and one "dblclick". Wheel, touch pinch, and drag zoom are
untouched.

### Widget registries (`ui/prompts.js`, `ui/inputs.js`)

Small `kind -> render function` maps. Each renderer returns `{ cleanup,
showResult?, getTransform? }` — `showResult` only on answer widgets,
`getTransform` only on map-based ones (used for the zoom-persistence
setting above). `game.js` never branches on which attribute is active — it
only ever calls `renderPrompt(container, questionAttr.promptKind, ctx)` /
`renderAnswerInput(container, resolvedAnswerKind, ctx)`, where
`resolvedAnswerKind` is whichever of the attribute's `answerKinds` the
wizard resolved to (see "Attributes" above).

Answer widgets render their post-confirm feedback *text* into a separate
`ctx.feedbackContainer` rather than their own `container` — `container`
may hold a full-size map (`answer-area` is a flex row centered on that
map), and a text line sharing that row with the map would fight it for
space. `game.js` provides a dedicated `.feedback-area` slot right after
the answer area (the action button itself lives up in the header now —
see "Round state machine" below) and clears it each round. Every widget
says "Correct!" on a right answer; on wrong, text-guess and multiple-
choice show the correct answer (the player's own wrong guess is still
visible — in the disabled input for text-guess, highlighted red among the
options for multiple-choice), map-click explicitly names *both* the
country the player clicked (looked up by id in `dataset.items`) and the
correct one — a coloured map alone doesn't reliably tell you which
country you actually hit, especially a small one — and map-pin (below)
adds a distance figure to whichever of the two messages applies.

Answer widgets never submit on their own. Picking a value (typing,
clicking a country, clicking an option) is provisional and reported via
`ctx.onSelect(value | null)`; the game screen owns a single Confirm/Next
button and only submits when the player confirms. A widget can also
trigger confirmation itself by calling `ctx.onConfirm()`: the text-guess
widget does this on Enter, and both map-click and multiple-choice do this
when the player clicks the *already selected* option again (a second
click = "yes, that one") — the exact same select-then-reclick-to-confirm
interaction, just applied to buttons instead of map paths. This is also
what lets a pick be changed before confirming (click a different country,
or a different option) — clicking something that *isn't* the current
selection just changes the pick instead. It's why the action button never
has to move: it's the same element playing the Confirm role, then the
Next role, for the whole round.

**Multiple choice** (`inputs.js`'s `"multiple-choice"` renderer) draws
`ctx.optionCount` buttons: the correct value (`attr.getValue(item)`) plus
distractors — other items from `dataset.items`, shuffled
(`core/engine.js`'s exported `shuffle`) and sliced to `optionCount - 1` —
with the whole set shuffled again so the correct answer's position isn't
predictable. Distractors come from `dataset.items`, not the full unfiltered
dataset, so they're always plausible members of whatever region/
sovereignty the player is actually playing (Malta among other European
countries, not a random Pacific island). If the current pool is smaller
than `optionCount - 1` (a tiny region playing 6-option multiple choice),
it silently caps at however many distinct items are available rather than
erroring or padding with anything fake.

**Picture choice** (`inputs.js`'s `"picture-choice"` renderer, `flag`/
`emblem`'s only `answerKind`) is multiple choice's image-grid sibling, not
a copy of it: multiple choice's options are *values* (`attr.getValue`
results — plain strings, compared/deduped/displayed as themselves), while
picture choice's options are *items* — each rendered as an `<img
src={attr.getValue(option)}>` inside a `.menu-option--picture` button
(same base `.menu-option`/`--selected`/`--correct`/`--wrong`/`--locked`
classes as text multiple choice, just a fixed image slot instead of a
text label), with the reported guess being the picked *option's own id*.
This distinction is why multiple choice couldn't just be parameterized to
also handle pictures: its correctness check and its `buttons` lookup are
both keyed by *value*, which is exactly what a flag/emblem URL isn't a
meaningful thing to compare by (a country's URL is arbitrary; its
identity is what matters — see "Attributes" above). Distractors are
sampled by item alone (no value-collision risk the way multiple choice's
text values have — see below), same as `location`'s map-click would be.

Multiple choice's own distractor sampling *does* dedupe by value, and has
to: any dataset with intrinsically many-to-one facts breaks otherwise
(`currency`, prominently — most of the Eurozone answers "Euro", so
naively sampling by item would readily draw two different countries with
the identical currency name into the *same* round's options, both a
visibly confusing duplicate button and, since the renderer's own
`buttons` lookup is keyed by value, one silently unstyled at result time
since the second registration overwrites the first). `name`/`capital`
never actually collide this way, so the dedup is a no-op for them, but it
runs unconditionally rather than special-casing which attribute needs it.

**Pin drop** (`inputs.js`'s `"map-pin"` renderer, `location`'s second
`answerKind`) is `map-click`'s opposite: instead of a discrete "which
country did you click" target, the player drops a pin anywhere on a
`WorldMap` constructed with `pinMode: true` — no per-country click targets
or borders (see "Map" above), just a single whole-map click that places a
marker and reports `(lon, lat, containingId)`, `containingId` being
whichever playable country's real (invisible) shape the point falls
inside, via a plain ray-casting point-in-polygon test on the raw lon/lat
ring coordinates (`WorldMap._findContainingId`/`pointInFeature` — no SVG
geometry APIs, so it works identically at any zoom/pan and doesn't depend
on real-browser layout). The widget reports `containingId` (or `null`,
over open ocean or unplayable territory) via `onSelect`, exactly like
map-click's country id — so `QuizSession`/`attributes.js`'s existing
id-equality `checkAnswer` needs no pin-specific logic at all; only the
*feedback* differs.

Every country needs to render as one seamless, undifferentiated landmass
— no borders, no per-country hover feedback, nothing that gives away a
shape or edge a click could be scored against. Two earlier attempts tried
to fake this by giving every individual per-country `<path>` the exact
same fill (so they'd blend together): the first left a hairline seam of
ocean color along every real border, since two adjacent paths of
identical fill still anti-alias their shared edge *independently* — a
gap that briefly disappeared while panning, purely as a side effect of an
unrelated `shape-rendering: optimizeSpeed` panning trick that happened to
turn antialiasing off (since removed outright, see "Smoothness" above);
the second gave the base country rule a same-color `stroke` wide enough
to paint over that seam, which worked at rest but was reported to still
show a seam under some specific pan+zoom states — a wider matching stroke
only reduces how *often* a sub-pixel antialiasing mismatch is visible, it
can't rule it out for every possible alignment. Both were fighting the
same symptom without addressing why it existed: rendering N independent
`<path>`s that merely happen to share a fill color is never actually "one
shape," just N shapes that usually look like one.

`pinLandmass` (`WorldMap.js`) sidesteps the whole class of bug instead:
merged `<path>`s built via `topojson.merge()` (not `feature()` — merge
works at the arc level, where topojson can actually tell which arcs are
shared between two merged features and dissolve them, something no longer
possible once geometry has been converted to projected GeoJSON
coordinates) over the raw topology geometries (`_rawGeometries`, kept
index-aligned with `geojson.features`). This eliminates the *previous*
bug entirely — there are no longer two independently-antialiased adjacent
paths racing to agree on where a shared edge is, because there's only one
path.

There are in fact two such paths, layered: `pinLandmass`, the whole
dataset merged and muted, and `pinPlayableLandmass`, the currently-playable
subset merged in the normal land color, drawn straight on top. That's how
pin mode carries the playable/unplayable distinction that per-country
paths carry everywhere else (a region game's out-of-region land reads as
muted, and a pin dropped there resolves to nothing — see
`_findContainingId`'s `_playableIds` gate). The muted layer is
deliberately the *whole* world rather than only the non-playable
remainder, so the two layers overlap along the region boundary instead of
merely abutting — no sub-pixel gap between them can let the ocean color
through as a seam. In a World game the top layer simply covers the bottom
one entirely.

It doesn't eliminate everything by itself, though: `merge()`'s own output
contains two **degenerate hairline polygons** — artifacts of dissolving
shared arcs that don't perfectly cancel, not real geography. Measured at
an 800×500 fit: one spans 799.6px (the *entire* map width) at 0.29px
thick, the other 604.0px at 1.67px. They render as thin bright streaks of
land across open ocean: invisible at the default zoom, but they scale with
the zoom transform like everything else, so by the far end of
`scaleExtent` they're several px thick and read exactly like a stray
border line — which is how they surfaced ("borders come back if you zoom
in enough / pan right enough"). `_withoutMergeSlivers` drops them,
identifying the shape by **extreme elongation that also spans a large
fraction of the map** (`MERGE_SLIVER_MIN_ASPECT` / `MERGE_SLIVER_MIN_SPAN_FRACTION`
— both conditions, never either alone; see their own comments for the
measured separation and why aspect ratio rather than an absolute px
thickness). Only whole polygons whose *outer* ring is degenerate are
dropped, and both real artifacts are single-ring polygons, so nothing is
ever cut out of the interior of a legitimate shape.

A note on what *didn't* work, since it's a tempting wrong turn: an earlier
attempt tried to bury these artifacts under a very wide (8px) matching-
color `stroke` on `pinLandmass` rather than removing them from the
geometry. That backfired — a wide stroke makes a hairline artifact
*thicker and more visible*, not less, which is the opposite of the intent.
A small matching stroke remains on `pinLandmass` (see style.css), but only
for the original, much narrower job of insuring against a sub-pixel
antialiasing gap; it's not what handles the artifacts. (Filtering by
*area* was also considered and rejected before settling on elongation:
Vatican City measures smaller by true spherical area than several sliver
rings, so an area threshold able to catch every artifact would risk
deleting real tiny countries.)

Crucially, pin mode builds **no per-country `<path>` elements at all** —
`WorldMap`'s per-feature loop skips creating them outright, and skips
their ghost `<use>` clones too (241 paths + 482 clones → 0 on the world
map, a large DOM reduction as a bonus). Several earlier rounds instead
created all of them and tried to *hide* them with CSS, which kept failing
in ways that were hard to localize, and was fragile in principle
regardless: `.world-map--clickable .country:not(...):hover` outranks any
pin-mode rule on specificity, so "they stay invisible" rested on a subtle
argument about unpainted shapes not receiving pointer events. Not creating
the elements retires that entire class of bug — there is no element that
*could* paint a country border, so no stylesheet rule can bring one back.
Two small pieces of bookkeeping follow from it: `_playableIds` (a plain
`Set`) now carries the playable gate that `featuresById`'s keys used to
double as, since pin mode populates no such map; and `revealPath`, one
shared spare `<path>`, is what `markResult` draws the post-confirm target
into (`_mark`/`_forEachMarked`/`clearMarks` branch on `pinMode` for this,
and `_reflow` re-projects it while it's showing). Only one feature can be
marked at a time that way, which is all pin mode ever asks for.
`pinLandmass` is inserted first in both the home group and each ghost copy
(bottom of paint order — see "Infinite horizontal scroll" above for what a
ghost copy even is), so it's always the base layer.

Confirm reveals only the *target's* own outline, in an actually-visible
`stroke` color (`.country--correct`, same as map-click, drawn into
`revealPath` on top of `pinLandmass`). Pin mode never
reveals the country the pin actually landed in when wrong, unlike
map-click — `inputs.js`'s `showResult` always calls `map.markResult(null,
correctId)`, so only ever the target gets marked; the CSS has no pin-mode
`.country--wrong` rule to match, since nothing
ever applies that class here. `showResult` additionally
calls the new `map.revealBorderDistance(id)` (`WorldMap.js`), which does
two things at once: returns the distance (km) from the last-dropped pin to
the nearest point on the target's own border — 0 if the pin already falls
inside it (`pointInFeature`, reused from the `containingId` lookup above)
— and, whenever that distance is nonzero, draws a literal `<line>` on the
map from the pin to that nearest point (`.pin-border-line`, re-projected
on every `_reflow` as long as it's showing, exactly like the pin marker
itself), so the km figure in the feedback text has a visual counterpart
rather than being just a number. The nearest-point search (`featureNearestBorderPoint`)
checks every segment of every ring of every part of the target's real
outline, and is **round-world aware** throughout:

- Each segment's endpoints are first shifted onto the pin's own longitude
  branch (±360° via `Math.round((lon − lonN) / 360)`), so the shortest
  path from a pin in Chile to Australia's border correctly crosses the
  Pacific/antimeridian rather than measuring ~220° of map interior the
  long way. Per-endpoint normalization can't tear a segment — a border
  segment's two endpoints are a fraction of a degree apart, so both
  always round to the same branch.
- A local tangent-plane flattening (`lonLatToLocalKm`) only *picks* the
  candidate point on each segment — a job it's fine at, since any error
  is bounded by the segment's own few-km length — but the distance to
  that candidate is measured with a true great circle (`haversineKm`).
  The flat approximation's error grows with range and was off by
  thousands of km at cross-Pacific distances.
- The chosen nearest point keeps its shifted (possibly out-of-±180)
  longitude, and `_projectWithWrap` turns each full 360° of shift into
  ± one world-width of projected x — i.e. the reveal line is drawn
  toward the neighbouring *ghost copy*, visibly taking the short way
  across the seam. `revealCapitalDistance` shifts the capital's
  longitude onto the pin's branch the same way for its line/marker; the
  capital *distance* needed no fix at all, since haversine is periodic
  in longitude and always returns the short way by construction.

This intentionally measures against the country's actual *shape*, not its
centroid (the original version of this feature used a
`haversineKm`-to-`item.latlng` calculation instead): a pin landing deep
inside a large or oddly-shaped country would otherwise report "hundreds
of km away" from a guess that was, in fact, correct. (Finding the
Chile→Australia case also surfaced that `_geometryById` — the raw-ring
lookup all reveals/distances go through — kept only the *last* feature
per id, so Australia's shared "036" resolved to Ashmore and Cartier Is.
instead of the mainland; same topology quirk the hit-area pass already
guards against. Same-id features are now merged into one MultiPolygon
there, so containment, nearest-border, and the reveal outline all cover
the id's full territory.)

Everything above describes **"Region"** pin-target scoring, the original
behavior and still the default — the borderless map where the player is
simply correct if the pin lands inside the country being asked about. It's
what the **Countries** subject uses: name shown, no borders drawn, drop a
pin on where you think it is.

A follow-up wizard step (`gameWizard.js`'s `showPinTargetStep`, parallel to
multiple-choice's "how many options" step) offers **"Capital"** instead —
scoring the same pin drop against the target's exact capital point
(`capitalLatLng`, see "Data" below) rather than its shape. That step only
appears when the subject deals in capitals at all (`offersCapitalPinTarget`
checks the same `attributeKeys` scoping every other step uses, rather than
special-casing subject keys, so a future subject gets the right behaviour
for free). For **Capitals** both targets are meaningful — locate the
country whose capital this is, or pin the capital itself — so the choice is
offered. For **Countries** it isn't: the prompt is a country's *name*, and
"drop a pin on its capital" is a different game than the one the player
picked, so the step is skipped and `"region"` is used. Correctness itself changes, not
just the feedback: a pin can land inside the *right country* and still be
wrong under "Capital" scoring if it's too far from the capital
(`CAPITAL_CORRECT_RADIUS_KM`, 50km — roughly a large metro area's own
extent, tight enough to require actually knowing where the capital is, not
just the country, generous enough not to demand pixel-perfect clicking).
Reusing `QuizSession`/`attributes.js`'s plain `guessId === item.id`
`checkAnswer` unchanged (rather than teaching the engine a second,
distance-based notion of correctness) is what keeps this a purely
`inputs.js`-level concern: `onSelect` is called with `item.id` itself
when the pin's real distance to `capitalLatLng` is within the radius
(forcing a match), or — critically, *never* `null`, which specifically
means "no selection yet" and disables the Confirm button (`game.js`) — a
dedicated sentinel (`TOO_FAR_FROM_CAPITAL`) otherwise, guaranteed to never
equal a real item id, when the pin is nonetheless in the right country;
an actually-wrong country's own `containingId` still gets reported as-is
in that case, for the same reason (a genuinely wrong-but-definite guess,
not a pending one). `showResult` calls `map.revealCapitalDistance(item.
capitalLatLng)` instead of `revealBorderDistance` under this mode — real
`haversineKm` great-circle distance (not the border case's local tangent-
plane approximation, since a capital can be genuinely far from the pin,
where flattening the earth locally would start introducing real error),
plus a small `.capital-marker` at the capital's own exact point (there's
no country-outline reveal to imply where it is, the way "Region" mode's
`.country--correct` does) and a line to it — shown regardless of correct
or wrong, since the precise distance is worth seeing either way, unlike
"Region" mode's line (only drawn for a miss, since correct there always
means the pin was already inside, i.e. 0km).

Clicking the just-dropped pin again confirms immediately, the pin-mode
equivalent of map-click/multiple-choice's reclick-to-confirm. This is
decided **geometrically, inside the whole-map click listener itself**:
that handler already folds the click back into the home copy's own
coordinate space (step 3 above), so it simply measures the distance from
there to the current pin's projected position, scales it to screen px by
the live `transform.k`, and treats anything within `PIN_RADIUS_PX +
PIN_CONFIRM_PADDING_PX` as a confirm rather than a re-drop. One check,
before the pin-drop path runs.

It's worth recording why it is *not* an invisible clickable circle sitting
over the pin, which is the obvious design and was the original one. That
version put a `pinConfirmHitArea` element on the home copy — and the pin
the player actually sees is frequently *not* the home copy's. Every region
wraps now, and Asia's own default framing renders via a ghost copy with no
panning at all, so clicking the visible pin hit nothing and fell through to
"drop a new pin here". Cloning the circle into each ghost group didn't fix
it either: ghost groups are `pointer-events: none` wholesale, and the clone
had no class to re-enable it. Rather than keep chasing `<use>` shadow-tree
hit-testing semantics, the geometric test sidesteps hit-testing entirely —
it is automatically correct for the home copy and every ghost at once,
because the coordinate folding already normalized them. The element, its
ghost clone, its per-tick radius counter-scaling, its CSS, and the
`_pinConfirmClickInFlight` flag that existed to stop the confirm click from
also re-dropping the pin all went away with it; the handler just returns
early instead.

The confirming click still deliberately keeps bubbling out to `game.js`'s
root "click anywhere advances" listener, because `attemptConfirm` arms a
one-shot `suppressNextRootAdvance` flag expecting precisely that click to
arrive and consume it (see "Round state machine" below). An earlier version
called `stopPropagation()` here, which left the flag armed so it swallowed
the *next* click — the player's actual advance click — making a round cost
four clicks instead of three.

Clicking anywhere else on the map (not the pin) still just repositions
it, reported via `onSelect` again, exactly as before.

So a pin-drop round is three clicks: drop the pin, confirm (re-click the
pin without moving, or the Confirm button), advance (anywhere in the
round — the map including open sea, or the Next button).

The dropped-pin marker's own radius stays a constant on-screen size
regardless of zoom level, rather than scaling with the map like the pin's
raw SVG geometry otherwise would (it lives inside the same zoomed/panned
`<g>` as every country path). `vector-effect: non-scaling-stroke` — the
trick country borders use for the same problem — only applies to
*strokes*, not a circle's own radius, so `WorldMap`'s "zoom" handler
instead sets the marker's `r` attribute directly on every tick, to
`PIN_RADIUS_PX / transform.k`: at the default `k=1` this is just
`PIN_RADIUS_PX`, and at any other `k` the group's own scaling cancels it
back out to the same rendered size. (Style-sheet `r` is deliberately
*not* set for `.pin-marker` — SVG2 treats `r` as a CSS geometry property,
and a stylesheet value would win over the JS-set attribute, freezing the
marker at one size regardless of zoom.)

Only meaningful for a dataset with real geographic coordinates:
`gameWizard.js`'s `availableAnswerKinds` prunes `"map-pin"` back out of
`location`'s `answerKinds` list when `datasetMeta.projection ===
"identity"` (US states' pre-projected Albers topology has no lon/lat to
invert a click to) rather than the attribute itself knowing about
datasets, keeping `attributes.js` dataset-agnostic. Since answer type is
picked *before* region — and region can, for the Caribbean → US States
option, silently swap to a different (identity-projection) dataset
entirely — `showSubRegionStep`'s dataset-switch branch re-validates a
previously-picked `"map-pin"` back down to `"map-click"` at the point of
switching, rather than letting an already-made "identity" answer kind
choice carry through to a dataset it doesn't apply to.

`datasetSwitchSupportsCurrentAttrs` (`showSubRegionStep`'s `disabledFn`)
is the same idea applied to `flag`/`emblem`/`currency`/`region`: US
states carry none of them (`generate-us-states-data.mjs`'s schema is just
`{id, name, capital}`), so a question/answer pair chosen under Flags/
Emblems/Currencies — always including at least one of those four, since
each of those subjects' `attributeKeys` is just `name` plus one such fact
— would leave every state failing `isAskable`, an empty round pool, and
`QuizSession.currentItem` `undefined`. That reached `startGame`'s generic
try/catch and showed "Could not load game data" — not wrong exactly (the
*session* did fail to start), but actively misleading, since the data
loaded fine and the real cause (zero askable items) was invisible a step
earlier, exactly where a disabled option would have explained it instead.
Checked statically against `datasetMeta["us-states"].attributeKeys`
(datasets.js) — both already known at that point in the wizard, so unlike
`regionCount`'s own zero-count guard (which needs the *target* dataset's
items loaded, and deliberately doesn't load anything just to compute a
label — see its own comment), this needs no fetch to decide.

After a result, the option buttons (and the text-guess `<input>`) go
visually inert via a `locked`/`readOnly` flag their own handlers check,
*not* the native `disabled` attribute/property — see the round-state-
machine note above on why that distinction matters for "click anywhere
advances."

### Round state machine (`ui/game.js`)

Each round is `answering -> result`, driven by one button (`.action-button`)
that's relabelled rather than swapped:

1. **answering** — prompt shown, button reads "Confirm" and is disabled
   until `onSelect` reports a non-null value. A per-round stopwatch
   (`.game-timer`) starts ticking here.
2. Confirm (button click, Enter in a text field, or re-clicking the
   selected country) calls `session.submitAnswer(selection)`, stops the
   timer and records the elapsed time, tells the widget to render
   correct/incorrect feedback, and flips to **result** — button now reads
   "Next" (or "See Results" on the last round).
3. **result** — clicking the button, *or clicking anywhere else in the
   round* (the map, the prompt, empty space — checked via a single click
   listener on the round's root element that ignores clicks inside the
   button), advances to the next round or the summary screen.

Two guard flags on that root-level "click anywhere" listener, both earned
by a real bug caught in testing:

- `active` — false once the round has been torn down (summary or exit), so
  a click that starts a summary/menu transition can't also re-fire
  "advance" on now-detached DOM mid-bubble.
- `suppressNextRootAdvance` — set for exactly one click by `attemptConfirm`.
  When confirmation happens via a click that *isn't* on the action button
  (re-clicking the selected country), that same click event goes on to
  bubble up to this listener; without the flag, one click would both
  confirm and immediately advance, and the result would never actually be
  visible. Confirming via the button doesn't need this (already excluded
  by the "not inside the button" check) but setting the flag unconditionally
  is harmless.

For "click anywhere else" to actually include the answer widget's own
now-inert controls (a multiple-choice button, a text-guess input) after a
result, those controls must never become natively `disabled` — a disabled
element doesn't dispatch a click event at all in a real browser, which
would silently swallow the click instead of letting it bubble to this
listener. Both widgets instead track their own `locked`/`readOnly` state
(see "Widget registries" below) and rely on their own click/input handlers
no-op'ing once locked, rather than the DOM refusing to fire the event in
the first place.

The end-of-game summary shows total and average time alongside the score
and per-round breakdown.

**Layout**: `.game-screen` is `header` + `.round-area` (prompt, answer,
feedback) — the action button moved into the header (between the timer
and Back to Menu, positioned via two independent `margin-left: auto`
declarations that split the row's leftover space) so it reads as one of
the round's meta-controls rather than something separated from
progress/score/timer by the whole prompt+map. `.round-area` exists
specifically to keep prompt/answer/feedback grouped as *one visual unit*
regardless of how tall the screen is: it's the flex-growing child (not
`.answer-area` directly, the way it used to be), with `justify-content:
center` centering its three children as a group whenever none of them is
itself flex-growing. That "whenever" is real, not incidental — exactly
one of `.prompt-area`/`.answer-area` gets its own `flex: 1` via a
`--map` modifier class (`isPromptMap`/`isAnswerMap` in `game.js`,
checking `questionAttr.promptKind === "map-highlight"` / a `map`-prefixed
`resolvedAnswerKind`), and only when a map is actually on that side —
question and answer are always different attributes, so at most one side
is ever a map. When one is, it fills the round-area on its own and
`justify-content: center` becomes moot, same as before; when neither is
(most Flags/Emblems/Currencies/Region rounds), nothing flex-grows and the
whole small cluster centers together instead of `.answer-area` alone
claiming the full remaining screen height regardless of how little it
actually contained. That specific gap was reported directly: a small
answer widget (one text input) sitting far above a feedback line that had
landed at the very bottom of a tall screen, both visibly distant from the
flag prompt just above them — `.answer-area`'s flex:1 had always
consumed 100% of the leftover space no matter its own content's size,
pushing every *sibling* below it (`.feedback-area`) down with it, and
this pairing (an image prompt + a small text/picture answer, neither a
map) had simply never come up before Flags/Emblems/Currencies existed —
every earlier subject either paired a map with something small (and
wanted exactly this "big map, small sibling" split) or paired two small
things where the resulting sparseness went unnoticed. `WorldMap`'s own
`.world-viewport` already carries its own internal `min-height`, so the
`--map` modifiers' own floors (480px prompt-side, 640px answer-side) are
close to redundant there — kept anyway so a map doesn't rely solely on
that inner rule to stay big. `mapExplore.js` reuses `.answer-area` too
but has no prompt/answer split to be conditional about (the whole screen
is always a map) — `.explore-area` carries its own unconditional
`flex: 1` rather than needing a `--map` class.

## Data

Generated by `scripts/generate-data.mjs` (`npm run generate-data`) from
three upstream npm packages (installed as `devDependencies`, not shipped
at runtime):

- **world-countries** (MIT) — name, capital, region, lat/lng, flag emoji,
  ISO codes, keyed by `ccn3` (ISO 3166-1 numeric).
- **world-atlas** (ISC) — topojson world map at 50m resolution, country
  features keyed by the same `ccn3` numeric id.
- **cities.json** (CC-BY-4.0, GeoNames-derived — the one non-permissive-
  license source this project uses; only the lat/lng *values* it
  contributes end up in the shipped data, not the package itself) —
  ~171,000 world cities with lat/lng, keyed by ISO 3166-1 alpha-2 country
  code. Used only to resolve each country's `capitalLatLng` (see below) —
  world-countries' own `latlng` field is a rough country centroid, not
  the capital's actual location (Australia's `latlng`, for instance, sits
  in central Australia, nowhere near Canberra).

`capitalLatLng` is resolved by joining each country's own `capital` name
(from world-countries) against cities.json's entries for that same
country code, after normalizing both (accents/case-folding, a `city of `
prefix strip for entries like "City of San Marino"/"City of Victoria"
[Hong Kong], `st.`/`st ` → `saint` for "St. George's"[Grenada]/"St. Peter
Port"[Guernsey], apostrophe variants stripped for "Sana'a"[Yemen]/
"Nuku'alofa"[Tonga]). This resolves the vast majority of countries
automatically; a small `CAPITAL_LATLNG_OVERRIDES` table (keyed by
`name.common`, checked *before* the join so it always wins over an
otherwise-ambiguous case) covers the handful cities.json doesn't resolve
by name — Myanmar (different transliteration, "Nay Pyi Taw"), Western
Sahara ("Laayoune"), Kiribati ("Tarawa", not "South Tarawa"), South
Georgia (no separate entry for its capital, King Edward Point — Grytviken,
the only real settlement, sits right next to it), British Indian Ocean
Territory (Diego Garcia isn't in cities.json at all — public-knowledge
coordinates), and the United States (Washington, D.C. specifically, not
one of the many other US cities also named Washington a plain join would
ambiguously match). Somaliland/Northern Cyprus/Kosovo (the hand-curated
extra territories below) reuse their own already-set `latlng` directly as
`capitalLatLng` rather than joining at all — Somaliland's and Northern
Cyprus's `latlng` were already, in practice, their capitals' own precise
coordinates (verified directly against each real-world value, not
assumed); Kosovo's is world-countries' own centroid, not Pristina's
coordinates specifically, but close enough given how small Kosovo's whole
territory is. The generator logs any country with a capital but no
resolved `capitalLatLng` after both the join and the override table, so a
future upstream data change that breaks the join surfaces immediately
rather than silently shipping a `null`.

The script joins world-countries and world-atlas on `ccn3` and writes `public/data/countries.json`
(235 standard countries with both attribute data *and* a map shape) and
`public/data/world-50m.json` (the full topology — patched, see below).

Five map shapes originally have no ISO numeric id, so never join by `ccn3`.
Two of them aren't real governed places (Indian Ocean Ter., an
uninhabited administrative territory; Siachen Glacier, a literal glacier /
military dispute zone) and stay excluded from `countries.json` entirely —
rendered on the map, permanently muted, never playable under any setting.
The other three are real, populated, partially-recognized states, hand-
wired in and tagged `isExtraTerritory: true` in `countries.json` for
provenance — included whenever the sovereignty step's "All" is picked,
excluded by "All Sovereign" (see "Sovereignty" above):

- **Kosovo** — `world-countries` actually has full data for it already
  (name, capital, region, flag emoji, ...), it's just missing `ccn3`.
  Joined by matching the topology feature's name instead, using Kosovo's
  own `cca3` ("UNK") as its id.
- **Somaliland**, **Northern Cyprus** — not in `world-countries` at all.
  Hand-curated in `generate-data.mjs` from public knowledge (name,
  capital, region/subregion, approximate coordinates), since no upstream
  package has them. Synthetic ids ("SML", "XNC"); fields with no
  real/stable value (ISO codes, flag emoji — neither has an assigned
  Unicode flag) are left `null` rather than guessed.

In all three cases the script patches the matching topology geometry's
`id` directly (by matching on `properties.name`) before writing
`world-50m.json`, so the map and the item data always agree on the id —
`WorldMap`'s `playableIds` gate (see "Map" above) is what actually decides
whether they're interactive in a given game, not their presence in the
topology.

Re-run `npm run generate-data` after bumping either package, or to change
`MAP_RESOLUTION` in the script (`110m` coarse / `50m` current / `10m` fine
but ~3.6 MB).

**Flags, emblems, currencies.** One more devDependency (`coat-of-arms`,
MIT) supplies *both* images, each keyed by ISO 3166-1 alpha-2 (`cca2` —
already on every record above; its flags folder is keyed lowercase, its
coats folder uppercase — the only asymmetry between the two):

- **Flags** — `coat-of-arms`'s own `dist/flags/4x3/`, 271 entries (235
  used, of 237 — missing Somaliland/Northern Cyprus, which have no `cca2`
  at all to key by, plus Saint Helena, Ascension and Tristan da Cunha,
  below). This *replaced* an earlier flag source, `country-flag-icons` —
  dropped after its flags turned out to be simplified/inaccurate for
  anything with real detail: Mexico's coat of arms (eagle, cactus,
  serpent) reduced to a vague blob, Brazil's globe missing its stars and
  "ORDEM E PROGRESSO" motto entirely. Fine for a small UI icon; wrong for
  a quiz where the actual design is the point. Verified the replacement
  directly (rasterized and looked, not assumed) against several flags
  with real detail to check — Mexico's eagle, Brazil's stars and motto,
  Nepal's actual double-pennant shape (not squished into a rectangle),
  Turkmenistan's carpet stripe, Saudi Arabia's calligraphy and sword —
  all correct. Later audited exhaustively (all 236 then-used flags,
  rendered as labeled contact sheets and checked by eye): one more
  mistake turned up, upstream in the package itself rather than in this
  script's lookup — `sh.svg` (Saint Helena) is byte-identical to `gb.svg`
  (the UK) but for its `id` attribute, i.e. a plain Union Jack mislabeled
  as this territory's own (real: a Blue Ensign with a shield charge on
  the fly). Confirmed the only such case by hashing every flag in the
  package with `id` normalized out and grouping matches — the other
  duplicate-hash groups it turned up (France's territories, Heard Island
  and McDonald Islands/Australia) are legitimately identical, not bugs.
  `generate-data.mjs`'s `MISLABELED_FLAG_CODES` now excludes `SH`
  specifically, leaving `flagUrl: null` there (same "leave null rather
  than guessed" policy as any other unreliable field) rather than
  hand-drawing a substitute of uncertain accuracy — `country-flag-icons`,
  the dropped source above, is no longer installed, so there's nothing
  else local to fall back to for just this one territory.
- **Emblems** — the same package's `dist/coats/`, 211 entries (~206
  used, of 237 — real coverage gaps, not a bug: Cuba, Iran, Singapore,
  Türkiye, Tanzania, and ~30 others have no entry in the source package
  at all).
- **currency** is plainer than either: world-countries' own `currencies`
  field (keyed by ISO 4217 code, `{name, symbol}`) already has this data
  for nearly every country — `primaryCurrencyName()` just takes the first
  entry's name (a country can rarely list more than one; picking
  consistently beats joining multiple names together for a fact meant to
  have one clean answer).

Neither image is shipped as-is: both are real, detailed SVGs — flags up
to ~180KB, emblems up to just under 2MB *each* (one alone would outweigh
the entire map topology) — so each is rasterized once, at generate time,
to a fixed-size PNG (`FLAG_PX` 320×240, matching flags' own 4:3
convention; `EMBLEM_PX` 240×240, matching emblems' typical shield/
circular shape) via the system `rsvg-convert` binary (librsvg — this
project's own visual-verification tooling already depended on it;
regenerating `public/data/flags+emblems/` is what makes it a *required*
dependency of this script, not merely a development convenience) —
shrinking every file to a few KB–tens of KB. `rsvg-convert`'s default
`preserveAspectRatio` fits each source's own shape *inside* its box
rather than stretching it, so neither box needs to exactly match its
image's real proportions — a non-square emblem, or Nepal's non-
rectangular flag, just ends up letterboxed within it, not distorted.

A country missing an asset gets `flagUrl`/`emblemUrl: null` — handled
exactly like a missing `capital` already is (see "Attributes" above):
excluded from that specific attribute's rounds via `isAskable`
(gameWizard.js), rendered normally everywhere else. The generator logs
exact coverage counts and every country missing an emblem, the same way
it already logs missing `capitalLatLng`s, so a future upstream change
that shrinks coverage further is visible immediately rather than
silently shipping more `null`s. Kosovo (the hand-curated extra territory
above) resolves flag/emblem/currency through this same path via its own
`cca2`/`currencies` (both of which `world-countries` already has for it);
Somaliland/Northern Cyprus don't (no `cca2` to key by) and are hand-set —
Somaliland's own unrecognized shilling, Northern Cyprus using Turkey's
lira — with `flagUrl`/`emblemUrl` left `null`, consistent with their
existing `flagEmoji: null`.

**US states** come from a separate script, `scripts/generate-us-states-data.mjs`
(`npm run generate-us-states-data`), off the `us-atlas` package (ISC,
same maintainers as `world-atlas`) — see "Map" above for the pre-projected
topology / why the raw one wasn't used. Output is minimal (`{ id, name }`
per state, no capital/area/etc. — nothing currently reads more than that;
easy to extend when a `capital` attribute exists) at `public/data/
us-states.json` + `us-states-topology.json`.

**Slovenia** comes from `scripts/generate-slovenia-data.mjs`
(`npm run generate-slovenia-data`), which downloads its sources into
`node_modules/.cache/slovenia/` once:

- **SURS SiStat** 05C5003S — population of every settlement (naselje) on
  1 January of the latest year, keyed by its 6-digit code (3 digits
  municipality + 3 settlement); H232S — which are officially urban
  (*mestna naselja*, 104). Settlements split between municipalities
  ("Grobelno - del") are merged back into one, populations summed.
- **Points**: GURS's settlement register needs registration, so each
  settlement is matched by name to a **GeoNames** place (CC BY 4.0) lying
  inside its municipality (or within 2 km of it — GISCO's 1:1M borders are
  generalised), **Wikidata** (CC0) as the fallback. A match on a place's
  own name beats one on an alternate name, and no two settlements take the
  same source point. SURS abbreviates long names ("Lenart v Slov.
  goricah"); `EXPANSIONS` writes them out, the short form stays accepted
  when typed. Today every settlement with a population figure gets a
  point (one without would be dropped and logged; more than 40 stops the
  script); the two SURS lists without a figure (Košaki, Razbore-K. o.
  Poljane) are left out. ~15 neighbouring pairs share one rounded GeoNames
  point (logged, harmless at a 5 km pin radius).
- **Display names are unique**: a repeated name gets its municipality,
  "Brezje (Radovljica)", except the municipality's namesake ("Jesenice";
  the village is "Jesenice (Brežice)"). Bilingual names show the Slovene
  part ("Koper"), the rest is an alias.
- **Shapes**: Eurostat GISCO LAU 2024 (212 municipalities) and NUTS 2024
  level 3 (12 statistical regions; © EuroGeographics). Regions are
  *merged from* municipalities (NUTS only says which region each is in),
  so the two layers share arcs. One topology, two objects,
  `municipalities` and `regions`; projection `slovenia` (transverse
  Mercator on 15°E, as the national grid).
- `slovenia-towns.json` is rows, not objects (~330 KB instead of ~1 MB —
  the host doesn't gzip JSON); `datasetMeta["si-towns"].parse` expands it.

Three datasets use it — `si-towns`, `si-municipalities`, `si-regions` —
reached from the **Slovenia** subject, which has `children` (the wizard
asks which one). Towns are the first *point* dataset (`pointItems`): each
town's `featureId` is its municipality, which is what game.js frames on
and makes playable (the whole chosen region's municipalities, not just
the ones with a town in range). New pieces for it:

- Attribute `point` (prompt `map-point`: a marker over the municipality
  map, framed on the region, never zoomed to the town; answer `map-pin`
  with `pinTarget: "point"`: right within `pinRadiusKm`, 5 km). Attribute
  `municipality` (shared, like `region`). `region:point` and
  `municipality:point` are incompatible pairs, and `map-region-click`
  is pruned for point datasets (no shape per town to click).
- Region filter per dataset: `regionsKey: "slovenia"` → `slovenianRegions`
  (All of Slovenia + 12) in regions.js, via `regionsFor(meta)`.
- `populationFilter`: a step after the region (ui/populationStep.js) —
  two-handled slider on a log-ish ladder (0 … 100,000, no limit), presets
  (Cities 10k+, Large towns 5k+, Official towns, Towns 2k+, Big villages
  1k+, Villages 100–1,000, Hamlets under 100, Everything) with their
  counts, an official-towns-only switch, and a round count (10/20/50/All).
  The choice is remembered in localStorage (`geo-quiz-population`). It
  reaches startGame as `itemFilter` + `roundCount` (QuizSession already
  took a roundCount).
- `describe(item)` on a dataset adds a facts line under each result
  (population, official town, municipality, region).

## Current scope (v1)

- Home screen with three destinations: Games, Map (free-explore), Settings.
- Games flow: subject (only Countries built; Capitals/Flags/Emblems/
  Currencies/Cities listed as "coming soon") → question type → answer
  type (→ how to answer, for name: type it or multiple choice, for
  location: select a region or drop a pin → how many options, 2–6, if
  multiple choice, or region-vs-capital scoring, if drop a pin) → region
  (Europe/Asia/Oceania/World directly, or
  Africa/America via a sub-region screen: North America/South America/
  Caribbean/**US States**) → sovereignty (All / All Sovereign — skipped
  for US States, which has no such concept) → play. Every region and
  sovereignty option shows the item count it'd leave you with ("All
  (236)", "Europe (54)"). Every step is its own screen with Back
  navigation all the way to home.
- Two datasets: world countries (235 standard + 3 opt-in extra territories
  under "All") and US states (50 states + DC, reached via Region → America
  → US States rather than the Subject step — see "Regions" above). Within
  a dataset every region shares one and the same map: picking a region
  greys out everything outside it and opens the view zoomed to it, rather
  than cropping the map down (see "Map" above).
- Two attributes: name, location. Four answer styles across them: type
  the name, pick the name from 2–6 multiple-choice options, select a
  region, or drop a pin on a borderless map (reveals a distance figure on
  confirm, scored against either the target's region or its exact capital
  point — a follow-up choice specific to pin-drop, see "Pin drop" above;
  not offered for US states, see "Widget registries" above). Two mode
  pairs: name→location (select the region, or drop a pin) and
  location→name (typed or multiple choice).
- Select → confirm → result → next round flow: pick a country, a text
  guess, a multiple-choice option, or a pin location, confirm via the
  button, Enter, or re-clicking the same selection (pin drop has no
  reclick shortcut — repositioning is just another click), see the
  result, then advance via the button or by clicking anywhere.
- Tiny countries get a small invisible click target so they're actually
  clickable/selectable at normal zoom; overlapping ones (dense clusters
  like the Lesser Antilles) are split along their Voronoi boundary so
  neither steals the other's clicks.
- Serbia/Kosovo's shared border renders dashed, flagging it as disputed
  rather than an ordinary international border.
- Map supports scroll/pinch/drag zoom (double-click-to-zoom disabled); a
  persistent Settings preference controls whether zoom carries over
  between rounds (default) or resets every round. An unrestricted World
  view scrolls infinitely left/right (wraps around rather than stopping
  at the antimeridian) — a continent-cropped view or the US states map
  don't, since neither tiles into a seamless loop.
- Per-round timer, total/average time shown in the end-of-game summary.
- A game always covers every item currently in play (all of the chosen
  region, or all ~234/237 in World mode) — no fixed round count.
- Map (free-explore): the whole world, every item clickable including
  extra territories, click a country to see its name — no quiz mechanics.

## Possible next steps (not yet built)

- More attributes: flag (needs an `image` prompt widget) — and the other
  four remaining subjects already listed (disabled) in the subject step
  (capital is done; Countries and Capitals both play against it).
- A multiple-choice variant for `location` (show N candidate countries,
  pick which one matches the prompt) — not built; today multiple choice
  only exists for `name`.
- Extra-territories-style per-item nuance for US states (none needed yet
  — all 51 features are uniformly playable, no disputed/excluded ones).
- Configurable round count in the wizard (opt back into a shorter game).
- A time limit / countdown mode, as opposed to the current untimed
  stopwatch (which only measures, never penalizes).

## Project conventions

- **Docs**: four markdown files, each with a distinct job — this one
  (design/overview), `LOG.md` (chronological history of what changed and
  why), `MISTAKES.md` (process lessons: what went wrong while getting
  there, and the verification techniques that worked — read it before a
  debugging round), and `README.md` (the outward-facing project intro).
  Don't add further `.md` files; extend these instead.
- **Archiving**: after a significant change, snapshot the project with
  `npm run archive -- <short-label>` (or `scripts/archive.sh
  <short-label>`). This tars the whole project (excluding `node_modules`,
  `dist`, `archive`) into `archive/<timestamp>_<label>.tar.gz` and prunes
  down to the 10 most recent snapshots automatically.
- **Release scripts** (`scripts/git-push.sh`, `scripts/deploy.sh`,
  `scripts/push-deploy.sh`, `scripts/archive-p-d.sh`): the three mechanical
  action sequences this project repeats — "push", "push and deploy",
  "archive, push, and deploy" — each collapsed into one script instead of
  a hand-typed add/commit/push (+ trigger/watch the Actions run) sequence
  every time. `git-push.sh "message"` stages everything (`.gitignore`
  already keeps `archive/`, `node_modules`, `dist` out of it), refuses to
  commit anything whose staged path *looks* like a credential (`.env`,
  `secret`, `credential`, `.pem`, `id_rsa` — a blunt safety net, not a
  substitute for actually looking), commits, and pushes. `deploy.sh`
  triggers the GitHub Actions deploy workflow by hand and waits for it
  to finish, reporting pass/fail rather than firing-and-forgetting.
  `watch-deploy.sh` instead waits for the deploy a push already started.
  `push-deploy.sh`/`archive-p-d.sh` just sequence these (and
  `archive.sh`) — no logic of their own.

## Deployment

Live at `zigakorosak.com/geoquiz/`, deployed from GitHub to Namecheap
shared hosting (cPanel): `.github/workflows/deploy.yml` builds the site
(Node runs in the Action, not on the shared host — cPanel hosting doesn't
reliably have a usable npm/build setup) and FTPS-uploads `dist/`.
Every push to `main` deploys automatically, except pushes that only
change `.md` files (changed 2026-10-30; it used to be manual only). It
can also be run by hand from the Actions tab ("Deploy to Namecheap" →
"Run workflow") or `gh workflow run "Deploy to Namecheap"`.

`vite.config.js` sets `base: "/geoquiz/"` to match — this is what makes
both the built `<script>`/`<link>` tags in `index.html` and the
`import.meta.env.BASE_URL`-prefixed data fetches in `core/datasets.js`
resolve to `/geoquiz/...` instead of the domain root. If the deploy path
ever changes (different subdirectory, domain root, a subdomain), this is
the one line that needs to change to match.

**Secrets** (GitHub → repo → Settings → Secrets and variables → Actions):
`FTP_SERVER`, `FTP_USERNAME`, `FTP_PASSWORD`, for a cPanel FTP account
scoped to `public_html/geoquiz` specifically rather than the main
full-access login (a leaked secret then only exposes that one
subdirectory). Two non-obvious gotchas hit while setting this up the
first time, worth knowing if it ever needs redoing on a different host:

- The hostname cPanel's "Configure FTP Client" panel suggests
  (conventionally `ftp.<domain>`) isn't guaranteed to actually resolve —
  it didn't here (confirmed with `nslookup`/`getent hosts`, genuine
  `NXDOMAIN`). The bare domain resolved fine and works just as well for
  FTP, since the same server handles both.
- `server-dir` in the workflow is relative to the **FTP account's own
  login root**, not the server's filesystem root or the domain's document
  root. If that account's root is already scoped to a subdirectory (check
  cPanel's FTP Accounts "Path" column), `server-dir` should just be `./`
  — setting it to the same subdirectory path again nests a duplicate
  copy inside itself.

Secrets are write-only once saved (not visible again to anyone, including
repo admins, only to the Action at run time) — there's no way to double-
check a value after the fact except by watching whether the next deploy
run succeeds.

## Offline and installing

`public/manifest.webmanifest` + icons make it installable (standalone,
`#10141c`); `icon-maskable.svg` at the repo root is the source of the
maskable and Apple icons, the others are rendered from `favicon.svg`.
`public/sw.js` (registered from `main.js`, production builds only):

- **Page** (navigations to `./` or `index.html` only): network-first, 3 s
  timeout, cache when offline or on an HTTP error — an online launch
  always gets the latest deploy. Each fresh page caches the hashed
  `assets/*` it references *before* replacing the cached page (so a
  half-uploaded deploy can't leave a page without its scripts), then drops
  old ones.
- **`assets/*`**: cache-first (hashed names never go stale).
- **`data/*.json`**: network-first like the page (same names across
  deploys, regenerated alongside the code that reads them), all ten
  precached at install (~1.5 MB) so every map works offline from the first
  visit.
- **`data/flags/`, `data/emblems/`** (~14 MB): cached when first shown,
  then stale-while-revalidate; not precached, so offline image rounds only
  have the images already seen.

Bump `VERSION` in `sw.js` when the icons, favicon or manifest change
(they're cached once, at install).

## Environment notes

- npm was not installed on this machine initially (only the `nodejs`
  system package); it was installed via `pacman -S npm` after a mirror
  refresh (`pacman -Syyu`).
- No headless browser (chromium-cli, Claude-in-Chrome, or a system
  Chromium/Chrome binary) is available in the assistant's sandbox, so UI
  changes have been verified via `npm run build`, the dev server's raw
  HTTP responses, Node-level logic smoke tests, and (for `game.js`'s DOM
  event wiring specifically) throwaway jsdom scripts simulating clicks —
  **not** a real rendered browser, so nothing about actual visual layout,
  CSS, or real touch/pinch gestures has been confirmed. Open
  `http://localhost:5173` (or `npm run dev`) yourself to check those,
  especially the zoom gesture on an actual phone.
