const { spawn } = require("child_process");
const { findRcloneBinary } = require("./rclone-binary");

const BATCH_INTERVAL_MS = 200;
const STDERR_KEPT_CHARS = 16384;

const KIND_BY_MARK = {
  "=": "same",
  "*": "different",
  "+": "left",
  "-": "right",
  "!": "error",
};

const METHOD_FLAGS = {
  checksum: [],
  size: ["--size-only"],
  download: ["--download"],
};

const NO_HASH_NOTE = /hash/i;
const NO_HASH_FALLBACK = /(can'?t compare|no common|not supported|unsupported|using size|size only|size instead)/i;
const LOG_PREFIX = /^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}\s+)?([A-Z]+)\s*:\s*/;

function parseCombinedLine(line) {
  const text = String(line).replace(/\r$/, "");
  if (text.length < 3 || text[1] !== " ") {
    return null;
  }
  const kind = KIND_BY_MARK[text[0]];
  if (!kind) {
    return null;
  }
  return { kind, path: text.slice(2) };
}

function buildCheckArgs({ left, right, method = "checksum", oneWay = false }) {
  const methodFlags = METHOD_FLAGS[method];
  if (!methodFlags) {
    throw new Error("Unknown compare method.");
  }
  return [
    "check",
    "--combined",
    "-",
    ...methodFlags,
    ...(oneWay ? ["--one-way"] : []),
    "--checkers",
    "8",
    "--",
    left,
    right,
  ];
}

function stderrLines(stderr) {
  return String(stderr)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function logMessage(line) {
  return line.replace(LOG_PREFIX, "");
}

function usedSizeFallback(stderr) {
  return stderrLines(stderr).some((line) => NO_HASH_NOTE.test(line) && NO_HASH_FALLBACK.test(line) && !/: md5 differ|: sha\d* differ/i.test(line));
}

function fatalMessage(stderr) {
  const critical = stderrLines(stderr)
    .filter((line) => /\bCRITICAL\b|Failed to create file system|directory not found|couldn't (find|list)|error listing/i.test(line))
    .pop();
  return critical ? logMessage(critical) : "";
}

function createCounts() {
  return { same: 0, different: 0, left: 0, right: 0, error: 0 };
}

function createBatcher(onBatch, counts) {
  let pending = [];
  const flush = () => {
    if (!pending.length) {
      return;
    }
    const items = pending;
    pending = [];
    onBatch?.({ items, counts: { ...counts } });
  };
  const timer = setInterval(flush, BATCH_INTERVAL_MS);
  return {
    push: (entry) => {
      counts[entry.kind] += 1;
      pending.push([entry.kind, entry.path]);
    },
    finish: () => {
      clearInterval(timer);
      flush();
    },
  };
}

function runCompare(options, { onBatch, onSpawn } = {}) {
  return new Promise((resolve, reject) => {
    let binary;
    let args;
    try {
      binary = findRcloneBinary();
      args = buildCheckArgs(options);
    } catch (error) {
      reject(error);
      return;
    }
    const child = spawn(binary, args, { windowsHide: true, shell: false, env: process.env });
    onSpawn?.(child);

    const counts = createCounts();
    const batcher = createBatcher(onBatch, counts);
    let pending = "";
    let stderr = "";

    const handleLine = (line) => {
      const entry = parseCombinedLine(line);
      if (entry) {
        batcher.push(entry);
      }
    };

    child.stdout.on("data", (chunk) => {
      pending += chunk.toString();
      const lines = pending.split("\n");
      pending = lines.pop();
      lines.forEach(handleLine);
    });

    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-STDERR_KEPT_CHARS);
    });

    child.on("error", (error) => {
      batcher.finish();
      reject(error);
    });

    child.on("close", (code) => {
      handleLine(pending);
      batcher.finish();

      if (child.killed) {
        resolve({ cancelled: true, counts, sizeFallback: false, message: "" });
        return;
      }

      const compared = Object.values(counts).reduce((sum, value) => sum + value, 0);
      const fatal = fatalMessage(stderr);
      if (code !== 0 && code !== 1 && !compared) {
        reject(new Error(fatal || stderrLines(stderr).map(logMessage).pop() || `rclone exited with code ${code}.`));
        return;
      }
      if (!compared && fatal) {
        reject(new Error(fatal));
        return;
      }
      resolve({
        cancelled: false,
        counts,
        sizeFallback: usedSizeFallback(stderr),
        message: fatal,
      });
    });
  });
}

module.exports = { parseCombinedLine, buildCheckArgs, usedSizeFallback, fatalMessage, runCompare };
