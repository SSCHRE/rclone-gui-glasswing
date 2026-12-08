const MAX_URL_LENGTH = 2000;
const MAX_CHAT_MESSAGE_LENGTH = 500;
const MAX_EMBED_FIELD_LENGTH = 1000;
const DISCORD_SUCCESS_COLOR = 0x2ecc71;
const DISCORD_FAILURE_COLOR = 0xe74c3c;
const SEND_TIMEOUT_MS = 10000;
const FORMATS = ["json", "discord", "slack"];
const EVENTS = ["job.succeeded", "job.failed"];

function defaultWebhooks() {
  return {
    onSuccess: { enabled: false, url: "" },
    onFailure: { enabled: false, url: "" },
    format: "json",
  };
}

function normalizeUrl(value) {
  return String(value || "").trim().slice(0, MAX_URL_LENGTH);
}

function isValidUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function normalizeTarget(target) {
  return {
    enabled: Boolean(target?.enabled),
    url: normalizeUrl(target?.url),
  };
}

function normalizeWebhooks(value) {
  const defaults = defaultWebhooks();
  return {
    onSuccess: normalizeTarget(value?.onSuccess),
    onFailure: normalizeTarget(value?.onFailure),
    format: FORMATS.includes(value?.format) ? value.format : defaults.format,
  };
}

function validateWebhooks(value) {
  const config = normalizeWebhooks(value);
  const sections = [
    ["When a job finishes", config.onSuccess],
    ["When a job fails", config.onFailure],
  ];
  for (const [label, target] of sections) {
    if (target.enabled && !isValidUrl(target.url)) {
      throw new Error(`${label}: enter a full http:// or https:// address.`);
    }
  }
  return config;
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours) {
    return `${hours}h ${minutes}m ${rest}s`;
  }
  if (minutes) {
    return `${minutes}m ${rest}s`;
  }
  return `${rest}s`;
}

function truncate(text, limit) {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function codeValue(text) {
  return `\`${truncate(String(text).replaceAll("`", "'"), MAX_EMBED_FIELD_LENGTH)}\``;
}

function statsFields(stats) {
  if (!stats) {
    return [];
  }
  const fields = [];
  if (stats.transferred) {
    fields.push({ name: "Transferred", value: stats.total ? `${stats.transferred} / ${stats.total}` : stats.transferred, inline: true });
  }
  if (stats.speed) {
    fields.push({ name: "Speed", value: stats.speed, inline: true });
  }
  if (Number.isFinite(stats.files)) {
    fields.push({ name: "Files", value: String(stats.files), inline: true });
  }
  if (stats.errors) {
    fields.push({ name: "Errors", value: String(stats.errors), inline: true });
  }
  return fields;
}

function buildDiscordPayload({ details, succeeded, label, finishedAt, durationSeconds }) {
  const embed = {
    title: succeeded ? `✅ ${label} finished` : `❌ ${label} failed`,
    color: succeeded ? DISCORD_SUCCESS_COLOR : DISCORD_FAILURE_COLOR,
    fields: [
      { name: "Operation", value: details.operation, inline: true },
      { name: "Duration", value: formatDuration(durationSeconds), inline: true },
      { name: "Trigger", value: details.scheduled ? "Scheduled" : "Manual", inline: true },
      { name: "Source", value: codeValue(details.source) },
      { name: "Destination", value: codeValue(details.destination) },
      ...statsFields(details.stats),
    ],
    footer: { text: "Glasswing" },
    timestamp: finishedAt.toISOString(),
  };
  if (!succeeded && details.message) {
    const message = truncate(details.message.replaceAll("```", "'''"), MAX_CHAT_MESSAGE_LENGTH);
    embed.description = `\`\`\`\n${message}\n\`\`\``;
  }
  return { username: "Glasswing", embeds: [embed] };
}

function buildPayload(event, details, format) {
  const startedAt = new Date(details.startedAt);
  const finishedAt = new Date(details.finishedAt);
  const durationSeconds = Math.max(0, Math.round((finishedAt - startedAt) / 1000));
  const name = details.name || null;
  const succeeded = event === "job.succeeded";
  const route = `${details.operation} ${details.source} → ${details.destination}`;
  const label = name ? `"${name}"` : "Job";

  if (format === "discord" || format === "slack") {
    const line = succeeded
      ? `✅ ${label} finished: ${route} (${formatDuration(durationSeconds)})`
      : `❌ ${label} failed: ${truncate(details.message || route, MAX_CHAT_MESSAGE_LENGTH)}`;
    return format === "discord"
      ? buildDiscordPayload({ details, succeeded, label, finishedAt, durationSeconds })
      : { text: line };
  }

  const payload = {
    event,
    app: "Glasswing",
    job: {
      name,
      operation: details.operation,
      source: details.source,
      destination: details.destination,
      scheduled: Boolean(details.scheduled),
    },
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationSeconds,
    message: details.message || "",
  };
  if (details.stats) {
    payload.stats = details.stats;
  }
  return payload;
}

function sampleDetails(event) {
  const finishedAt = Date.now();
  const failed = event === "job.failed";
  return {
    name: "Test webhook",
    operation: "sync",
    source: "gdrive:photos",
    destination: "/backup",
    scheduled: false,
    startedAt: finishedAt - 192000,
    finishedAt,
    message: failed ? "Couldn't reach the destination." : "Job completed successfully.",
    stats: { transferred: "1.2 GiB", total: "1.2 GiB", speed: "6.4 MiB/s", files: 42, errors: failed ? 1 : 0 },
  };
}

async function sendWebhook(url, payload) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "Glasswing" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    return { ok: response.ok, status: response.status };
  } finally {
    clearTimeout(timer);
  }
}

function describeError(error) {
  if (error?.name === "AbortError") {
    return "The request timed out.";
  }
  return error?.cause?.message || error?.message || "The request failed.";
}

async function sendTest(config, event, url) {
  if (!EVENTS.includes(event)) {
    throw new Error("Unknown event.");
  }
  const target = normalizeUrl(url);
  if (!isValidUrl(target)) {
    throw new Error("Enter a full http:// or https:// address.");
  }
  const format = normalizeWebhooks(config).format;
  try {
    const result = await sendWebhook(target, buildPayload(event, sampleDetails(event), format));
    return { ok: result.ok, status: result.status };
  } catch (error) {
    throw new Error(describeError(error));
  }
}

async function notifyJob(config, event, details) {
  const normalized = normalizeWebhooks(config);
  const target = event === "job.succeeded" ? normalized.onSuccess : normalized.onFailure;
  if (!target.enabled || !isValidUrl(target.url)) {
    return;
  }
  try {
    const result = await sendWebhook(target.url, buildPayload(event, details, normalized.format));
    if (!result.ok) {
      console.warn(`Webhook for ${event} returned HTTP ${result.status}`);
    }
  } catch (error) {
    console.warn(`Webhook for ${event} failed: ${describeError(error)}`);
  }
}

module.exports = {
  defaultWebhooks,
  normalizeWebhooks,
  validateWebhooks,
  sendTest,
  notifyJob,
};
