/*
 * Host tests for the retained endpoint fast path in autoloader-endpoint.mjs.
 *
 * The mock runs a simulated FS storage server over the real packet fields the
 * endpoint writes (HIPC header/descriptor offsets, SFCI, command id, u64 offset
 * and size at +0x30/+0x38). It verifies:
 *   - data reads/writes still hit exact remote addresses across 0x4000 chunks;
 *   - pointer cache hits do not write the pointer;
 *   - steady-state memory ops allocate zero new pages (no ROP calloc packets);
 *   - storage IPC count per cross-address read drops to 2 (pointer + data);
 *   - compareWrite precondition mismatch issues zero data writes;
 *   - write readback verification and optional pointer readback still work.
 */

import assert from "node:assert/strict";

const ARRAY_ADDR = 0x300000000;
const OWNER_ADDR = 0x300001000;
const DATA_OFFSET = 0x4000;
const ENTRY_OFFSET = 0x90;
const INITIAL_POINTER = 0x200000000;

let nextLocalPage = 0x10000000n;
let allocCount = 0;
const localMem = new Map();
const storageBytes = new Uint8Array(0x10000);
const remoteMem = new Map();

const counters = {
    ipc: 0,
    pointerWrite: 0,
    dataRead: 0,
    dataWrite: 0,
    controlRead: 0
};
let corruptNextPointerReadback = false;
let failNextTransport = false;

function lkey(addr) {
    return BigInt(addr);
}

function setLocalU32(addr, value) {
    const a = lkey(addr);
    for (let i = 0; i < 4; i++) {
        localMem.set(a + BigInt(i), Number((BigInt(value) >> BigInt(i * 8)) & 0xffn));
    }
}

function getLocalU32(addr) {
    const a = lkey(addr);
    return ((localMem.get(a) || 0) | ((localMem.get(a + 1n) || 0) << 8) |
        ((localMem.get(a + 2n) || 0) << 16) | ((localMem.get(a + 3n) || 0) << 24)) >>> 0;
}

function setLocalU64(addr, value) {
    const a = lkey(addr);
    for (let i = 0; i < 8; i++) {
        localMem.set(a + BigInt(i), Number((BigInt(value) >> BigInt(i * 8)) & 0xffn));
    }
}

function getLocalU64(addr) {
    const a = lkey(addr);
    let v = 0n;
    for (let i = 7; i >= 0; i--) {
        v = (v << 8n) | BigInt(localMem.get(a + BigInt(i)) || 0);
    }
    return v;
}

function setStoreU64(arr, offset, value) {
    for (let i = 0; i < 8; i++) {
        arr[offset + i] = Number((BigInt(value) >> BigInt(i * 8)) & 0xffn);
    }
}

function getStoreU64(arr, offset) {
    let v = 0n;
    for (let i = 7; i >= 0; i--) {
        v = (v << 8n) | BigInt(arr[offset + i]);
    }
    return Number(v);
}

function getRemoteByte(addr) {
    const k = BigInt(addr);
    return remoteMem.has(k) ? remoteMem.get(k) : Number((k * 31n) % 251n);
}

setStoreU64(storageBytes, 0, 0n);
setStoreU64(storageBytes, 8, DATA_OFFSET);
setStoreU64(storageBytes, ENTRY_OFFSET, DATA_OFFSET);
setStoreU64(storageBytes, ENTRY_OFFSET + 8, DATA_OFFSET);
storageBytes[ENTRY_OFFSET + 0x10] = 1;
storageBytes[ENTRY_OFFSET + 0x11] = 1;
storageBytes[ENTRY_OFFSET + 0x12] = 1;
setStoreU64(storageBytes, ENTRY_OFFSET + 0x20, INITIAL_POINTER);

for (const [off, val] of [[0x48, BigInt(ARRAY_ADDR)], [0x50, 0x5a0n], [0x60, 14n]]) {
    for (let i = 0; i < 8; i++) {
        remoteMem.set(BigInt(OWNER_ADDR + off + i), Number((val >> BigInt(i * 8)) & 0xffn));
    }
}
for (let i = 0; i < 8; i++) {
    remoteMem.set(BigInt(OWNER_ADDR + 0x58 + i), 0);
}

function resetCounters() {
    for (const key of Object.keys(counters)) {
        counters[key] = 0;
    }
    allocCount = 0;
}

const coreApi = {
    allocPage: bytes => {
        allocCount++;
        const raw = nextLocalPage;
        nextLocalPage += BigInt(Math.ceil((bytes + 0x2000) / 0x1000) * 0x1000);
        return raw;
    },
    closeHandle: () => 0,
    ipcCommit: () => 0,
    ipcStorageInvalidate: () => ({error: 0}),
    ipcStorageRead: () => ({error: 0, transport: 0, protocolOk: true}),
    ipcStorageWrite: () => ({error: 0, transport: 0}),
    openMount: () => ({handle: 1}),
    read32: addr => getLocalU32(addr),
    read_bytes: (addr, length) => {
        const out = new Array(length);
        for (let i = 0; i < length; i++) {
            out[i] = localMem.get(lkey(addr) + BigInt(i)) || 0;
        }
        return out;
    },
    write_bytes: (addr, bytes) => {
        for (let i = 0; i < bytes.length; i++) {
            localMem.set(lkey(addr) + BigInt(i), Number(bytes[i]) & 0xff);
        }
    },
    write32: (addr, value) => setLocalU32(addr, value),
    write64: (addr, value) => setLocalU64(addr, value),
    prepPacket: (pkt, word0, rawWords, entries) => {
        const a = lkey(pkt);
        for (let i = 0; i < 0x200; i++) {
            localMem.set(a + BigInt(i), 0);
        }
        setLocalU32(a, word0);
        setLocalU32(a + 4n, rawWords);
        for (const [off, val] of entries) {
            setLocalU32(a + BigInt(off), val);
        }
    },
    cmifReply: pkt => {
        const at = BigInt(getLocalU32(BigInt(pkt) + 0x200n));
        return {at: Number(at), result: getLocalU32(BigInt(pkt) + at + 8n),
            data: Number(at) + 16, copies: [], moves: []};
    },
    sendIPC: (handle, pkt) => {
        counters.ipc++;

        if (handle !== 42) {
            throw new Error("unexpected session handle " + handle);
        }

        if (failNextTransport) {
            failNextTransport = false;
            return 0x1234;
        }

        const p = BigInt(pkt);
        const word0 = getLocalU32(p);
        const rawWords = getLocalU32(p + 4n);
        const sfci = getLocalU32(p + 0x20n);
        const cmd = getLocalU32(p + 0x28n);

        assert.equal(sfci, 0x49434653, "SFCI magic at +0x20");
        assert.equal(rawWords, 0x0c, "0x0c raw words for storage read/write");

        const descSize = getLocalU32(p + 8n);
        const descLow = getLocalU32(p + 0x0cn);
        const offset = Number(getLocalU64(p + 0x30n));
        const size = Number(getLocalU64(p + 0x38n));
        assert.equal(descSize, size, "descriptor size matches inline size");

        const replyOffset = 0x100;

        if (cmd === 0) {
            assert.equal(word0, (4 | (1 << 24)) >>> 0, "read uses type 4 + one descriptor flag bit24");
            for (let i = 0; i < size; i++) {
                let byte;

                if (offset >= DATA_OFFSET && offset < DATA_OFFSET + 0x4000) {
                    const pointer = getStoreU64(storageBytes, ENTRY_OFFSET + 0x20);
                    const target = BigInt(pointer) + BigInt(offset - DATA_OFFSET + i);
                    byte = getRemoteByte(target);
                } else {
                    byte = storageBytes[offset + i];
                }

                localMem.set(BigInt(descLow) + BigInt(i), byte);
            }

            if (offset >= DATA_OFFSET && offset < DATA_OFFSET + 0x4000) {
                counters.dataRead++;
            } else {
                counters.controlRead++;

                if (offset === ENTRY_OFFSET + 0x20 && corruptNextPointerReadback) {
                    corruptNextPointerReadback = false;
                    const b = (localMem.get(BigInt(descLow)) || 0) ^ 0xff;
                    localMem.set(BigInt(descLow), b);
                }
            }
        } else if (cmd === 1) {
            assert.equal(word0, (4 | (1 << 20)) >>> 0, "write uses type 4 + one A descriptor bit20");
            const isPointerSlot = offset === ENTRY_OFFSET + 0x20 && size === 8;
            for (let i = 0; i < size; i++) {
                const b = localMem.get(BigInt(descLow) + BigInt(i)) || 0;
                storageBytes[offset + i] = b;

                if (offset >= DATA_OFFSET && offset < DATA_OFFSET + 0x4000) {
                    const pointer = getStoreU64(storageBytes, ENTRY_OFFSET + 0x20);
                    remoteMem.set(BigInt(pointer) + BigInt(offset - DATA_OFFSET + i), b);
                }
            }

            if (isPointerSlot) {
                counters.pointerWrite++;
            } else if (offset >= DATA_OFFSET && offset < DATA_OFFSET + 0x4000) {
                counters.dataWrite++;
            }
        } else {
            throw new Error("unexpected storage command " + cmd);
        }

        // CMIF SFCO header at replyOffset, result field at +8.
        localMem.set(p + 0x200n, replyOffset);
        localMem.set(p + 0x201n, 0);
        localMem.set(p + 0x202n, 0);
        localMem.set(p + 0x203n, 0);
        setLocalU32(p + BigInt(replyOffset), 0x4f434653);
        setLocalU32(p + BigInt(replyOffset + 8), 0);
        return 0;
    }
};

globalThis.__CIVSWITCH_CORE_API__ = coreApi;
delete globalThis.__AUTOLOADER_ENDPOINT_VERIFY__;

const {armRetainedEndpoint} = await import("../src/core/autoloader-endpoint.mjs");

const snapshot = {
    endpoint: {
        array: ARRAY_ADDR,
        owner: OWNER_ADDR,
        arrayLength: 0x5a0,
        dataOffset: DATA_OFFSET,
        dataEntryOffset: ENTRY_OFFSET
    },
    candidateHandle: 42
};

const endpoint = await armRetainedEndpoint(snapshot);

{
    resetCounters();
    const got = await endpoint.read(INITIAL_POINTER + 0x100, 8);
    assert.deepEqual(got, Array.from({length: 8}, (_, i) => getRemoteByte(INITIAL_POINTER + 0x100 + i)));
    assert.equal(counters.ipc, 2, "fresh 8-byte read uses exactly 2 storage IPCs");
    assert.equal(counters.pointerWrite, 1);
    assert.equal(counters.dataRead, 1);
    assert.equal(counters.controlRead, 0);
    assert.equal(allocCount, 0, "steady-state read allocates zero new pages");

    resetCounters();
    await endpoint.read(INITIAL_POINTER + 0x108, 8);
    assert.equal(counters.ipc, 2, "next sequential address also uses 2 storage IPCs");

    resetCounters();
    await endpoint.read(INITIAL_POINTER + 0x108, 8);
    assert.equal(counters.ipc, 1, "cached pointer address skips pointer write (1 IPC)");
    assert.equal(counters.pointerWrite, 0);
    assert.equal(counters.dataRead, 1);
}

{
    // Multi-chunk read crossing the 0x4000 storage window boundary.
    const start = 0x210000000;
    const length = 0x4000 + 0x137;
    resetCounters();
    const got = await endpoint.read(start, length);
    assert.equal(got.length, length);
    for (let i = 0; i < length; i++) {
        if (got[i] !== getRemoteByte(start + i)) {
            assert.fail("multi-chunk read mismatch at " + i);
        }
    }
    assert.equal(counters.pointerWrite, 2, "two chunks move pointer twice");
    assert.equal(counters.dataRead, 2);
    assert.equal(counters.ipc, 4, "two 16KiB chunk reads use only 4 storage IPCs");
}

{
    // compareWrite success and precondition guard.
    const target = 0x220000000;
    const before = Array.from({length: 16}, (_, i) => getRemoteByte(target + i));
    const after = before.map(v => (v ^ 0x5a) & 0xff);

    resetCounters();
    const result = await endpoint.compareWrite(target, before, after);
    assert.equal(result.verified, true);
    for (let i = 0; i < after.length; i++) {
        assert.equal(getRemoteByte(target + i), after[i]);
    }

    const beforeBadTarget = 0x220001000;
    const untouchedBefore = Array.from({length: 8}, (_, i) => getRemoteByte(beforeBadTarget + i));
    resetCounters();
    await assert.rejects(endpoint.compareWrite(beforeBadTarget, untouchedBefore.map(v => v ^ 1), [1, 2, 3, 4, 5, 6, 7, 8]),
                         /precondition differs/
    );
    assert.equal(counters.dataWrite, 0, "failed precondition issues zero data writes");
    for (let i = 0; i < untouchedBefore.length; i++) {
        assert.equal(getRemoteByte(beforeBadTarget + i), untouchedBefore[i]);
    }
}

{
    // Pointer readback verification mode still catches a bad pointer write.
    globalThis.__AUTOLOADER_ENDPOINT_VERIFY__ = true;
    await endpoint.read(0x230000000, 8);
    corruptNextPointerReadback = true;
    await assert.rejects(endpoint.read(0x230000100, 8), /retained pointer readback differs/);
    delete globalThis.__AUTOLOADER_ENDPOINT_VERIFY__;
}

{
    failNextTransport = true;
    await assert.rejects(endpoint.read(0x240000000, 8), /transport=0x1234/);
    // Pointer cache was not updated for the failed transfer; subsequent read rewrites pointer and succeeds.
    const got = await endpoint.read(0x240000000, 8);
    assert.equal(got[0], getRemoteByte(0x240000000));
}

console.log("Retained endpoint fast-path tests passed");
