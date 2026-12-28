#!/usr/bin/env node
/*
 * PC-side check of the SD-card layout expected by the persistent autoloader.
 *
 * Only the files required to boot kaiHEN are checked, and each check is just
 * existence plus a small header signature where the format has one. Both
 * bootstrap locations are accepted without a warning. Optional kaiHEN and
 * hbmenu files are not checked or reported.
 */

import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";

const NSO_MAGIC = [0x4e, 0x53, 0x4f, 0x30];
const REQUIRED = [
    {name: "bootstrap", candidates: ["/kaihen/bin/bootstrap.bin", "/kaihen/bootstrap.bin"],
        magic: null},
    {name: "ro", candidates: ["/kaihen/bin/ro/main", "/kaihen/ro/main"],
        magic: NSO_MAGIC},
    {name: "hen", candidates: ["/kaihen/bin/hen/main"], magic: NSO_MAGIC},
    {name: "game", candidates: ["/kaihen/bin/game/main"], magic: NSO_MAGIC}
];

function resolvePath(root, sdPath) {
    return path.join(root, ...sdPath.split("/").filter(Boolean));
}

async function statFile(root, sdPath) {
    try {
        const info = await fs.stat(resolvePath(root, sdPath));
        return info.isFile() ? {present: true, size: info.size} : {present: false, size: 0};
    } catch {
        return {present: false, size: 0};
    }
}

async function readHead(filePath, length) {
    let handle;

    try {
        handle = await fs.open(filePath, "r");
        const buffer = Buffer.alloc(length);
        const {bytesRead} = await handle.read(buffer, 0, length, 0);
        return buffer.subarray(0, bytesRead);
    } catch {
        return null;
    } finally {
        if (handle) {
            await handle.close();
        }
    }
}

function headerMatches(head, magic) {
    if (!head || head.length < 4) {
        return false;
    }

    if (!magic) {
        return [...head].some(byte => byte !== 0);
    }

    return magic.every((byte, index) => head[index] === byte);
}

export async function checkSdTree(root) {
    const files = [];
    const missingRequired = [];

    for (const entry of REQUIRED) {
        let found = null;

        for (const candidate of entry.candidates) {
            const info = await statFile(root, candidate);

            if (!info.present) {
                continue;
            }

            const head = await readHead(resolvePath(root, candidate), 4);

            if (!headerMatches(head, entry.magic)) {
                continue;
            }

            found = {name: entry.name, path: candidate, ...info, headerOk: true};
            break;
        }

        if (found) {
            files.push({...found, required: true});
        } else {
            const display = entry.candidates.join(" or ");
            files.push({name: entry.name, path: display, present: false,
                required: true, size: 0, headerOk: false});
            missingRequired.push(display);
        }
    }

    return {root, files, missingRequired, missingOptional: [],
        ok: missingRequired.length === 0};
}

async function main() {
    const args = process.argv.slice(2);

    if (args.length !== 1 || args[0] === "--help" || args[0] === "-h") {
        console.log("Usage: node tools/check-sd.mjs <sd-root>");
        return args.length === 1 ? 0 : 2;
    }

    const root = path.resolve(args[0]);
    let info;
    try {
        info = await fs.stat(root);
    } catch {
        console.error("SD root not found: " + root);
        return 1;
    }

    if (!info.isDirectory()) {
        console.error("SD root is not a directory: " + root);
        return 1;
    }

    const report = await checkSdTree(root);
    console.log("kaiHEN SD layout check: " + root);
    for (const file of report.files) {
        const tag = file.present ? "[ ok ]" : "[FAIL]";
        const detail = file.present ? file.size + " bytes" : "missing";
        console.log(tag + " required " + file.path + " (" + detail + ")");
    }

    if (!report.ok) {
        console.error("Missing required files: " + report.missingRequired.join(", "));
        return 1;
    }

    console.log("SD layout OK: all required kaiHEN files present.");
    return 0;
}

if (process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exitCode = await main();
}
