// Stage-logging helpers for the payload supervisor.
//
// Every line carries its own level, so the UI renders the text as it is and
// only decides the colour. There is no mapping table anywhere: if a line is
// emitted, that is the line the user reads.
//
// The encoding is not defined here. It comes from the shared library
// (packages/userland/lib/log-levels.mjs), which is the single place that knows
// a level is one C0 control character followed by a colon:
//
//   \u000e debug   \u000f info   \u0010 stage
//   \u0011 ok      \u0012 err    \u001f progress:<percent>:<label>
//
// That matters because two different stages emit these lines and one UI reads
// them: the install stage (the chat payload) and this one. They used to carry
// separate encodings that had already drifted, so half the second stage's
// output arrived unparseable.

import coreRuntime, {waitMs} from "./runtime.mjs";
import {
    LEVEL_CHARS,
    PROGRESS_CHAR,
    logLine,
    progressLine,
    parseLogLine
} from "../../../../packages/userland/lib/log-levels.mjs";

const {log} = coreRuntime;

const LOG_PAUSE_MS = 30;

let debugEnabled = false;

export function setVerboseLogging(enabled) {
    const previous = debugEnabled;
    debugEnabled = enabled === true;
    return previous;
}

export function isDebugEnabled() {
    return debugEnabled;
}

/// Decides what a raw message turns into: null drops it, a string passes it.
/// Kept for the payload supervisor, which installs it as the log policy.
export function stageOnlyLog(message) {
    if (typeof message !== "string") return null;
    const parsed = parseLogLine(message);
    if (parsed) {
        if (parsed.kind === "line" && parsed.level === "debug" && !debugEnabled)
            return null;
        return message;
    }
    // Unmarked lines are developer detail.
    return debugEnabled ? logLine("debug", message) : null;
}

async function emit(level, message) {
    await log(logLine(level, message));
}

/// Developer detail: hidden unless the debug switch is on.
export async function emitDebug(message) {
    if (!debugEnabled || !message) return;
    await emit("debug", message);
}

/// Something the user should read, but not a step they are waiting for.
export async function emitInfo(message) {
    if (message) await emit("info", message);
}

/// A step in progress: the UI shows it in the header and advances the bar.
export async function emitStage(message) {
    if (!message) return;
    await emit("stage", message);
    await waitMs(LOG_PAUSE_MS);
}

/// A milestone; the UI paints it green.
export async function emitOk(message) {
    if (message) await emit("ok", message);
}

/// A failure; the UI paints it red and ends the run.
export async function emitError(message) {
    if (message) await emit("err", message);
}

/// Advances the bar. percent is 0..100; label replaces the status text.
export async function emitProgress(percent, label) {
    await log(progressLine(percent, label || ""));
}

/// Back-compat: the old name for developer detail.
export async function emitVerboseStage(message) {
    await emitDebug(message);
}

/// Back-compat: the old "fast" stage had no pause.
export async function emitFastStage(message) {
    if (message) await emit("stage", message);
}
