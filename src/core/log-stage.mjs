// Stage-logging helpers for the payload supervisor.
//
// Every line carries its own level, so the UI renders the text as it is and
// only decides the colour. There is no mapping table anywhere: if a line is
// emitted, that is the line the user reads.
//
// Marker format, prefixed to the message:
//
//   \u0001<level>:<text>
//
// level is one of
//   debug   hidden unless the debug switch is on (grey when shown)
//   info    shown, grey
//   stage   shown, amber -- this is a step the user is waiting for
//   ok      shown, green -- a milestone
//   err     shown, red   -- a failure; the UI finishes the run red
//
// A separate progress marker carries the bar:
//
//   \u0002<percent>:<label>

import coreRuntime, {waitMs} from "./runtime.mjs";

const {log} = coreRuntime;

const LEVEL_MARKER = "";
const PROGRESS_MARKER = "";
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
    if (message.startsWith(LEVEL_MARKER)) {
        if (message.startsWith(LEVEL_MARKER + "debug:") && !debugEnabled)
            return null;
        return message;
    }
    if (message.startsWith(PROGRESS_MARKER)) return message;
    // Unmarked lines are developer detail.
    return debugEnabled ? LEVEL_MARKER + "debug:" + message : null;
}

async function emit(level, message) {
    await log(LEVEL_MARKER + level + ":" + message);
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

/// A step in progress: the UI turns the bar on this.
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
    await log(PROGRESS_MARKER + Math.max(0, Math.min(100, percent)) + ":" +
        (label || ""));
}

/// Back-compat: the old name for developer detail.
export async function emitVerboseStage(message) {
    await emitDebug(message);
}

/// Back-compat: the old "fast" stage had no pause.
export async function emitFastStage(message) {
    if (message) await emit("stage", message);
}
