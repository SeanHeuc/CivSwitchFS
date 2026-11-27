// The payload's two log channels.
//
// Upstream emitted bare strings. The autoloader's pipeline carries a level with
// every line and classifies an unmarked line as developer detail -- so a bare
// string here would reach the socket and never the screen. The mapping is
// therefore explicit and lives at the producer:
//
//   log()         info   -- a line the person watching should read
//   verboseLog()  debug  -- timing tables and per-wave diagnostics
//
// There is no table anywhere else: a producer that calls log() has already
// decided the line matters.
import {logLine} from "../../../../packages/userland/lib/log-levels.mjs";

let verboseLogging = false;

export function setVerboseLogging(enabled) {
    const previous = verboseLogging;
    verboseLogging = enabled === true;
    return previous;
}

export function isVerboseLogging() {
    return verboseLogging;
}

export function log(message) {
    return globalThis.log(logLine("info", String(message)));
}

/// Info without the String() dance at every call site. Used by the overlay's
/// detail lines, which are numerous and none of them a step in progress.
export function emitInfo(message) {
    if (!message) return Promise.resolve();
    return globalThis.log(logLine("info", String(message)));
}

export async function verboseLog(message) {
    if (!verboseLogging || !message) return;
    await globalThis.log(logLine("debug", String(message)));
}

/// Developer detail that must be emitted even when the verbose switch is off.
///
/// The deferred wave dump is flushed after the run has restored the switch, so
/// routing it through verboseLog() would silently drop it. It is debug-level
/// either way: the panel never shows it, the development channel always gets it.
export function debugLog(message) {
    if (!message) return Promise.resolve();
    return globalThis.log(logLine("debug", String(message)));
}

/// A step in progress, emitted at stage level without the pause the old
/// log-stage helper added. The autoloader overlay uses this for its own
/// progress lines; the copy table decides their wording and the bar.
export async function emitFastStage(message) {
    if (!message) return;
    await globalThis.log(logLine("stage", String(message)));
}
