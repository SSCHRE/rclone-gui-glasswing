const fs = require("fs");
const path = require("path");

function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function findRcloneBinary() {
  const fileName = process.platform === "win32" ? "rclone.exe" : "rclone";
  const found = String(process.env.PATH || "")
    .split(path.delimiter)
    .filter((dir) => dir && path.isAbsolute(dir))
    .map((dir) => path.join(dir, fileName))
    .find(isFile);
  if (!found) {
    throw new Error("rclone was not found on your PATH.");
  }
  return found;
}

module.exports = { findRcloneBinary };
