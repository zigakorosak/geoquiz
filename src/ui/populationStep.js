// Wizard step for Slovenian towns (datasets.js `populationFilter`): which
// places by population — a two-handled slider for the lower and upper
// bound, presets that set it, an "official towns only" switch — and how
// many rounds, since 6,000 settlements is no single game. The last choice
// is remembered (localStorage), like a setting.

const STORAGE_KEY = "geo-quiz-population";

// The slider moves along this ladder, not linearly: populations run from
// 0 to ~300,000 and most places have under 500. The last step is "no upper
// limit".
const STEPS = [0, 10, 20, 50, 100, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 7500, 10000, 20000, 50000, 100000, Infinity];
const TOP = STEPS.length - 1;

const PRESETS = [
  { label: "Cities", desc: "10,000+", min: 10000, max: Infinity },
  { label: "Large towns", desc: "5,000+", min: 5000, max: Infinity },
  { label: "Official towns", desc: "mestna naselja", min: 0, max: Infinity, urban: true },
  { label: "Towns", desc: "2,000+", min: 2000, max: Infinity },
  { label: "Big villages", desc: "1,000+", min: 1000, max: Infinity },
  { label: "Villages", desc: "100–1,000", min: 100, max: 1000 },
  { label: "Hamlets", desc: "under 100", min: 0, max: 100 },
  { label: "Everything", desc: "every settlement", min: 0, max: Infinity },
];

const ROUND_COUNTS = [10, 20, 50, Infinity];

const DEFAULTS = { min: 2000, max: Infinity, urban: false, rounds: 20 };

const fmt = (n) => (n === Infinity ? "no limit" : n.toLocaleString("en"));
const stepOf = (value) => Math.max(0, STEPS.indexOf(value));

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORAGE_KEY));
    // JSON has no Infinity: null stands for it.
    const n = (v, d) => (v === null ? Infinity : STEPS.includes(v) ? v : d);
    return {
      min: n(s.min, DEFAULTS.min),
      max: n(s.max, DEFAULTS.max),
      urban: Boolean(s.urban),
      rounds: s.rounds === null ? Infinity : ROUND_COUNTS.includes(s.rounds) ? s.rounds : DEFAULTS.rounds,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function save(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Not remembered this time; nothing to tell the player.
  }
}

const matcher = ({ min, max, urban }) => (item) =>
  item.population >= min && item.population <= max && (!urban || item.urban);

export function renderPopulationStep(container, { title, items, onStart, onBack }) {
  const state = load();
  if (state.min > state.max) Object.assign(state, DEFAULTS);

  container.innerHTML = "";
  const root = document.createElement("div");
  root.className = "menu-screen wizard-screen population-step";

  const back = document.createElement("button");
  back.type = "button";
  back.className = "wizard-back";
  back.textContent = "← Back";
  back.addEventListener("click", onBack);

  const heading = document.createElement("h1");
  heading.textContent = title;

  const sub = document.createElement("p");
  sub.className = "wizard-subtitle";
  sub.textContent = "Which places, by population?";

  // Presets.
  const presets = document.createElement("div");
  presets.className = "population-presets";
  const presetButtons = PRESETS.map((p) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "menu-option population-preset";
    const label = document.createElement("span");
    const desc = document.createElement("span");
    desc.className = "wizard-option-desc";
    btn.append(label, desc);
    const count = items.filter(matcher(p)).length;
    label.textContent = p.label;
    desc.textContent = `${p.desc} · ${count.toLocaleString("en")}`;
    btn.disabled = count === 0;
    btn.addEventListener("click", () => {
      Object.assign(state, { min: p.min, max: p.max, urban: Boolean(p.urban) });
      update();
    });
    presets.appendChild(btn);
    return { p, btn };
  });

  // The two-handled slider: two range inputs over one track.
  const range = document.createElement("div");
  range.className = "population-range";
  const readout = document.createElement("p");
  readout.className = "population-readout";
  const track = document.createElement("div");
  track.className = "population-track";
  const fill = document.createElement("div");
  fill.className = "population-fill";
  const makeThumb = (label) => {
    const input = document.createElement("input");
    input.type = "range";
    input.min = "0";
    input.max = String(TOP);
    input.step = "1";
    input.setAttribute("aria-label", label);
    return input;
  };
  const lo = makeThumb("Smallest population");
  const hi = makeThumb("Largest population");
  track.append(fill, lo, hi);
  range.append(readout, track);
  lo.addEventListener("input", () => {
    const i = Math.min(Number(lo.value), stepOf(state.max));
    state.min = STEPS[Math.min(i, TOP - 1)];
    update();
  });
  hi.addEventListener("input", () => {
    const i = Math.max(Number(hi.value), stepOf(state.min));
    state.max = STEPS[i];
    update();
  });

  // Official towns switch.
  const urbanLabel = document.createElement("label");
  urbanLabel.className = "population-urban";
  const urban = document.createElement("input");
  urban.type = "checkbox";
  urban.addEventListener("change", () => {
    state.urban = urban.checked;
    update();
  });
  urbanLabel.append(urban, " Official towns only (mestna naselja)");

  // Rounds.
  const roundsHeading = document.createElement("p");
  roundsHeading.className = "wizard-subtitle population-rounds-title";
  roundsHeading.textContent = "How many rounds?";
  const rounds = document.createElement("div");
  rounds.className = "population-rounds";
  const roundButtons = ROUND_COUNTS.map((n) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "menu-option";
    btn.addEventListener("click", () => {
      state.rounds = n;
      update();
    });
    rounds.appendChild(btn);
    return { n, btn };
  });

  const start = document.createElement("button");
  start.type = "button";
  start.className = "start-button population-start";
  start.addEventListener("click", () => {
    save({ ...state, max: state.max === Infinity ? null : state.max, rounds: state.rounds === Infinity ? null : state.rounds });
    onStart({ filter: matcher({ ...state }), roundCount: state.rounds === Infinity ? undefined : state.rounds });
  });

  function update() {
    const count = items.filter(matcher(state)).length;
    const i = stepOf(state.min);
    const j = stepOf(state.max);
    lo.value = String(i);
    hi.value = String(j);
    lo.setAttribute("aria-valuetext", `${fmt(state.min)} people`);
    hi.setAttribute("aria-valuetext", state.max === Infinity ? "no limit" : `${fmt(state.max)} people`);
    // Both thumbs on one spot: the one that can still move goes on top
    // (at the right end only the lower one can; at the left, the upper).
    lo.classList.toggle("population-thumb--top", i === j && i > TOP / 2);
    fill.style.left = `${(i / TOP) * 100}%`;
    fill.style.right = `${100 - (j / TOP) * 100}%`;
    readout.textContent =
      state.max === Infinity
        ? `${fmt(state.min)} people or more`
        : `${fmt(state.min)} – ${fmt(state.max)} people`;
    urban.checked = state.urban;
    for (const { p, btn } of presetButtons) {
      btn.classList.toggle(
        "menu-option--selected",
        p.min === state.min && p.max === state.max && Boolean(p.urban) === state.urban
      );
    }
    for (const { n, btn } of roundButtons) {
      btn.textContent = n === Infinity ? `All (${count.toLocaleString("en")})` : String(n);
      btn.classList.toggle("menu-option--selected", n === state.rounds);
    }
    const played = Math.min(count, state.rounds);
    start.disabled = count === 0;
    start.textContent =
      count === 0
        ? "No places in this range"
        : `Start: ${played.toLocaleString("en")} of ${count.toLocaleString("en")} ${count === 1 ? "place" : "places"}`;
  }

  root.append(back, heading, sub, presets, range, urbanLabel, roundsHeading, rounds, start);
  container.appendChild(root);
  update();
}
