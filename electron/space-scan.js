const { spawn } = require("child_process");
const { findRcloneBinary } = require("./rclone-binary");

const PROGRESS_INTERVAL_MS = 500;
const FILES_KEPT_PER_FOLDER = 50;
const FILES_TRIM_AT = 200;
const FOLDERS_SENT_PER_LEVEL = 1000;
const SIZE_REPORT_MAX = 20000;

function createNode(name) {
  return { name, bytes: 0, count: 0, fileBytes: 0, fileCount: 0, files: [], dirs: new Map() };
}

function trimFiles(node) {
  node.files.sort((left, right) => right.size - left.size);
  node.files.length = Math.min(node.files.length, FILES_KEPT_PER_FOLDER);
}

function createTree() {
  const root = createNode("");
  let files = 0;
  let bytes = 0;

  function add(filePath, size) {
    const parts = String(filePath).split("/").filter(Boolean);
    const fileName = parts.pop();
    if (!fileName) {
      return;
    }
    const amount = Number.isFinite(size) && size > 0 ? size : 0;
    let node = root;
    node.bytes += amount;
    node.count += 1;
    for (const part of parts) {
      let child = node.dirs.get(part);
      if (!child) {
        child = createNode(part);
        node.dirs.set(part, child);
      }
      child.bytes += amount;
      child.count += 1;
      node = child;
    }
    node.fileBytes += amount;
    node.fileCount += 1;
    node.files.push({ name: fileName, size: amount });
    if (node.files.length > FILES_TRIM_AT) {
      trimFiles(node);
    }
    files += 1;
    bytes += amount;
  }

  function find(subPath) {
    let node = root;
    for (const part of String(subPath || "").split("/").filter(Boolean)) {
      node = node.dirs.get(part);
      if (!node) {
        return null;
      }
    }
    return node;
  }

  function level(subPath) {
    const node = find(subPath);
    if (!node) {
      return null;
    }
    trimFiles(node);
    const folders = [...node.dirs.values()]
      .sort((left, right) => right.bytes - left.bytes)
      .slice(0, FOLDERS_SENT_PER_LEVEL)
      .map((dir) => ({ name: dir.name, bytes: dir.bytes, count: dir.count }));
    const shownFileBytes = node.files.reduce((sum, file) => sum + file.size, 0);
    return {
      path: String(subPath || "").split("/").filter(Boolean).join("/"),
      bytes: node.bytes,
      count: node.count,
      folders,
      folderTotal: node.dirs.size,
      files: node.files.map((file) => ({ name: file.name, size: file.size })),
      otherFiles: {
        count: node.fileCount - node.files.length,
        bytes: node.fileBytes - shownFileBytes,
      },
    };
  }

  function folderSizes() {
    const result = [{ path: "", bytes: root.bytes, count: root.count }];
    const queue = [["", root]];
    while (queue.length && result.length < SIZE_REPORT_MAX) {
      const [base, node] = queue.shift();
      for (const dir of node.dirs.values()) {
        const dirPath = base ? `${base}/${dir.name}` : dir.name;
        result.push({ path: dirPath, bytes: dir.bytes, count: dir.count });
        queue.push([dirPath, dir]);
        if (result.length >= SIZE_REPORT_MAX) {
          break;
        }
      }
    }
    return result;
  }

  return {
    add,
    level,
    folderSizes,
    totals: () => ({ files, bytes }),
  };
}

function parseListingLine(line) {
  const trimmed = line.trim().replace(/,$/, "");
  if (!trimmed.startsWith("{")) {
    return null;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function scanTree(target, tree, { onProgress, onSpawn } = {}) {
  return new Promise((resolve, reject) => {
    const args = ["lsjson", "-R", "--files-only", "--fast-list", "--no-mimetype", "--no-modtime", "--", target];
    let binary;
    try {
      binary = findRcloneBinary();
    } catch (error) {
      reject(error);
      return;
    }
    const child = spawn(binary, args, { windowsHide: true, shell: false });
    onSpawn?.(child);

    let pending = "";
    let stderr = "";
    let lastReport = 0;
    let stopped = false;

    const report = (force = false) => {
      const now = Date.now();
      if (!force && now - lastReport < PROGRESS_INTERVAL_MS) {
        return;
      }
      lastReport = now;
      onProgress?.(tree.totals());
    };

    const handleLine = (line) => {
      const entry = parseListingLine(line);
      if (entry && !entry.IsDir && entry.Path) {
        tree.add(entry.Path, entry.Size);
      }
    };

    child.stdout.on("data", (chunk) => {
      pending += chunk.toString();
      const lines = pending.split(/\r?\n/);
      pending = lines.pop();
      for (const line of lines) {
        handleLine(line);
      }
      report();
    });

    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-8192);
    });

    child.on("error", (error) => {
      reject(error.code === "ENOENT" ? new Error("rclone was not found on your PATH.") : error);
    });

    child.on("close", (code) => {
      handleLine(pending);
      report(true);
      stopped = child.killed;

      const lastError = stderr
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => /ERROR|Failed/i.test(line))
        .pop()
        ?.replace(/^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}\s+)?([A-Z]+\s*:\s*)?/, "");

      if (stopped) {
        resolve({ cancelled: true, warning: "" });
        return;
      }
      if (code !== 0 && tree.totals().files === 0) {
        reject(new Error(lastError || stderr.trim() || `rclone exited with code ${code}.`));
        return;
      }
      resolve({ cancelled: false, warning: code !== 0 ? lastError || "Some folders couldn't be read." : "" });
    });
  });
}

module.exports = { createTree, scanTree };
