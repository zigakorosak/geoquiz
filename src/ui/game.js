// Game screen: drives a QuizSession through its rounds. Generic over
// whatever question/answer attributes were picked in the wizard — it only
// ever calls into the prompt/input widget registries by kind.
//
// Flow per round: prompt shown -> player picks a provisional answer
// (widgets report this via onSelect, never auto-submitting) -> player hits
// Confirm, or (map-click only) clicks the already-selected country again
// -> result shown -> player advances via the same button (now labelled
// Next) or by clicking anywhere else on the screen.

import { QuizSession } from "../core/engine.js";
import { renderPrompt } from "./prompts.js";
import { renderAnswerInput } from "./inputs.js";
import { createHamburgerMenu } from "./hamburgerMenu.js";
import { loadSettings } from "../core/settings.js";
import { onTap } from "../map/taps.js";

export function renderGame(
  container,
  { dataset, regionItems, region, keepZoom, questionAttr, answerAttr, answerKind, answerOptionCount, pinTarget, roundCount },
  onBack,
  onExit
) {
  const session = new QuizSession({ dataset, questionAttr, answerAttr, roundCount });
  // answerAttr can support more than one input style (e.g. "name" via
  // typing or multiple choice — see attributes.js); the wizard picks a
  // specific one and passes it as answerKind, falling back to the
  // attribute's first supported kind if omitted.
  const resolvedAnswerKind = answerKind ?? answerAttr.answerKinds[0];

  // Where the map starts framed. The map itself always renders the whole
  // dataset — a region is never a crop — so this only decides the initial
  // zoom/pan; everything outside it is still there, muted, a pan or a
  // zoom-out away. Built from regionItems rather than dataset.items so a
  // shape that belongs to the region but isn't currently quizzable (e.g.
  // Kosovo within Europe under "All Sovereign") still counts toward the
  // framing, exactly as it counts toward what the player sees.
  //
  // `region.fitExclude` (by name, core/regions.js) drops members that
  // would wreck that framing without being what the region is "about" —
  // Europe includes Russia, but fitting to Russia's full eastern extent
  // gives nothing like a standard map of Europe. Excluded members remain
  // fully playable and rendered; they're just not what the view centers
  // on. Null (World, or a dataset with no region concept) means "frame
  // everything".
  //
  // An item drawn as a point rather than a shape (a Slovenian town) names
  // the shape it sits in as `featureId` (its municipality): that's what
  // frames the view and what's playable.
  const shapeOf = (i) => i.featureId ?? i.id;
  const focusIds =
    region && region.key !== "world"
      ? new Set(
          (regionItems ?? dataset.items)
            .filter((i) => !region.fitExclude?.has(i.name))
            .map(shapeOf)
        )
      : null;

  // Soft gate, always active: only items actually in play this game (after
  // region + sovereignty filtering) are clickable/normally styled. Any
  // real country outside it (out-of-region members, or Kosovo/Somaliland/
  // N. Cyprus when "All Sovereign" excludes them) renders muted and inert.
  // Id-less terrain shapes (Siachen Glacier, Indian Ocean Ter.) are a
  // separate case — plain ground, never muted — see WorldMap.js's
  // `.country--terrain`.
  //
  // Towns: the whole chosen region's municipalities, not only the ones
  // with a town in this game's population range — a pin map of Slovenia
  // with every village-only municipality muted would be a patchwork.
  const playableIds = new Set((dataset.pointItems ? regionItems ?? dataset.items : dataset.items).map(shapeOf));

  container.innerHTML = "";
  const root = document.createElement("div");
  root.className = "game-screen";

  const header = document.createElement("div");
  header.className = "game-header";

  const progress = document.createElement("span");
  progress.className = "game-progress";

  const score = document.createElement("span");
  score.className = "game-score";

  const timerEl = document.createElement("span");
  timerEl.className = "game-timer";

  // Sits between the timer and the hamburger menu (not down with the prompt/
  // answer/feedback stack, where it used to live) — the round's own
  // "advance" control read as belonging with the rest of the round's
  // meta-controls once there was more than one thing up there, not
  // separated from them by the whole prompt+map.
  const actionButton = document.createElement("button");
  actionButton.type = "button";
  actionButton.className = "action-button";

  // Same full config the game was started with — a restart is exactly the
  // summary screen's Play Again (fresh session, fresh shuffle), just
  // reachable mid-game without finishing first. Everything the wizard
  // chose is carried through; only the round pool/score/timer reset.
  const restartButton = document.createElement("button");
  restartButton.type = "button";
  restartButton.className = "exit-button restart-button";
  restartButton.textContent = "Restart";
  restartButton.addEventListener("click", () => {
    active = false;
    stopTimer();
    cleanupPrompt?.cleanup();
    answerWidget?.cleanup();
    renderGame(
      container,
      { dataset, regionItems, region, keepZoom, questionAttr, answerAttr, answerKind, answerOptionCount, pinTarget, roundCount },
      onBack,
      onExit
    );
  });

  // Tears down the live round exactly like Home below, then hands control
  // to the wizard step the game was launched from (`onBack` — the last
  // choice screen shown before Loading, so the player lands back on e.g.
  // the continent picker with every earlier pick intact).
  const backButton = document.createElement("button");
  backButton.type = "button";
  backButton.className = "exit-button";
  backButton.textContent = "Back";
  backButton.addEventListener("click", () => {
    active = false;
    stopTimer();
    cleanupPrompt?.cleanup();
    answerWidget?.cleanup();
    onBack();
  });

  const exitButton = document.createElement("button");
  exitButton.type = "button";
  exitButton.className = "exit-button";
  exitButton.textContent = "Home";
  exitButton.addEventListener("click", () => {
    active = false;
    stopTimer();
    cleanupPrompt?.cleanup();
    answerWidget?.cleanup();
    onExit();
  });

  // Restart / Back / Home live behind the shared ☰ menu (hamburgerMenu.js).
  const menuWrap = createHamburgerMenu(root, [restartButton, backButton, exitButton], { label: "Game menu" });

  // On map-answer rounds the action button moves out of the header into
  // the map overlay (see roundArea below); everywhere else it stays here.
  const isAnswerMapEarly = (answerKind ?? answerAttr.answerKinds[0]).startsWith("map");
  if (isAnswerMapEarly) header.append(progress, score, timerEl, menuWrap);
  else header.append(progress, score, timerEl, actionButton, menuWrap);

  const promptArea = document.createElement("div");
  promptArea.className = "prompt-area";

  const answerArea = document.createElement("div");
  answerArea.className = "answer-area";

  // A dedicated slot for post-confirm feedback text (e.g. "You picked X —
  // correct answer: Y"), separate from answerArea itself: answerArea can
  // hold a full-size map, and stuffing a text line in alongside it there
  // would fight the map for space in that flex row.
  const feedbackArea = document.createElement("div");
  feedbackArea.className = "feedback-area";

  // Whichever side (prompt or answer — never both; question and answer
  // are always different attributes, and only one map-oriented attribute
  // can be chosen per side) is a real WorldMap gets to flex-grow and fill
  // the available height, exactly as before. The other three elements
  // (and, when NEITHER side is a map — most Flags/Emblems/Currencies/
  // Region rounds — all of prompt+answer+feedback) size to their own
  // content instead of each individually stretching to fill the screen.
  // `.round-area`'s own `justify-content: center` is what then keeps that
  // whole small cluster grouped together, any extra vertical space
  // distributed symmetrically around it rather than specifically wedged
  // in between the answer widget and the feedback line below it — which
  // is exactly where it used to end up: answerArea's flex:1 filled the
  // entire remaining screen height regardless of how small its actual
  // content was (a single text input, a few multiple-choice buttons), so
  // the feedback line — a sibling *below* that now-enormous box, not
  // inside it — landed at the very bottom of the screen, visibly far from
  // the flag/text the player was just looking at.
  const isPromptMap = questionAttr.promptKind === "map-highlight" || questionAttr.promptKind === "map-point";
  const isAnswerMap = resolvedAnswerKind.startsWith("map");
  promptArea.classList.toggle("prompt-area--map", isPromptMap);
  answerArea.classList.toggle("answer-area--map", isAnswerMap);

  const roundArea = document.createElement("div");
  roundArea.className = "round-area";
  // Feedback normally sits below the answer widget — fine when that
  // widget is small (a text input, a button row), where .round-area's own
  // centering keeps the whole cluster grouped together. When the answer
  // IS the map (map-click/map-pin/map-region-click), it fills all
  // available height on its own, leaving nothing for centering to work
  // with — feedback below it would land off the bottom of the screen,
  // out of view without scrolling, right after the player just clicked
  // somewhere near the top of a tall map. Placed before the map instead
  // so it's immediately visible, in the same spot every round.
  //
  // When the answer IS the map, the map now runs edge to edge from the
  // header down, and the round's controls float over its top edge as an
  // overlay instead of taking layout space: Confirm/Next, then the
  // question, then the feedback. Before, the feedback line sat in the
  // flex column above the map, so a long wrong-answer message wrapping to
  // a second line (common on phones) pushed the map down and shrank it
  // mid-round. An overlay can't move the map, whatever its text length.
  if (isAnswerMap) {
    roundArea.classList.add("round-area--map-overlay");
    const overlay = document.createElement("div");
    overlay.className = "map-overlay";
    overlay.append(actionButton, promptArea, feedbackArea);
    roundArea.append(answerArea, overlay);
  } else {
    roundArea.append(promptArea, answerArea, feedbackArea);
  }

  root.append(header, roundArea);
  container.appendChild(root);

  let cleanupPrompt = null;
  let answerWidget = null;
  let selection = null;
  let phase = "answering"; // "answering" | "result"
  let active = true; // false once we've left this round loop (summary or exit)
  let suppressRootAdvanceUntil = 0; // see attemptConfirm
  let lastTransform = null; // carried forward between rounds when keepZoom is on
  let timerInterval = null;
  let roundStartedAt = null;
  const roundTimes = [];
  // Read per game (not threaded through the wizard config like keepZoom):
  // it only affects pacing, so a change in Settings applies to the next
  // game started, including Restart / Play Again.
  const autoNextDelay = loadSettings().autoNextDelay;
  let autoNextTimeout = null;

  function updateHeader() {
    progress.textContent = `Round ${session.roundNumber} / ${session.roundCount}`;
    score.textContent = `Score: ${session.score}`;
  }

  function startTimer() {
    roundStartedAt = performance.now();
    timerEl.textContent = "0.0s";
    timerInterval = setInterval(() => {
      timerEl.textContent = `${((performance.now() - roundStartedAt) / 1000).toFixed(1)}s`;
    }, 100);
  }

  function stopTimer() {
    if (timerInterval) clearInterval(timerInterval);
    timerInterval = null;
    if (roundStartedAt == null) return 0;
    const elapsed = (performance.now() - roundStartedAt) / 1000;
    timerEl.textContent = `${elapsed.toFixed(1)}s`;
    return elapsed;
  }

  function startRound() {
    phase = "answering";
    selection = null;
    updateHeader();
    startTimer();
    actionButton.textContent = "Confirm";
    actionButton.disabled = true;
    feedbackArea.innerHTML = "";

    const item = session.currentItem;
    const initialTransform = keepZoom ? lastTransform : null;

    cleanupPrompt = renderPrompt(promptArea, questionAttr.promptKind, {
      item,
      attr: questionAttr,
      dataset,
      focusIds,
      playableIds,
      initialTransform,
    });

    answerWidget = renderAnswerInput(answerArea, resolvedAnswerKind, {
      item,
      attr: answerAttr,
      // The choice widgets (multiple-choice / picture-choice) need the
      // question attribute too: a distractor consistent with the shown
      // question value (another "Europe" country, another Euro user) would
      // be a second correct option — see the exclusion in inputs.js.
      questionAttr,
      dataset,
      focusIds,
      playableIds,
      optionCount: answerOptionCount,
      pinTarget,
      initialTransform,
      feedbackContainer: feedbackArea,
      onSelect: (value) => {
        selection = value;
        actionButton.disabled = phase !== "answering" || selection == null;
      },
      onConfirm: () => attemptConfirm(),
    });
  }

  function attemptConfirm() {
    if (phase !== "answering" || selection == null) return;
    const result = session.submitAnswer(selection);
    answerWidget.showResult(result);
    // Facts about the place, for datasets that have them (Slovenia's
    // population, municipality and region — datasets.js `describe`).
    const facts = dataset.describe?.(result.item);
    if (facts) {
      const el = document.createElement("div");
      el.className = "answer-facts";
      el.textContent = facts;
      feedbackArea.appendChild(el);
    }
    roundTimes.push(stopTimer());
    phase = "result";
    updateHeader();
    actionButton.disabled = false;
    const isLastRound = session.roundNumber >= session.roundCount;
    actionButton.textContent = isLastRound ? "See Results" : "Next";
    // A confirm triggered by clicking something other than the action
    // button (re-clicking the selected country) is itself a click that
    // will go on to bubble up to the root's "click anywhere advances"
    // listener below. Without this, that single click would both confirm
    // *and* immediately advance, and the result would never be visible.
    // A short window rather than a one-shot "skip the next click" flag: a
    // touch tap confirms from pointerup (see map/taps.js), and the click
    // the browser may or may not send after it must not decide whether
    // the player's next deliberate tap advances. The confirming event
    // reaches the root listeners within the same dispatch, so 150ms is
    // ample, and short enough not to swallow a quick tap to move on
    // (the browser's late echo click is filtered by isTapClick instead).
    suppressRootAdvanceUntil = performance.now() + 150;
    if (autoNextDelay > 0) {
      // `active` guards against firing after Back/Home/Restart tore this
      // game down while the timeout was pending.
      autoNextTimeout = setTimeout(() => {
        autoNextTimeout = null;
        if (active && phase === "result") goNext();
      }, autoNextDelay * 1000);
    }
  }

  function cleanupRoundDom() {
    if (keepZoom) {
      lastTransform = answerWidget?.getTransform?.() ?? cleanupPrompt?.getTransform?.() ?? lastTransform;
    }
    cleanupPrompt?.cleanup();
    answerWidget?.cleanup();
  }

  function goNext() {
    // The timer was already stopped when the result was confirmed
    // (attemptConfirm) — goNext only ever runs in the "result" phase.
    // Advancing manually before auto next fires cancels it.
    clearTimeout(autoNextTimeout);
    autoNextTimeout = null;
    cleanupRoundDom();
    if (session.advance()) {
      startRound();
    } else {
      renderSummary();
    }
  }

  actionButton.addEventListener("click", () => {
    if (phase === "answering") attemptConfirm();
    else goNext();
  });

  // After a result is shown, clicking anywhere else on the round (the map,
  // the prompt, empty space) also advances — the action button remains the
  // explicit way to do it, this is just a shortcut.
  root.addEventListener("click", (e) => {
    if (rootTaps.isTapClick(e)) return; // a touch tap, handled below
    if (performance.now() < suppressRootAdvanceUntil) return;
    if (active && phase === "result" && !actionButton.contains(e.target)) goNext();
  });
  // Touch: the same shortcut from a recognized tap (map/taps.js), on the
  // round itself only — buttons and the header (menu, Restart, Back)
  // still act on their own clicks.
  const rootTaps = onTap(root, (e) => {
    if (performance.now() < suppressRootAdvanceUntil) return;
    if (!roundArea.contains(e.target) || e.target.closest?.("button, a, input, select, textarea")) return;
    if (active && phase === "result") goNext();
  });

  function renderSummary() {
    active = false;
    root.innerHTML = "";
    const summary = document.createElement("div");
    summary.className = "game-summary";

    const heading = document.createElement("h2");
    heading.textContent = "Game Over";

    const scoreLine = document.createElement("p");
    scoreLine.className = "summary-score";
    scoreLine.textContent = `You scored ${session.score} / ${session.roundCount}`;

    const totalTime = roundTimes.reduce((a, b) => a + b, 0);
    const avgTime = roundTimes.length ? totalTime / roundTimes.length : 0;
    const timeLine = document.createElement("p");
    timeLine.className = "summary-time";
    timeLine.textContent = `Total time: ${totalTime.toFixed(1)}s — average ${avgTime.toFixed(1)}s / round`;

    const list = document.createElement("ul");
    list.className = "summary-list";
    session.history.forEach((entry, i) => {
      const li = document.createElement("li");
      li.className = entry.correct ? "summary-correct" : "summary-wrong";
      const time = roundTimes[i] != null ? ` (${roundTimes[i].toFixed(1)}s)` : "";
      // Label each round by what the player was actually *shown* — the
      // question value, not always the item's name. In a Capitals game the
      // prompt was "Paris", so "Paris: wrong (was France)" tells the whole
      // story; labeling by item name produced "France: wrong (was France)",
      // the answer echoed as its own correction. When the correction would
      // just repeat the label (name→location games: both are the country's
      // name), drop it rather than echo it.
      const label = questionAttr.formatAnswer(entry.item);
      const correction = entry.correct || entry.correctValue === label ? "" : ` (was ${entry.correctValue})`;
      li.textContent = `${label}: ${entry.correct ? "correct" : "wrong"}${correction}${time}`;
      list.appendChild(li);
    });

    const playAgain = document.createElement("button");
    playAgain.type = "button";
    playAgain.textContent = "Play Again";
    playAgain.addEventListener("click", () =>
      renderGame(
        container,
        // The full config this game was started with — anything omitted
        // here silently reverts to its default on replay (pinTarget was
        // once missing, so a Capital-scored pin game replayed as
        // Region-scored).
        { dataset, regionItems, region, keepZoom, questionAttr, answerAttr, answerKind, answerOptionCount, pinTarget, roundCount },
        onBack,
        onExit
      )
    );

    const menuButton = document.createElement("button");
    menuButton.type = "button";
    menuButton.textContent = "Home";
    menuButton.addEventListener("click", onExit);

    summary.append(heading, scoreLine, timeLine, list, playAgain, menuButton);
    root.appendChild(summary);
  }

  startRound();
}
