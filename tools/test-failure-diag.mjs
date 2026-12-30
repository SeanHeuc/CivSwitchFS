/*
 * Host tests for autoloader-diag.mjs classification and recovery wording,
 * including the Reddit 1.7.7 timeout case.
 */

import assert from "node:assert/strict";
import {
    classifyKaihenFailure,
    recoverySummaryLine
} from "../src/core/autoloader-diag.mjs";
import {fnv1a32Hex} from "../src/core/autoloader-donor.mjs";

const reddit = classifyKaihenFailure({
    phase: "boot",
    message: "bootstrap thread did not exit in time (20000ms) at op=18(plugin-scan) result=0x0"
});
assert.equal(reddit.category, "bootstrap-timeout");
assert.equal(reddit.kaihenIssue, true);
assert.match(reddit.hint, /BOOT-TRACE/);

const unsafeReddit = recoverySummaryLine(reddit, false);
assert.ok(unsafeReddit.startsWith("STATE IS UNSAFE"), "keeps existing fatal marker");
assert.match(unsafeReddit, /Console\/save are safe/);
assert.match(unsafeReddit, /Hold Power 15s|hold Power 15s/);
assert.ok(unsafeReddit.length <= 155, "fits one panel row without wrapping too wide");

const safeRetire = recoverySummaryLine(reddit, true);
assert.ok(safeRetire.startsWith("STATE IS SAFE TO RESTART"));
assert.match(safeRetire, /close Civ7 normally/);

const prepSd = classifyKaihenFailure({
    phase: "prepare",
    message: "SD card is missing or has invalid kaihen/bin/ro/main"
});
assert.equal(prepSd.category, "sd-files");
assert.equal(prepSd.kaihenIssue, true);

const prepDonor = classifyKaihenFailure({
    phase: "prepare",
    message: "RO donor package OpenFileSystemWithId failed: result=0x200"
});
assert.equal(prepDonor.category, "donor");
assert.equal(prepDonor.kaihenIssue, true);

const bootRet = classifyKaihenFailure({
    phase: "boot",
    message: "bootstrap startup operation failed: 0x99000c08"
});
assert.equal(bootRet.category, "bootstrap");

const launch = classifyKaihenFailure({
    phase: "boot",
    message: "event launch did not reach the CodeFS mount"
});
assert.equal(launch.category, "launch");
assert.equal(launch.kaihenIssue, true);

const fsStage = classifyKaihenFailure({
    phase: "fs",
    message: "no thread scheduling"
});
assert.equal(fsStage.kaihenIssue, false);
const fsLine = recoverySummaryLine(fsStage, false);
assert.ok(fsLine.startsWith("STATE IS UNSAFE"));
assert.doesNotMatch(fsLine, /Console\/save are safe/);


const threadLiveLine = recoverySummaryLine(reddit, false, true);
assert.ok(threadLiveLine.startsWith("STATE IS UNSAFE"));
assert.match(threadLiveLine, /bootstrap still running/);
assert.match(threadLiveLine, /Console\/save safe/);
assert.ok(threadLiveLine.length <= 155, "threadLive line fits panel width");

assert.equal(fnv1a32Hex([]), "811c9dc5");
assert.equal(fnv1a32Hex([0x61]), "e40c292c");
assert.equal(fnv1a32Hex([0x61, 0x62], 1), "e40c292c");

console.log("Failure classification and recovery wording tests passed");
