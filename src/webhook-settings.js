(() => {
const wh = {
  button: document.getElementById("webhooks-button"),
  dialog: document.getElementById("webhooks-dialog"),
  sections: [...document.querySelectorAll("#webhooks-dialog .webhooks-section")].map((root) => ({
    root,
    event: root.dataset.webhookEvent,
    toggle: root.querySelector("[data-webhook-toggle]"),
    target: root.querySelector("[data-webhook-target]"),
    url: root.querySelector("[data-webhook-url]"),
    testBtn: root.querySelector("[data-webhook-test]"),
    result: root.querySelector("[data-webhook-result]"),
  })),
  formats: [...document.querySelectorAll("#webhooks-format input")],
  error: document.getElementById("webhooks-error"),
  cancelBtn: document.getElementById("webhooks-cancel"),
  saveBtn: document.getElementById("webhooks-save"),
};

const CONFIG_KEYS = { "job.succeeded": "onSuccess", "job.failed": "onFailure" };
const URL_ERROR = "Enter a full http:// or https:// address.";

let currentConfig = { onSuccess: { enabled: false, url: "" }, onFailure: { enabled: false, url: "" }, format: "json" };

function cleanError(error, fallback) {
  return String(error?.message || fallback).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
}

function isValidUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function selectedFormat() {
  return wh.formats.find((input) => input.checked)?.value ?? "json";
}

function setResult(element, state, text) {
  element.dataset.state = state;
  element.textContent = text;
}

function updateSection(section) {
  section.target.classList.toggle("hidden", !section.toggle.checked);
  if (!section.toggle.checked) {
    setResult(section.result, "", "");
  }
}

function fillForm() {
  for (const section of wh.sections) {
    const target = currentConfig[CONFIG_KEYS[section.event]];
    section.toggle.checked = target.enabled;
    section.url.value = target.url;
    setResult(section.result, "", "");
    updateSection(section);
  }
  for (const input of wh.formats) {
    input.checked = input.value === currentConfig.format;
  }
  setResult(wh.error, "error", "");
}

function readForm() {
  const config = { format: selectedFormat() };
  for (const section of wh.sections) {
    config[CONFIG_KEYS[section.event]] = {
      enabled: section.toggle.checked,
      url: section.url.value.trim(),
    };
  }
  return config;
}

function onKeydown(event) {
  if (event.key === "Escape") {
    event.stopPropagation();
    close();
  } else if (event.key === "Enter" && event.target.tagName === "INPUT" && event.target.type === "url") {
    event.preventDefault();
    void save();
  }
}

function open() {
  fillForm();
  wh.dialog.classList.remove("hidden");
  wh.dialog.setAttribute("aria-hidden", "false");
  document.addEventListener("keydown", onKeydown, true);
  wh.sections[0].toggle.focus();
}

function close() {
  wh.dialog.classList.add("hidden");
  wh.dialog.setAttribute("aria-hidden", "true");
  document.removeEventListener("keydown", onKeydown, true);
}

async function save() {
  const config = readForm();
  const invalid = wh.sections.find((section) => {
    const target = config[CONFIG_KEYS[section.event]];
    return target.enabled && !isValidUrl(target.url);
  });
  if (invalid) {
    setResult(wh.error, "error", URL_ERROR);
    invalid.url.focus();
    return;
  }
  wh.saveBtn.disabled = true;
  try {
    currentConfig = await window.rcloneGui.setWebhooks(config);
    close();
  } catch (error) {
    setResult(wh.error, "error", cleanError(error, "Could not save the webhooks."));
  } finally {
    wh.saveBtn.disabled = false;
  }
}

async function sendTest(section) {
  const url = section.url.value.trim();
  if (!isValidUrl(url)) {
    setResult(section.result, "error", URL_ERROR);
    return;
  }
  section.testBtn.disabled = true;
  setResult(section.result, "", "Sending...");
  try {
    const result = await window.rcloneGui.testWebhook(section.event, url, selectedFormat());
    setResult(
      section.result,
      result.ok ? "ok" : "error",
      result.ok ? `Test sent (HTTP ${result.status})` : `The server answered with HTTP ${result.status}.`,
    );
  } catch (error) {
    setResult(section.result, "error", cleanError(error, "The test could not be sent."));
  } finally {
    section.testBtn.disabled = false;
  }
}

for (const section of wh.sections) {
  section.toggle.addEventListener("change", () => {
    updateSection(section);
    if (section.toggle.checked) {
      section.url.focus();
    }
  });
  section.testBtn.addEventListener("click", () => void sendTest(section));
}
wh.button.addEventListener("click", open);
wh.cancelBtn.addEventListener("click", close);
wh.dialog.querySelector("[data-webhooks-close]").addEventListener("click", close);
wh.saveBtn.addEventListener("click", () => void save());

if (window.rcloneGui?.getWebhooks) {
  window.rcloneGui.getWebhooks().then((value) => {
    currentConfig = value;
  }, () => {});
}
})();
