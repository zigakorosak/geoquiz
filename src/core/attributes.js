// The attribute registry is the data-driven core of the game.
//
// Every quizzable fact about an item (a country's name, its location, its
// capital, later its flag, ...) is described here exactly once: how to show it
// as a *question* (prompt) and how to collect + check it as an *answer*.
// The menu, the round engine, and the game screen all read this registry —
// none of them know about "name" or "location" specifically, so adding a
// new attribute (e.g. "capital") never requires touching them.
//
// An attribute's `promptKind` / `answerKinds` reference a renderer/input
// widget registered in src/ui/prompts.js / src/ui/inputs.js. Multiple
// attributes can share the same widget (e.g. "name" and, later, "capital"
// both use the "text-guess" input). `answerKinds` is a list, not a single
// value, because one attribute can support more than one way to answer
// with it (typing "name" vs. multiple choice); the wizard shows a picker
// between them when there's more than one, and auto-selects the only one
// when there's just one (e.g. "location" only has "map-click").

function normalizeText(value) {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // strip accents
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Other names a player might type for a language than the one the data
// uses (generate-data.mjs's languageNames) — keyed by the data's name.
const LANGUAGE_ALIASES = {
  Slovene: ["Slovenian"],
  Persian: ["Farsi"],
  "Norwegian Bokmål": ["Norwegian", "Bokmal"],
  "Norwegian Nynorsk": ["Norwegian", "Nynorsk"],
  Filipino: ["Tagalog"],
  Maldivian: ["Dhivehi"],
  Kirundi: ["Rundi"],
  Chewa: ["Chichewa"],
  Burmese: ["Myanmar"],
  Khmer: ["Cambodian"],
  Greenlandic: ["Kalaallisut"],
  Chinese: ["Mandarin"],
  Malay: ["Malaysian"],
  Sami: ["Saami"],
};

export const attributes = {
  name: {
    key: "name",
    label: "Name",
    canBePrompt: true,
    canBeAnswer: true,
    promptKind: "text",
    answerKinds: ["text-guess", "multiple-choice"],
    getValue: (item) => item.name,
    // `aliases` (optional, per item) are other accepted spellings — China's
    // provinces display as "Guangdong (广东, Guǎngdōng)" but accept a typed
    // "Guangdong", "Guǎngdōng"/"guangdong" or "广东" too. normalizeText
    // strips everything but a-z/0-9, which would reduce Chinese characters
    // to an empty string, so a trimmed exact comparison covers those, and
    // an empty normalized guess never matches anything.
    checkAnswer: (guess, item) => {
      const g = normalizeText(guess);
      const raw = String(guess).trim();
      return [item.name, ...(item.aliases ?? [])].some(
        (n) => (g !== "" && g === normalizeText(n)) || (raw !== "" && raw === n)
      );
    },
    formatAnswer: (item) => item.name,
  },
  capital: {
    key: "capital",
    label: "Capital",
    canBePrompt: true,
    canBeAnswer: true,
    promptKind: "text",
    answerKinds: ["text-guess", "multiple-choice"],
    getValue: (item) => item.capital,
    checkAnswer: (guess, item) => normalizeText(guess) === normalizeText(item.capital),
    formatAnswer: (item) => item.capital,
  },
  location: {
    key: "location",
    label: "Location on the Map",
    canBePrompt: true,
    canBeAnswer: true,
    promptKind: "map-highlight",
    // "map-pin" (drop a pin on a borderless map, scored on which country's
    // shape it lands in) only makes sense for datasets with real
    // geographic coordinates — gameWizard.js prunes it back out for a
    // dataset using a pre-projected "identity" projection, where there's
    // no lon/lat to invert a click to. (No current dataset is one — US
    // states were, until they moved to a runtime Albers USA projection.)
    answerKinds: ["map-click", "map-pin"],
    getValue: (item) => item.id,
    checkAnswer: (guessId, item) => guessId === item.id,
    formatAnswer: (item) => item.name,
  },
  // A town's place on the map — a point, not a shape (Slovenian towns,
  // datasets.js). Shown as a marker over the municipality map; answered by
  // dropping a pin, right within the dataset's `pinRadiusKm` of the town
  // (inputs.js's map-pin, `pinTarget: "point"`). Correctness is by item
  // identity like location: the pin widget reports the town's id when the
  // pin is close enough.
  point: {
    key: "point",
    label: "Location on the Map",
    canBePrompt: true,
    canBeAnswer: true,
    promptKind: "map-point",
    answerKinds: ["map-pin"],
    pinTarget: "point",
    getValue: (item) => (item.latlng ? item.id : null),
    checkAnswer: (guessId, item) => guessId === item.id,
    formatAnswer: (item) => item.name,
  },
  // Which municipality a town is in. Shared by many towns (Ljubljana's
  // has 30-odd settlements), so as a question it reads "a town in …" and
  // QuizSession accepts any of them, like region and currency.
  municipality: {
    key: "municipality",
    label: "Municipality",
    canBePrompt: true,
    canBeAnswer: true,
    promptKind: "text",
    answerKinds: ["text-guess", "multiple-choice"],
    placeholder: "Type the municipality...",
    getValue: (item) => item.municipality,
    checkAnswer: (guess, item) => normalizeText(guess) === normalizeText(item.municipality),
    formatAnswer: (item) => item.municipality,
  },
  currency: {
    key: "currency",
    label: "Currency",
    canBePrompt: true,
    canBeAnswer: true,
    promptKind: "text",
    answerKinds: ["text-guess", "multiple-choice"],
    getValue: (item) => item.currency,
    checkAnswer: (guess, item) => normalizeText(guess) === normalizeText(item.currency),
    formatAnswer: (item) => item.currency,
  },
  // A country's official languages — all of them (Switzerland has four),
  // shown together as one value ("French, German, Italian, Romansh"), so as
  // a question it reads as "the country whose official languages are …".
  // Like currency it's shared ("Spanish" alone fits 20-odd countries), and
  // QuizSession's consistent-set check accepts any of those.
  //
  // As an answer, typing any ONE of the country's languages counts (no one
  // should have to list all eleven of South Africa's); a multiple-choice
  // option is the whole list, which matches as itself. `typeableValues`
  // feeds text-guess's suggestions one language at a time instead of the
  // lists, and is also what inputs.js uses to keep a distractor that would
  // count as right (Switzerland's question offering "French") off the
  // options.
  language: {
    key: "language",
    label: "Languages",
    canBePrompt: true,
    canBeAnswer: true,
    promptKind: "text",
    answerKinds: ["text-guess", "multiple-choice"],
    getValue: (item) => (item.languages?.length ? item.languages.join(", ") : null),
    typeableValues: (item) => item.languages ?? [],
    placeholder: "Type a language...",
    checkAnswer: (guess, item) => {
      const g = normalizeText(guess);
      if (g === "" || !item.languages?.length) return false;
      const names = [item.languages.join(", "), ...item.languages.flatMap((l) => [l, ...(LANGUAGE_ALIASES[l] ?? [])])];
      return names.some((n) => normalizeText(n) === g);
    },
    formatAnswer: (item) => item.languages.join(", "),
  },
  // The broad continent (world-countries' own `region` — "Europe",
  // "Africa", "Americas", "Asia", "Oceania" — "Antarctic" never occurs in
  // the shipped data: everything filed under it is excluded outright at
  // generation, see generate-data.mjs's EXCLUDED_REGION), not the finer
  // `subregion` ("Western Europe" etc.) core/regions.js's own region
  // *filter* step matches against — a distinct concept from that step
  // despite the shared name: this is a quizzable fact about one item
  // ("what continent is Peru in"), that step is which items are in play
  // at all. Every item has one (unlike capital/currency/flag/emblem, no
  // gaps to worry about), so its widgets are the simplest here: reuses
  // text/text-guess/multiple-choice wholesale, same as currency.
  //
  // A question attribute's value doesn't have to pin down one exact item
  // for every possible *answer* to make sense of it — it only has to for
  // whichever answer is actually paired with it. Region genuinely doesn't
  // identify one country (only 5 values shared across all 234 — Africa
  // alone covers 58), so "Europe — pick its flag" has no well-defined
  // correct picture and "Europe — pick its capital" has no well-defined
  // correct one either; but "Europe — name a country here" (typed/
  // multiple-choice) or "Europe — click it on the map" are both perfectly
  // fine, coarser-grained questions that were never claiming to identify
  // a specific country in the first place. So the fix isn't disallowing
  // region as a question (tried that; overcorrected — it disallowed the
  // fine pairings along with the broken one). It's two pieces:
  // `gameWizard.js`'s `answerAttributesFor` excludes specifically `flag`/
  // `emblem` as *answers* to a `region` question, and QuizSession
  // (core/engine.js) actually implements the coarse semantics for the
  // pairings that remain — a guess is accepted when it's a right answer
  // for ANY item consistent with the shown question value, not only the
  // one the engine happened to sample (naming any European country
  // counts for "Europe", not just the hidden pick), with the choice
  // widgets (inputs.js) excluding consistent items from their distractor
  // pools so a round never shows two "correct" options.
  region: {
    key: "region",
    label: "Region",
    canBePrompt: true,
    canBeAnswer: true,
    promptKind: "text",
    // "map-region-click" (inputs.js) is location's map-click widget with a
    // coarser correctness check: click any country, and it's right iff
    // *that country's own region* matches the target's — not "the same
    // country", the way map-click's location check works. Reports the
    // clicked country's region string via onSelect, so it reuses this
    // attribute's own checkAnswer unchanged (string comparison, exactly
    // like text-guess/multiple-choice's guesses already go through).
    answerKinds: ["text-guess", "multiple-choice", "map-region-click"],
    getValue: (item) => item.region,
    checkAnswer: (guess, item) => normalizeText(guess) === normalizeText(item.region),
    formatAnswer: (item) => item.region,
  },
  // flag/emblem share everything but which URL field they read and their
  // label — both are "show a picture, name (or pick) the country" facts,
  // never typeable, so their only answerKind is "picture-choice" (a new
  // image-grid input, inputs.js) rather than text-guess/multiple-choice.
  // Correctness is checked by *item identity* (`guessId === item.id`),
  // the same as "location" — not by the URL string — since the thing
  // being asked is fundamentally "which country is this", regardless of
  // which fact (shape, flag, emblem) was used to ask it.
  flag: {
    key: "flag",
    label: "Flag",
    canBePrompt: true,
    canBeAnswer: true,
    promptKind: "image",
    answerKinds: ["picture-choice"],
    getValue: (item) => item.flagUrl,
    checkAnswer: (guessId, item) => guessId === item.id,
    formatAnswer: (item) => item.name,
  },
  emblem: {
    key: "emblem",
    label: "Emblem",
    canBePrompt: true,
    canBeAnswer: true,
    promptKind: "image",
    answerKinds: ["picture-choice"],
    getValue: (item) => item.emblemUrl,
    checkAnswer: (guessId, item) => guessId === item.id,
    formatAnswer: (item) => item.name,
  },
};

export function resolveAttributes(keys) {
  return keys.map((key) => attributes[key]);
}
