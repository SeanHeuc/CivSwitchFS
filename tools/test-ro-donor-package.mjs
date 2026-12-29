/*
 * Host tests for the ExeFS RO donor package builder, live policy validation,
 * and the zero-commit cache-hit contract of ensureRoDonorCache().
 */

import assert from "node:assert/strict";
import {
    buildRoDonorPackage,
    validateRoPolicy,
    ensureRoDonorCache,
    DONOR_CACHE_PATH,
    DONOR_PACKAGE_FSPATH
} from "../src/core/autoloader-donor.mjs";

function align32(value) {
    return Math.floor((value + 0x1f) / 0x20) * 0x20;
}

function readU32(bytes, offset) {
    return (bytes[offset] |
        (bytes[offset + 1] << 8) |
        (bytes[offset + 2] << 16) |
        (bytes[offset + 3] << 24)) >>> 0;
}

function readU64Num(bytes, offset) {
    let v = 0n;
    for (let i = 7; i >= 0; i--) {
        v = (v << 8n) | BigInt(bytes[offset + i]);
    }
    return Number(v);
}

// Reference builder mirroring kaihen common/policy_package.cpp writeExeFsPackage.
function referencePackage(mainBytes, policy) {
    const headerSize = 16 + 2 * 24 + "main".length + 1 + "main.npdm".length + 1;
    const policyOffset = align32(mainBytes.length);
    const out = new Array(headerSize + policyOffset + policy.length).fill(0);
    for (const [i, ch] of [..."PFS0"].entries()) {
        out[i] = ch.charCodeAt(0);
    }
    const dv = new DataView(new ArrayBuffer(out.length));
    const u8 = new Uint8Array(dv.buffer);
    u8.set([0x50, 0x46, 0x53, 0x30], 0);
    dv.setUint32(4, 2, true);
    dv.setUint32(8, 15, true);
    dv.setBigUint64(16, 0n, true);
    dv.setBigUint64(24, BigInt(mainBytes.length), true);
    dv.setUint32(32, 0, true);
    dv.setBigUint64(40, BigInt(policyOffset), true);
    dv.setBigUint64(48, BigInt(policy.length), true);
    dv.setUint32(56, 5, true);
    u8.set(Array.from("main\0main.npdm\0", c => c.charCodeAt(0)), 64);
    u8.set(mainBytes, headerSize);
    u8.set(policy, headerSize + policyOffset);
    return Array.from(u8);
}

function makePolicy(size = 1264, seed = 7) {
    const out = new Array(size).fill(0);
    out[0] = 0x4d; out[1] = 0x45; out[2] = 0x54; out[3] = 0x41;
    for (let i = 4; i < size; i++) {
        out[i] = (i * 31 + seed) & 0xff;
    }
    return out;
}

assert.equal(DONOR_CACHE_PATH, "/kaihen/cache/ro-donor.nsp");
assert.equal(DONOR_PACKAGE_FSPATH, "@Sdcard:/kaihen/cache/ro-donor.nsp");

const policy = makePolicy(1264, 7);
assert.equal(validateRoPolicy(policy).length, 1264);
assert.throws(() => validateRoPolicy([0x4d, 0x45, 0x54, 0x41]), /invalid live RO policy size/);
const badMagic = policy.slice();
badMagic[0] = 0x58;
assert.throws(() => validateRoPolicy(badMagic), /META NPDM/);
assert.throws(() => validateRoPolicy(new Array(0x8001).fill(0x4d)), /invalid live RO policy size/);

for (const mainSize of [0x1013, 0x20, 44220]) {
    const mainBytes = Array.from({length: mainSize}, (_, i) => (i * 17 + 3) & 0xff);
    const pkg = buildRoDonorPackage(mainBytes, policy);
    const headerSize = 16 + 2 * 24 + 5 + 10;
    assert.deepEqual(pkg, referencePackage(mainBytes, policy), "PFS0 layout matches native writeExeFsPackage");

    const expectedPolicyOffset = align32(mainSize);
    assert.equal(pkg.length, headerSize + expectedPolicyOffset + policy.length);
    assert.equal(readU32(pkg, 4), 2);
    assert.equal(readU32(pkg, 8), 15);
    assert.equal(readU64Num(pkg, 16), 0);
    assert.equal(readU64Num(pkg, 24), mainSize);
    assert.equal(readU32(pkg, 32), 0);
    assert.equal(readU64Num(pkg, 40), expectedPolicyOffset);
    assert.equal(readU64Num(pkg, 48), policy.length);
    assert.equal(readU32(pkg, 56), 5);
    assert.deepEqual(pkg.slice(64, 79), Array.from("main\0main.npdm\0", c => c.charCodeAt(0)));
    assert.deepEqual(pkg.slice(headerSize, headerSize + mainSize), mainBytes);
    assert.deepEqual(pkg.slice(headerSize + expectedPolicyOffset), policy);
    for (let i = mainSize; i < expectedPolicyOffset; i++) {
        assert.equal(pkg[headerSize + i], 0, "alignment gap between main and policy is zero-filled");
    }
}

function makeMockIo(initialFiles = {}) {
    const files = new Map();
    for (const [k, v] of Object.entries(initialFiles)) {
        files.set(k, v.slice());
    }
    const stats = {writes: 0, commits: 0, removes: 0, mkdirs: 0, corruptNextRead: false};
    const io = {
        exists: path => files.has(path),
        readAll: path => {
            if (!files.has(path)) {
                throw new Error("missing " + path);
            }

            if (stats.corruptNextRead) {
                stats.corruptNextRead = false;
                return files.get(path).slice(0, -1).concat([0xee]);
            }

            return files.get(path).slice();
        },
        ensureDir: () => {
            stats.mkdirs++;
        },
        removeFile: path => {
            files.delete(path); stats.removes++;
        },
        writeNewFile: (path, bytes) => {
            if (files.has(path)) {
                throw new Error("writeNewFile called on existing file");
            }

            files.set(path, bytes.slice());
            stats.writes++;
        },
        commit: () => {
            stats.commits++;
        }
    };
    return {io, stats, files};
}

{
    const pkg = buildRoDonorPackage([0x4e, 0x53, 0x4f, 0x30, 1, 2, 3], policy);
    const {io, stats, files} = makeMockIo();

    const first = ensureRoDonorCache(io, pkg);
    assert.equal(first.cache, "write");
    assert.equal(stats.writes, 1);
    assert.equal(stats.commits, 1);
    assert.equal(stats.removes, 0);
    assert.equal(stats.mkdirs, 1);

    const second = ensureRoDonorCache(io, pkg);
    assert.equal(second.cache, "hit");
    assert.equal(stats.writes, 1, "cache hit does not write");
    assert.equal(stats.commits, 1, "cache hit does not commit");
    assert.equal(stats.removes, 0, "cache hit does not delete");
    assert.equal(stats.mkdirs, 1, "cache hit does not touch directories");

    const policy2 = makePolicy(1264, 99);
    const pkg2 = buildRoDonorPackage([0x4e, 0x53, 0x4f, 0x30, 1, 2, 3], policy2);
    const third = ensureRoDonorCache(io, pkg2);
    assert.equal(third.cache, "write");
    assert.equal(stats.writes, 2);
    assert.equal(stats.commits, 2, "cache miss rewrites with exactly one commit");
    assert.equal(stats.removes, 1);
    assert.deepEqual(files.get(DONOR_CACHE_PATH), pkg2);

    // Corrupted file on SD must be detected by full comparison and rewritten.
    const tampered = files.get(DONOR_CACHE_PATH).slice();
    tampered[100] ^= 0x5a;
    files.set(DONOR_CACHE_PATH, tampered);
    const fourth = ensureRoDonorCache(io, pkg2);
    assert.equal(fourth.cache, "write");
    assert.equal(stats.commits, 3);
    assert.deepEqual(files.get(DONOR_CACHE_PATH), pkg2);

    // Readback mismatch after a write must fail loudly.
    stats.corruptNextRead = false;
    const brokenIo = Object.assign({}, io, {
        readAll: path => {
            const v = io.readAll(path);
            return v.slice(0, -1).concat([(v[v.length - 1] ^ 0xff) & 0xff]);
        }
    });
    const otherPkg = buildRoDonorPackage([0x4e, 0x53, 0x4f, 0x30, 9, 9], policy);
    assert.throws(() => ensureRoDonorCache(brokenIo, otherPkg), /readback differs/);
}

console.log("RO donor package tests passed");
