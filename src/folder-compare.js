(() => {
const ROW_PAGE_SIZE = 500;
const ELAPSED_TICK_MS = 1000;
const MAX_FINISHED_TASKS = 5;
const TOAST_MS = 12000;

const KINDS = ["same", "different", "left", "right", "error"];
const DEFAULT_FILTERS = ["different", "left", "right", "error"];
const KIND_LABELS = {
  same: "Identical",
  different: "Different",
  left: "Only on left",
  right: "Only on right",
  error: "Errors",
};
const METHODS_WITH_HASH_NOTE = new Set(["checksum"]);

const ui = {
  dialog: document.getElementById("compare-dialog"),
  card: document.querySelector("#compare-dialog .popup-card"),
  subtitle: document.getElementById("compare-subtitle"),
  xBtn: document.getElementById("compare-x"),
  setup: document.getElementById("compare-setup"),
  leftLabel: document.getElementById("compare-left"),
  rightLabel: document.getElementById("compare-right"),
  swapBtn: document.getElementById("compare-swap"),
  method: document.getElementById("compare-method"),
  oneWay: document.getElementById("compare-oneway"),
  cryptHint: document.getElementById("compare-crypt-hint"),
  running: document.getElementById("compare-running"),
  runningTitle: document.getElementById("compare-running-title"),
  runningCounts: document.getElementById("compare-running-counts"),
  elapsed: document.getElementById("compare-elapsed"),
  results: document.getElementById("compare-results"),
  chips: document.getElementById("compare-chips"),
  note: document.getElementById("compare-note"),
  empty: document.getElementById("compare-empty"),
  emptyIcon: document.querySelector("#compare-empty .compare-empty-icon"),
  emptyTitle: document.getElementById("compare-empty-title"),
  emptyText: document.getElementById("compare-empty-text"),
  list: document.getElementById("compare-list"),
  more: document.getElementById("compare-more"),
  fix: document.getElementById("compare-fix"),
  copyRight: document.getElementById("compare-copy-right"),
  copyLeft: document.getElementById("compare-copy-left"),
  copyDifferent: document.getElementById("compare-copy-different"),
  cancelBtn: document.getElementById("compare-cancel"),
  optionsBtn: document.getElementById("compare-options"),
  closeBtn: document.getElementById("compare-close"),
  startBtn: document.getElementById("compare-start"),
};

const CHECK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5 9.5 17 19 7.5" /></svg>';
const WARN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 7v6" /><path d="M12 17h.01" /></svg>';

let state = null;
let counter = 0;
let stopProgress = null;
let elapsedTimer = null;
let bound = false;
let dialogOpen = false;
const tasks = new Map();

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text != null) {
    node.textContent = text;
  }
  return node;
}

function plural(count, word) {
  return `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;
}

function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function joinPath(base, rel) {
  if (base.endsWith(":") || base.endsWith("/")) {
    return `${base}${rel}`;
  }
  return `${base}/${rel}`;
}

function remoteOf(path) {
  const colon = path.indexOf(":");
  return colon > 0 ? path.slice(0, colon) : path;
}

function emptyLists() {
  return { same: [], different: [], left: [], right: [], error: [] };
}

function emptyCounts() {
  return { same: 0, different: 0, left: 0, right: 0, error: 0 };
}

function totalOf(counts) {
  return KINDS.reduce((sum, kind) => sum + counts[kind], 0);
}

function setPhase(phase) {
  state.phase = phase;
  ui.card.dataset.phase = phase;
  ui.setup.classList.toggle("hidden", phase !== "setup");
  ui.running.classList.toggle("hidden", phase !== "running");
  ui.results.classList.toggle("hidden", phase !== "results" && phase !== "error");
  ui.cancelBtn.classList.toggle("hidden", phase !== "running");
  ui.optionsBtn.classList.toggle("hidden", phase !== "results" && phase !== "error");
  ui.closeBtn.textContent = phase === "running" ? "Run in background" : "Close";
  ui.startBtn.classList.toggle("hidden", phase === "running");
  ui.startBtn.textContent = phase === "setup" ? "Start" : phase === "error" ? "Try again" : "Compare again";
}

function cryptSides() {
  if (!state.isCrypt) {
    return false;
  }
  return state.isCrypt(state.left) || state.isCrypt(state.right);
}

function cryptText() {
  return "Encrypted remotes can't compare checksums, so size is used for those.";
}

function renderSetup() {
  ui.subtitle.textContent = "Check what's missing or different between two folders.";
  ui.leftLabel.textContent = state.left;
  ui.leftLabel.title = state.left;
  ui.rightLabel.textContent = state.right;
  ui.rightLabel.title = state.right;
  ui.method.value = state.method;
  ui.oneWay.checked = state.oneWay;
  const crypt = cryptSides();
  ui.cryptHint.textContent = crypt ? cryptText() : "";
  ui.cryptHint.classList.toggle("hidden", !crypt);
}

function renderRunning() {
  const { counts } = state;
  ui.subtitle.textContent = `${state.left} and ${state.right}`;
  ui.runningTitle.textContent = "Comparing…";
  const parts = [plural(totalOf(counts), "file") + " checked"];
  if (counts.different) {
    parts.push(`${counts.different.toLocaleString()} different`);
  }
  if (counts.left) {
    parts.push(`${counts.left.toLocaleString()} only on left`);
  }
  if (counts.right) {
    parts.push(`${counts.right.toLocaleString()} only on right`);
  }
  if (counts.error) {
    parts.push(plural(counts.error, "error"));
  }
  ui.runningCounts.textContent = parts.join(" · ");
  ui.elapsed.textContent = formatElapsed(Date.now() - state.startedAt);
}

function startElapsedTimer() {
  if (elapsedTimer) {
    return;
  }
  elapsedTimer = setInterval(() => {
    const running = [...tasks.values()].filter((task) => task.phase === "running");
    if (!running.length) {
      stopElapsedTimer();
      return;
    }
    for (const task of running) {
      updatePanel(task);
    }
    if (dialogOpen && state?.phase === "running") {
      ui.elapsed.textContent = formatElapsed(Date.now() - state.startedAt);
    }
  }, ELAPSED_TICK_MS);
}

function stopElapsedTimer() {
  clearInterval(elapsedTimer);
  elapsedTimer = null;
}

function taskKey(left, right) {
  return `${left}\n${right}`;
}

function shortPath(path) {
  const colon = path.indexOf(":");
  if (colon < 0) {
    return path;
  }
  const parts = path.slice(colon + 1).split("/").filter(Boolean);
  const tail = parts.length > 1 ? `…/${parts[parts.length - 1]}` : parts.join("");
  return `${path.slice(0, colon)}:${tail}`;
}

function summaryText(counts) {
  const differences = totalOf(counts) - counts.same;
  if (!differences) {
    return "Both folders match";
  }
  const parts = [];
  if (counts.left) {
    parts.push(`${counts.left.toLocaleString()} only on left`);
  }
  if (counts.right) {
    parts.push(`${counts.right.toLocaleString()} only on right`);
  }
  if (counts.different) {
    parts.push(`${counts.different.toLocaleString()} different`);
  }
  if (counts.error) {
    parts.push(plural(counts.error, "error"));
  }
  return parts.join(", ");
}

function buildPanel(task) {
  const panel = el("div", "transfer-panel compare-panel");
  panel.dataset.direction = "compare";
  panel.setAttribute("role", "status");
  panel.tabIndex = 0;
  panel.title = "Show comparison";
  const icon = el("span", "transfer-panel-icon");
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><g class="transfer-icon-arrow"><path d="M8 3 4 7l4 4" /><path d="M4 7h16" /><path d="m16 21 4-4-4-4" /><path d="M20 17H4" /></g></svg>';
  const info = el("div", "transfer-panel-info");
  const title = el("span", "transfer-panel-title", "Comparing");
  const file = el("span", "transfer-panel-file", `${shortPath(task.left)} → ${shortPath(task.right)}`);
  file.title = `${task.left} → ${task.right}`;
  info.append(title, file);
  const summary = el("span", "transfer-panel-summary");
  const track = el("div", "transfer-progress compare-indeterminate");
  track.setAttribute("aria-hidden", "true");
  track.append(el("div", "transfer-progress-bar"));
  const meta = el("span", "transfer-panel-meta");
  const cancel = el("button", "transfer-panel-action");
  cancel.type = "button";
  cancel.setAttribute("aria-label", "Cancel compare");
  cancel.title = "Cancel compare";
  cancel.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>';
  const controls = el("div", "transfer-panel-controls");
  controls.append(cancel);
  cancel.addEventListener("click", (event) => {
    event.stopPropagation();
    cancelTask(task);
  });
  panel.addEventListener("click", () => showTask(task));
  panel.addEventListener("keydown", (event) => {
    if (event.target === panel && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      showTask(task);
    }
  });
  panel.append(icon, info, summary, track, meta, controls);
  task.panel = { root: panel, summary, meta };
  document.getElementById("transfer-stack")?.append(panel);
}

function updatePanel(task) {
  if (!task.panel) {
    return;
  }
  const text = `${plural(totalOf(task.counts), "file")} checked`;
  task.panel.summary.textContent = text;
  task.panel.meta.textContent = `${text} · ${formatElapsed(Date.now() - task.startedAt)}`;
}

function removePanel(task) {
  task.panel?.root.remove();
  task.panel = null;
}

function trimFinished() {
  const finished = [...tasks.entries()].filter(([, task]) => task.phase !== "running" && task !== state);
  while (finished.length > MAX_FINISHED_TASKS) {
    tasks.delete(finished.shift()[0]);
  }
}

function noteText() {
  const notes = [];
  if (state.sizeFallback && METHODS_WITH_HASH_NOTE.has(state.method)) {
    notes.push("These remotes share no hash, so sizes were compared instead.");
  }
  if (cryptSides()) {
    notes.push(cryptText());
  }
  if (state.warning) {
    notes.push(state.warning);
  }
  return notes.join(" ");
}

function renderChips() {
  ui.chips.replaceChildren();
  for (const kind of KINDS) {
    const chip = el("button", "compare-chip");
    chip.type = "button";
    chip.dataset.kind = kind;
    chip.setAttribute("aria-pressed", String(state.filters.has(kind)));
    chip.disabled = state.counts[kind] === 0 && !state.filters.has(kind);
    chip.append(el("span", "compare-dot"), el("span", "compare-chip-label", KIND_LABELS[kind]), el("span", "compare-chip-count", state.counts[kind].toLocaleString()));
    ui.chips.append(chip);
  }
}

function filteredRows() {
  if (state.rowsCache) {
    return state.rowsCache;
  }
  const rows = [];
  for (const kind of KINDS) {
    if (state.filters.has(kind)) {
      for (const path of state.lists[kind]) {
        rows.push([kind, path]);
      }
    }
  }
  rows.sort((a, b) => a[1].localeCompare(b[1], undefined, { numeric: true }));
  state.rowsCache = rows;
  return rows;
}

function splitName(path) {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? ["", path] : [path.slice(0, slash + 1), path.slice(slash + 1)];
}

function buildRow([kind, path]) {
  const row = el("div", "compare-row");
  row.setAttribute("role", "listitem");
  row.dataset.kind = kind;
  row.dataset.path = path;
  const [dir, name] = splitName(path);
  const label = el("button", "compare-row-path");
  label.type = "button";
  label.title = `${path} (click to show)`;
  label.dataset.side = kind === "right" ? "right" : "left";
  if (dir) {
    label.append(el("span", "compare-row-dir", dir));
  }
  label.append(el("span", "compare-row-name", name));
  const kindLabel = el("span", "compare-row-kind", KIND_LABELS[kind]);
  const actions = el("span", "compare-row-actions");
  const sides = kind === "different" || kind === "same" ? ["left", "right"] : [kind === "right" ? "right" : "left"];
  for (const side of sides) {
    const button = el("button", "compare-row-show", sides.length === 1 ? "Show" : side === "left" ? "Left" : "Right");
    button.type = "button";
    button.dataset.side = side;
    button.title = `Show on the ${side}`;
    actions.append(button);
  }
  row.append(el("span", "compare-dot"), label, kindLabel, actions);
  return row;
}

function renderList() {
  const rows = filteredRows();
  const visible = rows.slice(0, state.visible);
  ui.list.replaceChildren();
  if (!rows.length) {
    ui.list.append(el("p", "compare-list-empty", "Nothing to show with these filters."));
  } else {
    ui.list.append(...visible.map(buildRow));
  }
  const remaining = rows.length - visible.length;
  ui.more.classList.toggle("hidden", remaining <= 0);
  const next = Math.min(remaining, ROW_PAGE_SIZE);
  ui.more.textContent = remaining > next ? `Show ${next.toLocaleString()} more (${remaining.toLocaleString()} left)` : `Show ${next.toLocaleString()} more`;
}

function renderFix() {
  const { lists, oneWay } = state;
  const specs = [
    [ui.copyRight, lists.left.length, (count) => `Copy ${plural(count, "missing file")} to the right`],
    [ui.copyLeft, oneWay ? 0 : lists.right.length, (count) => `Copy ${plural(count, "missing file")} to the left`],
    [ui.copyDifferent, lists.different.length, (count) => `Copy ${plural(count, "different file")} to the right`],
  ];
  let any = false;
  for (const [button, count, label] of specs) {
    button.classList.toggle("hidden", count === 0);
    if (count) {
      button.textContent = label(count);
      any = true;
    }
  }
  ui.fix.classList.toggle("hidden", !any || !state.canCopy);
}

function renderEmpty() {
  const { counts } = state;
  const differences = totalOf(counts) - counts.same;
  const matches = state.phase === "results" && differences === 0;
  ui.empty.classList.toggle("hidden", !(matches || state.phase === "error"));
  ui.empty.dataset.tone = state.phase === "error" ? "error" : "ok";
  if (state.phase === "error") {
    ui.emptyIcon.innerHTML = WARN_ICON;
    ui.emptyTitle.textContent = "Couldn't compare";
    ui.emptyText.textContent = state.message;
  } else {
    ui.emptyIcon.innerHTML = CHECK_ICON;
    ui.emptyTitle.textContent = "Both folders match";
    ui.emptyText.textContent = counts.same ? `${plural(counts.same, "file")} checked, all identical.` : "No files found on either side.";
  }
}

function renderResults() {
  const failed = state.phase === "error";
  const differences = totalOf(state.counts) - state.counts.same;
  const showList = !failed && differences > 0;
  ui.chips.classList.toggle("hidden", !showList);
  ui.list.classList.toggle("hidden", !showList);
  ui.more.classList.toggle("hidden", !showList);
  const note = failed ? "" : noteText();
  ui.note.textContent = note;
  ui.note.classList.toggle("hidden", !note);
  if (failed) {
    ui.subtitle.textContent = `${state.left} and ${state.right}`;
    ui.fix.classList.add("hidden");
  } else {
    const took = formatElapsed(state.finishedAt - state.startedAt);
    ui.subtitle.textContent = `Checked ${plural(totalOf(state.counts), "file")} in ${took}${state.cancelled ? " (stopped early)" : ""}`;
    renderChips();
    if (showList) {
      renderList();
    }
    renderFix();
  }
  renderEmpty();
}

function render() {
  if (!state) {
    return;
  }
  if (state.phase === "setup") {
    renderSetup();
  } else if (state.phase === "running") {
    renderRunning();
  } else {
    renderResults();
  }
}

function readOptions() {
  state.method = ui.method.value;
  state.oneWay = ui.oneWay.checked;
}

function applyBatch(task, batch) {
  for (const [kind, path] of batch.items) {
    task.lists[kind]?.push(path);
  }
  task.counts = { ...batch.counts };
  task.rowsCache = null;
  updatePanel(task);
  if (dialogOpen && state === task && task.phase === "running") {
    renderRunning();
  }
}

function dropTask(task) {
  removePanel(task);
  if (tasks.get(task.key) === task) {
    tasks.delete(task.key);
  }
}

function notifyFinished(task) {
  const notify = task.options?.notify;
  if (!notify) {
    return;
  }
  const action = { label: "View results", onClick: () => showTask(task) };
  if (task.phase === "error") {
    notify({ title: "Compare failed", message: task.message, type: "error", action, duration: TOAST_MS });
    return;
  }
  notify({ title: "Compare finished", message: summaryText(task.counts), type: "success", action, duration: TOAST_MS });
}

async function start() {
  if (!window.rcloneGui?.startFolderCompare || !state || state.phase === "running") {
    return;
  }
  readOptions();
  counter += 1;
  const task = state;
  const key = taskKey(task.left, task.right);
  const existing = tasks.get(key);
  if (existing && existing !== task && existing.phase === "running") {
    showTask(existing);
    return;
  }
  task.key = key;
  task.compareId = `${Date.now()}-${counter}`;
  task.lists = emptyLists();
  task.counts = emptyCounts();
  task.rowsCache = null;
  task.visible = ROW_PAGE_SIZE;
  task.filters = new Set(DEFAULT_FILTERS);
  task.startedAt = Date.now();
  task.warning = "";
  task.cancelled = false;
  task.sizeFallback = false;
  tasks.set(key, task);
  setPhase("running");
  renderRunning();
  buildPanel(task);
  updatePanel(task);
  startElapsedTimer();

  let outcome;
  try {
    outcome = await window.rcloneGui.startFolderCompare({
      compareId: task.compareId,
      left: task.left,
      right: task.right,
      method: task.method,
      oneWay: task.oneWay,
    });
  } catch (error) {
    outcome = { ok: false, message: String(error?.message || "").replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") };
  }
  removePanel(task);
  if (task.phase !== "running") {
    return;
  }
  task.finishedAt = Date.now();
  const watching = dialogOpen && state === task;
  if (!outcome.ok) {
    task.message = outcome.message || "Something went wrong while comparing.";
    setPhase("error");
  } else {
    task.counts = outcome.counts;
    task.sizeFallback = Boolean(outcome.sizeFallback);
    task.warning = outcome.message || "";
    task.cancelled = Boolean(outcome.cancelled);
    if (task.cancelled && (!watching || totalOf(task.counts) === task.counts.same)) {
      tasks.delete(key);
      if (watching) {
        setPhase("setup");
        renderSetup();
      }
      return;
    }
    setPhase("results");
  }
  if (watching) {
    render();
  } else {
    notifyFinished(task);
  }
  trimFinished();
}

function cancelTask(task) {
  if (task?.phase === "running") {
    void window.rcloneGui?.cancelFolderCompare?.(task.compareId);
  }
}

function cancelRunning() {
  cancelTask(state);
}

function onKeydown(event) {
  if (event.key !== "Escape") {
    return;
  }
  const confirmDialog = document.getElementById("upload-replace-dialog");
  if (confirmDialog && !confirmDialog.classList.contains("hidden")) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  close();
}

function close() {
  if (!dialogOpen) {
    return;
  }
  dialogOpen = false;
  document.removeEventListener("keydown", onKeydown, true);
  ui.dialog.classList.add("hidden");
  ui.dialog.setAttribute("aria-hidden", "true");
}

function showTask(task) {
  if (!task || !ui.dialog) {
    return;
  }
  state = task;
  dialogOpen = true;
  ui.dialog.classList.remove("hidden");
  ui.dialog.setAttribute("aria-hidden", "false");
  document.removeEventListener("keydown", onKeydown, true);
  document.addEventListener("keydown", onKeydown, true);
  setPhase(task.phase);
  render();
  (task.phase === "running" ? ui.cancelBtn : ui.startBtn).focus();
}

function reveal(side, rel) {
  if (!state) {
    return;
  }
  const base = side === "right" ? state.right : state.left;
  const ref = side === "right" ? state.rightRef : state.leftRef;
  const options = state.options;
  const path = joinPath(base, rel);
  close();
  options.onShow?.({ ref, path });
}

function swapSides() {
  readOptions();
  [state.left, state.right] = [state.right, state.left];
  [state.leftRef, state.rightRef] = [state.rightRef, state.leftRef];
  renderSetup();
}

async function copyFiles(kind) {
  const files = state.lists[kind];
  if (!files.length || !state.options.onCopy) {
    return;
  }
  const toRight = kind !== "right";
  const source = toRight ? state.left : state.right;
  const destination = toRight ? state.right : state.left;
  const overwrite = kind === "different";
  const count = files.length;
  const noun = plural(count, overwrite ? "different file" : "missing file");
  const { options, left, right, leftRef, rightRef, method, oneWay } = state;
  const confirmed = await options.confirm?.({
    title: `Copy ${noun}?`,
    message: overwrite
      ? `${count === 1 ? "This file on" : "These files on"} ${destination} will be replaced with the version from ${source}.`
      : `${count === 1 ? "This file" : "These files"} will be copied from ${source} to ${destination}.`,
    confirmLabel: "Copy",
  });
  if (!confirmed) {
    return;
  }
  const request = { source, destination, files: [...files], overwrite, label: noun };
  close();
  options.onCopy({
    ...request,
    done: (outcome) => {
      if (!outcome || outcome.cancelled || outcome.failed?.length || !outcome.completed) {
        return;
      }
      options.notify?.({
        title: `Copied ${noun}`,
        message: `From ${source} to ${destination}.`,
        type: "success",
        action: { label: "Compare again", onClick: () => open({ ...options, left, right, leftRef, rightRef, method, oneWay, autoStart: true }) },
      });
    },
  });
}

function newTask(options) {
  return {
    options,
    left: options.left,
    right: options.right,
    leftRef: options.leftRef,
    rightRef: options.rightRef,
    method: options.method || "checksum",
    oneWay: Boolean(options.oneWay),
    phase: "setup",
    lists: emptyLists(),
    counts: emptyCounts(),
    filters: new Set(DEFAULT_FILTERS),
    visible: ROW_PAGE_SIZE,
  };
}

function open(options) {
  if (!ui.dialog || !window.rcloneGui?.startFolderCompare || !options?.left || !options?.right) {
    return;
  }
  bind();
  const key = taskKey(options.left, options.right);
  let task = tasks.get(key);
  if (task && options.autoStart && task.phase !== "running") {
    tasks.delete(key);
    task = null;
  }
  if (task) {
    task.options = options;
    task.leftRef = options.leftRef;
    task.rightRef = options.rightRef;
    showTask(task);
    return;
  }
  task = newTask(options);
  showTask(task);
  if (options.autoStart) {
    void start();
  }
}

function bind() {
  if (bound) {
    return;
  }
  bound = true;
  stopProgress = window.rcloneGui.onFolderCompareProgress?.((batch) => {
    const task = [...tasks.values()].find((candidate) => candidate.compareId === batch.compareId);
    if (task?.phase === "running") {
      applyBatch(task, batch);
    }
  });
  ui.xBtn.addEventListener("click", close);
  ui.closeBtn.addEventListener("click", close);
  ui.dialog.querySelector("[data-compare-close]")?.addEventListener("click", close);
  ui.cancelBtn.addEventListener("click", cancelRunning);
  ui.startBtn.addEventListener("click", () => void start());
  ui.optionsBtn.addEventListener("click", () => {
    setPhase("setup");
    renderSetup();
  });
  ui.swapBtn.addEventListener("click", swapSides);
  ui.more.addEventListener("click", () => {
    state.visible += ROW_PAGE_SIZE;
    renderList();
  });
  ui.chips.addEventListener("click", (event) => {
    const chip = event.target.closest(".compare-chip");
    if (!chip || !state) {
      return;
    }
    const { kind } = chip.dataset;
    if (state.filters.has(kind)) {
      state.filters.delete(kind);
    } else {
      state.filters.add(kind);
    }
    state.rowsCache = null;
    state.visible = ROW_PAGE_SIZE;
    renderChips();
    renderList();
  });
  ui.list.addEventListener("click", (event) => {
    const target = event.target.closest("[data-side]");
    const row = event.target.closest(".compare-row");
    if (target && row) {
      reveal(target.dataset.side, row.dataset.path);
    }
  });
  ui.copyRight.addEventListener("click", () => void copyFiles("left"));
  ui.copyLeft.addEventListener("click", () => void copyFiles("right"));
  ui.copyDifferent.addEventListener("click", () => void copyFiles("different"));
}

window.FolderCompare = { open, close };
})();
