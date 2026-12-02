(() => {
const ui = {
  dialog: document.getElementById("space-dialog"),
  title: document.getElementById("space-title"),
  crumbs: document.getElementById("space-crumbs"),
  status: document.getElementById("space-status"),
  list: document.getElementById("space-list"),
  stopBtn: document.getElementById("space-cancel"),
  openBtn: document.getElementById("space-open"),
  closeBtn: document.getElementById("space-close"),
  xBtn: document.getElementById("space-x"),
};

let options = {};
let state = null;
let scanCounter = 0;
let stopProgress = null;
let refreshing = false;
let refreshAgain = false;

function formatBytes(size) {
  return window.RemoteBrowser?.formatBytes(size) ?? String(size);
}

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

function fileCount(count) {
  return `${count.toLocaleString()} file${count === 1 ? "" : "s"}`;
}

function splitTarget(target) {
  const colon = target.indexOf(":");
  return { remote: target.slice(0, colon), subPath: trimSlashes(target.slice(colon + 1)) };
}

function trimSlashes(value) {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === "/") {
    start += 1;
  }
  while (end > start && value[end - 1] === "/") {
    end -= 1;
  }
  return value.slice(start, end);
}

function joinRel(base, name) {
  return base ? `${base}/${name}` : name;
}

function absoluteSubPath(rel) {
  return joinRel(state.subPath, rel).replace(/^\/+/, "");
}

function rootLabel() {
  return `${state.remote}:${state.subPath}`;
}

function renderCrumbs() {
  const parts = state.rel ? state.rel.split("/") : [];
  const nodes = [];
  const add = (label, rel) => {
    if (nodes.length) {
      nodes.push(el("span", "space-crumb-sep", "/"));
    }
    const last = rel === state.rel;
    const crumb = el(last ? "span" : "button", last ? "space-crumb is-current" : "space-crumb", label);
    if (!last) {
      crumb.type = "button";
      crumb.addEventListener("click", () => goTo(rel));
    }
    nodes.push(crumb);
  };
  add(rootLabel(), "");
  let walked = "";
  for (const part of parts) {
    walked = joinRel(walked, part);
    add(part, walked);
  }
  ui.crumbs.replaceChildren(...nodes);
}

function renderStatus() {
  const { scanning, files, bytes, message } = state;
  const text = el("span", "space-status-text");
  if (scanning) {
    const spinner = el("span", "browse-loading-spinner is-small");
    spinner.setAttribute("aria-hidden", "true");
    text.textContent = files ? `Scanning… ${fileCount(files)} · ${formatBytes(bytes)} so far` : "Scanning…";
    ui.status.replaceChildren(spinner, text);
  } else {
    text.textContent = message || `${fileCount(files)} · ${formatBytes(bytes)} in total`;
    ui.status.replaceChildren(text);
  }
  ui.status.classList.toggle("is-error", Boolean(state.failed));
  ui.stopBtn.classList.toggle("hidden", !scanning);
}

function barRow(row, share) {
  const track = el("span", "space-bar");
  const fill = el("span", "space-bar-fill");
  fill.style.width = `${Math.max(share > 0 ? 1.5 : 0, share * 100).toFixed(1)}%`;
  track.append(fill);
  row.append(track);
}

function buildRow({ name, bytes, count, isDir, muted }, total, largest) {
  const row = el(isDir ? "button" : "div", `space-row${isDir ? " is-folder" : ""}${muted ? " is-muted" : ""}`);
  if (isDir) {
    row.type = "button";
    row.addEventListener("click", () => goTo(joinRel(state.rel, name)));
  }
  const nameCell = el("span", "space-col-name space-name");
  const icon = el("span", "browse-entry-icon");
  icon.dataset.kind = muted ? "file" : window.RemoteBrowser?.entryKind(name, isDir) || "file";
  icon.setAttribute("aria-hidden", "true");
  const label = el("span", "space-name-text", name);
  label.title = name;
  nameCell.append(icon, label);
  row.append(nameCell);
  const share = total > 0 ? bytes / total : 0;
  barRow(row, largest > 0 ? bytes / largest : 0);
  row.append(el("span", "space-col-size", formatBytes(bytes)));
  const pct = share * 100;
  row.append(el("span", "space-col-pct", pct > 0 && pct < 1 ? "<1%" : `${Math.round(pct)}%`));
  row.append(el("span", "space-col-count", count != null ? count.toLocaleString() : ""));
  return row;
}

function renderLevel(level) {
  if (!level) {
    ui.list.replaceChildren(el("p", "space-empty", state.scanning ? "Nothing found here yet." : "Nothing here."));
    return;
  }
  const rows = [
    ...level.folders.map((folder) => ({ name: folder.name, bytes: folder.bytes, count: folder.count, isDir: true })),
    ...level.files.map((file) => ({ name: file.name, bytes: file.size, count: null, isDir: false })),
  ];
  if (level.otherFiles.count > 0) {
    rows.push({
      name: `${fileCount(level.otherFiles.count)} not shown`,
      bytes: level.otherFiles.bytes,
      count: level.otherFiles.count,
      isDir: false,
      muted: true,
    });
  }
  rows.sort((left, right) => right.bytes - left.bytes);
  if (!rows.length) {
    ui.list.replaceChildren(el("p", "space-empty", "This folder has no files in it."));
    return;
  }
  const largest = rows[0].bytes;
  ui.list.replaceChildren(...rows.map((row) => buildRow(row, level.bytes, largest)));
}

async function refreshLevel({ resetScroll = false } = {}) {
  if (!state) {
    return;
  }
  if (refreshing) {
    refreshAgain = true;
    return;
  }
  refreshing = true;
  const current = state;
  const rel = state.rel;
  let level = null;
  try {
    level = await window.rcloneGui.getSpaceLevel({ scanId: current.scanId, subPath: rel });
  } catch {
    level = null;
  }
  refreshing = false;
  if (state !== current || state.rel !== rel) {
    if (state === current) {
      void refreshLevel({ resetScroll });
    }
    return;
  }
  const scrollTop = ui.list.scrollTop;
  renderLevel(level);
  ui.list.scrollTop = resetScroll ? 0 : scrollTop;
  if (refreshAgain) {
    refreshAgain = false;
    void refreshLevel();
  }
}

function goTo(rel) {
  if (!state || state.rel === rel) {
    return;
  }
  state.rel = rel;
  renderCrumbs();
  void refreshLevel({ resetScroll: true });
}

function sizeKeyFor(rel) {
  const base = rootLabel();
  if (!rel) {
    return base;
  }
  return base.endsWith(":") ? `${base}${rel}` : `${base}/${rel}`;
}

function reportSizes(folders) {
  options.onSizes?.(folders.map((folder) => ({ path: sizeKeyFor(folder.path), bytes: folder.bytes, count: folder.count })));
}

function onDialogKeydown(event) {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    close();
  }
}

async function runScan(current) {
  let outcome = null;
  try {
    outcome = await window.rcloneGui.scanRemoteSpace({ remotePath: rootLabel(), scanId: current.scanId });
  } catch (error) {
    outcome = { ok: false, message: String(error?.message || "The scan failed.").replace(/^Error invoking remote method '[^']+': (Error: )?/, "") };
  }
  if (state !== current) {
    return;
  }
  current.scanning = false;
  if (!outcome.ok) {
    current.failed = true;
    current.message = outcome.message || "The scan failed.";
  } else {
    current.files = outcome.files;
    current.bytes = outcome.bytes;
    if (outcome.cancelled) {
      current.message = `Scan stopped. Showing what was found so far (${fileCount(outcome.files)} · ${formatBytes(outcome.bytes)}).`;
    } else if (outcome.warning) {
      current.message = `${fileCount(outcome.files)} · ${formatBytes(outcome.bytes)} in total. ${outcome.warning}`;
    } else {
      reportSizes(outcome.folders || []);
    }
  }
  renderStatus();
  void refreshLevel();
}

function open(target) {
  if (!window.rcloneGui?.scanRemoteSpace || !target || !target.includes(":")) {
    return;
  }
  teardown();
  scanCounter += 1;
  const { remote, subPath } = splitTarget(target);
  state = {
    scanId: `${Date.now()}-${scanCounter}`,
    remote,
    subPath,
    rel: "",
    scanning: true,
    failed: false,
    files: 0,
    bytes: 0,
    message: "",
  };
  const current = state;
  stopProgress = window.rcloneGui.onSpaceScanProgress?.((progress) => {
    if (state !== current || progress.scanId !== current.scanId) {
      return;
    }
    current.files = progress.files;
    current.bytes = progress.bytes;
    renderStatus();
    void refreshLevel();
  });
  ui.title.textContent = "What's using space";
  ui.list.replaceChildren();
  renderCrumbs();
  renderStatus();
  ui.dialog.classList.remove("hidden");
  ui.dialog.setAttribute("aria-hidden", "false");
  document.addEventListener("keydown", onDialogKeydown, true);
  ui.closeBtn.focus();
  void runScan(current);
}

function teardown() {
  stopProgress?.();
  stopProgress = null;
  document.removeEventListener("keydown", onDialogKeydown, true);
  if (state) {
    void window.rcloneGui.releaseSpaceScan?.(state.scanId);
    state = null;
  }
  refreshing = false;
  refreshAgain = false;
}

function close() {
  teardown();
  ui.dialog.classList.add("hidden");
  ui.dialog.setAttribute("aria-hidden", "true");
}

function openInBrowse() {
  if (!state) {
    return;
  }
  const { remote } = state;
  const subPath = absoluteSubPath(state.rel);
  close();
  options.onOpenInBrowse?.(remote, subPath);
}

function init(initOptions = {}) {
  options = initOptions;
  ui.closeBtn?.addEventListener("click", close);
  ui.xBtn?.addEventListener("click", close);
  ui.openBtn?.addEventListener("click", openInBrowse);
  ui.stopBtn?.addEventListener("click", () => void window.rcloneGui.cancelSpaceScan?.());
  for (const closer of ui.dialog?.querySelectorAll("[data-space-close]") || []) {
    closer.addEventListener("click", close);
  }
}

window.SpaceAnalyzer = { init, open, close };
})();
