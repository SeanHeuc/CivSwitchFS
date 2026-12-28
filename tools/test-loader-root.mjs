/*
 * Host-side regression for Loader-root discovery.
 *
 * The table read is bounded to its first mapped page, candidates must carry
 * the root metadata tag and a live domain owner, and an in-window object
 * must carry the root-family vtable. Stale/out-of-window owners are rejected
 * without dereferencing them.
 */

import assert from "node:assert/strict";

globalThis.__CIVSWITCH_CORE_API__ = {};
globalThis.log = () => Promise.resolve();

const {
    findLoaderRoot,
    loaderRootTableCandidates,
    sameLoaderRootCandidates,
    validateLoaderRootCandidate
} = await import("../src/core/autoloader-fs.mjs");

const TABLE = 0x100000000;
const CAPTURE_START = 0x100000000;
const CAPTURE_END = CAPTURE_START + 0x4d8000;
const MANAGER = 0x100001000;
const ROOT_VPTR = 0x5000000000;
const OWNER = 0x100100000;
const OBJECT = 0x100101000;
const METADATA = ROOT_VPTR + 0x5880;
const OWNER_VT1 = ROOT_VPTR + 0x28e0;
const OWNER_VT2 = ROOT_VPTR + 0x2938;
const OBJECT_VT = ROOT_VPTR + 0x1ea0;

function writeU64(bytes, offset, value) {
    let remaining = BigInt(value);
    for (let i = 0; i < 8; i++) {
        bytes[offset + i] = Number(remaining & 0xffn);
        remaining >>= 8n;
    }
}

function writeU32(bytes, offset, value) {
    bytes[offset] = value & 0xff;
    bytes[offset + 1] = value >>> 8 & 0xff;
    bytes[offset + 2] = value >>> 16 & 0xff;
    bytes[offset + 3] = value >>> 24 & 0xff;
}

function pageWithCandidate(owner, object, metadata) {
    const page = new Uint8Array(0x4000);

    writeU64(page, 0x18, owner);
    writeU64(page, 0x20, object);
    writeU64(page, 0x28, metadata);
    return Array.from(page);
}

const layout = {table: TABLE, manager: MANAGER, rootVptr: ROOT_VPTR,
    captureStart: CAPTURE_START, captureEnd: CAPTURE_END};
const page = pageWithCandidate(OWNER, OBJECT, METADATA);
const candidates = loaderRootTableCandidates(page, TABLE, METADATA);

assert.equal(candidates.length, 1);
assert.equal(candidates[0].id, 1);
assert.equal(candidates[0].entry, TABLE);
assert.equal(candidates[0].owner, OWNER);
assert.equal(candidates[0].object, OBJECT);
assert.equal(sameLoaderRootCandidates(candidates, candidates.slice()), true);
assert.equal(sameLoaderRootCandidates(candidates, []), false);

const ownerPage = new Array(0x20).fill(0);
writeU64(ownerPage, 0, OWNER_VT1);
writeU64(ownerPage, 8, OWNER_VT2);
writeU64(ownerPage, 0x18, MANAGER);
const objectPage = new Array(0x20).fill(0);
writeU64(objectPage, 0, OBJECT_VT);

const reads = [];
const input = {
    domainLayout: layout,
    async readFsMemory(address, length, label) {
        reads.push({address, length, label});

        if (address === TABLE && length === 0x4000) {
            return page.slice();
        }

        if (address === OWNER && length === 0x20) {
            return ownerPage.slice();
        }

        if (address === OBJECT && length === 0x20) {
            return objectPage.slice();
        }

        throw new Error("unexpected read 0x" + Number(address).toString(16) +
            "+" + length);
    }
};

assert.equal(await validateLoaderRootCandidate(input, layout, candidates[0]), true);

const found = await findLoaderRoot(input);
assert.equal(found.entry, TABLE);
assert.equal(found.object, OBJECT);
assert.equal(found.owner, OWNER);
assert.equal(found.entryBytes.length, 0x30);
assert.equal(await findLoaderRoot(input), found, "the found root is cached");
assert.equal(reads.every(read => read.length <= 0x4000), true,
             "no read exceeds the bounded table/object pages");

const outside = {...candidates[0], owner: CAPTURE_END + 0x1000};
assert.equal(await validateLoaderRootCandidate(input, layout, outside), false,
             "an owner outside the verified capture window is refused");

const badOwnerInput = {
    domainLayout: layout,
    async readFsMemory(address, length) {
        if (address === OWNER && length === 0x20) {
            const bad = ownerPage.slice();
            writeU32(bad, 0x18, 0);
            return bad;
        }

        if (address === OBJECT && length === 0x20) {
            return objectPage.slice();
        }

        throw new Error("unexpected read");
    }
};
assert.equal(await validateLoaderRootCandidate(badOwnerInput, layout,
                                               candidates[0]), false, "a stale owner wrapper is refused");

const badObjectInput = {
    domainLayout: layout,
    async readFsMemory(address, length) {
        if (address === OWNER && length === 0x20) {
            return ownerPage.slice();
        }

        if (address === OBJECT && length === 0x20) {
            return new Array(0x20).fill(0);
        }

        throw new Error("unexpected read");
    }
};
assert.equal(await validateLoaderRootCandidate(badObjectInput, layout,
                                               candidates[0]), false, "an in-window non-root object is refused");

console.log("Loader-root discovery checks passed");
