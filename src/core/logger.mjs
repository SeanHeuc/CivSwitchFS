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

export async function verboseLog(message) {
    if (!verboseLogging || !message) return;
    await globalThis.log(logLine("debug", String(message)));
}
