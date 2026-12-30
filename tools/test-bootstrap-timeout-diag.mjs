/*
 * Host test for startBootstrap timeout diagnostics: a hung native bootstrap
 * thread must emit the partial BOOT-TRACE and current op/result fields in
 * normal mode (not just on clean exit) and put the op in the thrown error.
 */

import assert from "node:assert/strict";
import nodeFs from "node:fs";
import {startBootstrap} from "../src/core/autoloader-kaihen.mjs";

const src = nodeFs.readFileSync(new URL("../src/core/autoloader-kaihen.mjs", import.meta.url), "utf8");
const block = src.match(/const PTHREAD_CODE = \{[\s\S]*?\n\};/)?.[0] || "";
const offsets = {};
for (const m of block.matchAll(/(\w+):\s*\{offset:\s*(0x[0-9a-fA-F]+)/g)) {
    offsets[m[1]] = Number(m[2]);
}
assert.ok(offsets.create > 0 && offsets.tryWait > 0, "pthread offsets parsed");

const baseOffset = 0x500000n;
const mem = new Map();
const stages = [];
let opWrites = 0;

function setU32(addr, value) {
    const b = BigInt(addr);
    for (let i = 0; i < 4; i++) {
        mem.set(b + BigInt(i), Number((value >>> (i * 8)) & 0xff));
    }
}

function getU64(addr) {
    const b = BigInt(addr);
    let v = 0n;
    for (let i = 7; i >= 0; i--) {
        v = (v << 8n) | BigInt(mem.get(b + BigInt(i)) || 0);
    }
    return v;
}

let allocCursor = 0x1000000n;
const fsMock = {
    allocPage: () => {
        allocCursor += 0x10000n; return allocCursor;
    },
    verifySdkCode: () => true,
    stage: async msg => {
        stages.push(String(msg));
    },
    sdkBase: () => 0x2000000n,
    write64: (addr, value) => {
        const b = BigInt(addr);
        for (let i = 0; i < 8; i++) {
            mem.set(b + BigInt(i), Number((BigInt(value) >> BigInt(i * 8)) & 0xffn));
        }
    },
    write32: setU32,
    read32: addr => Number(getU64(addr) & 0xffffffffn) >>> 0,
    read64: getU64,
    waitMs: async () => {},
    call_rop: (fn, a0) => {
        const off = Number(BigInt(fn) - fsMock.sdkBase());

        if (off === offsets.create) {
            fsMock.write64(a0, 0x500007n); // handle with low bits 7
            return 0n;
        }

        if (off === offsets.tryWait) {
            opWrites++;

            const op = opWrites === 1 ? 16 : (opWrites === 2 ? 17 : 18);
            setU32(baseOffset + 408n, op);

            setU32(baseOffset + 412n, 0);
            return 0n;
        }

        throw new Error("unexpected call_rop offset 0x" + off.toString(16));
    }
};

const realDateNow = Date.now;
let fakeNow = 1000000;
Date.now = () => {
    fakeNow += 10; return fakeNow;
};

delete globalThis.__AUTOLOADER_BOOT_TIMEOUT_MS;
delete globalThis.__AUTOLOADER_DEBUG__;
delete globalThis.__BOOT_TRACE_LIVE__;

try {
    await assert.rejects(startBootstrap(fsMock, {destination: 0x6000000}, {args: baseOffset}),
                         err => {
                             assert.match(err.message,
                                          /bootstrap thread did not exit in time \(20000ms\) at op=18\(plugin-scan\) result=0x0/);
                             return true;
                         }
    );
} finally {
    Date.now = realDateNow;
    delete globalThis.__AUTOLOADER_BOOT_TIMEOUT_MS;
}

assert.equal(globalThis.__AUTOLOADER_BOOT_THREAD_LIVE__, true, "live flag stays set on timeout");
delete globalThis.__AUTOLOADER_BOOT_THREAD_LIVE__;
const timeoutTrace = stages.find(s => s.startsWith("HEN: BOOT-TRACE timeout "));
const timeoutDetail = stages.find(s => s.startsWith("HEN: timeout op="));
assert.ok(timeoutTrace, "timeout BOOT-TRACE line emitted in normal mode");
assert.match(timeoutTrace, /policy=.*write-pkg=.*plugin-scan=/);
assert.ok(timeoutDetail, "timeout detail line emitted");
assert.match(timeoutDetail, /op=18\(plugin-scan\).*result=0x0/);

console.log("Bootstrap timeout diagnostics test passed");
