/*
 * Host-side checks for the simplified SD layout validation.
 *
 * Only the four boot files are required, both bootstrap locations work, NSO
 * files need their four-byte magic, and optional kaiHEN/hbmenu files are not
 * reported or required.
 */

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

globalThis.__CIVSWITCH_CORE_API__ = {};

const {checkSdTree} = await import("./check-sd.mjs");
const roData = await import("../src/core/autoloader-ro-data.mjs");

const NSO = Buffer.from("NSO0");
const BIN = Buffer.from([0x0c, 0xa0, 0x88, 0xd2]);

async function write(root, rel, bytes) {
    const target = path.join(root, ...rel.split("/").filter(Boolean));
    await fs.mkdir(path.dirname(target), {recursive: true});
    await fs.writeFile(target, bytes);
}

async function withRoot(fn) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "cfs-sd-"));

    try {
        return await fn(root);
    } finally {
        await fs.rm(root, {recursive: true, force: true});
    }
}

assert.equal(roData.FIRMWARE_VERSION, "23.0.1");
assert.equal(roData.RO_TITLE, 0x0400000000000037n);
assert.equal(roData.RO_POLICY_HEX.slice(0, 8), "4d455441");

await withRoot(async root => {
    await write(root, "/kaihen/bin/bootstrap.bin", BIN);
    await write(root, "/kaihen/bin/ro/main", NSO);
    await write(root, "/kaihen/bin/hen/main", NSO);
    await write(root, "/kaihen/bin/game/main", NSO);

    const report = await checkSdTree(root);

    assert.equal(report.ok, true);
    assert.deepEqual(report.missingOptional, []);
    assert.equal(report.files.length, 4);
});

await withRoot(async root => {
    await write(root, "/kaihen/bootstrap.bin", BIN);
    await write(root, "/kaihen/ro/main", NSO);
    await write(root, "/kaihen/bin/hen/main", NSO);
    await write(root, "/kaihen/bin/game/main", NSO);

    const report = await checkSdTree(root);

    assert.equal(report.ok, true, "the alternate bootstrap and ro paths are accepted");
});

await withRoot(async root => {
    await write(root, "/kaihen/bin/bootstrap.bin", BIN);
    await write(root, "/kaihen/bin/ro/main", Buffer.from("BAD!"));
    await write(root, "/kaihen/bin/hen/main", NSO);
    await write(root, "/kaihen/bin/game/main", NSO);

    const report = await checkSdTree(root);

    assert.equal(report.ok, false, "a bad NSO header rejects the file");
    assert.equal(report.missingRequired.includes("/kaihen/bin/ro/main or /kaihen/ro/main"), true);
});

console.log("SD layout checks passed");
