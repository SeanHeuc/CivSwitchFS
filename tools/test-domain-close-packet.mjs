/*
 * Host test for closeRoDomainObject(): standard domain CloseVirtualHandle
 * packet (HIPC type 4, 8 data words, domain header type=2, object id, no SFCI
 * body — libnx cmifMakeCloseRequest layout) and best-effort behavior.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../src/core/autoloader-fs.mjs", import.meta.url), "utf8");
const helperSource = source.match(/function closeRoDomainObject\([\s\S]*?\n\}/)?.[0];
assert.ok(helperSource, "closeRoDomainObject helper was not found");

function makeHarness({throwOnSend = false} = {}) {
    const calls = [];
    const mem = new Map();
    const context = vm.createContext({
        prepPacket: (pkt, w0, w1, entries) => {
            calls.push({fn: "prepPacket", w0, w1, entries});
            for (let i = 0; i < 0x100; i++) {
                mem.set(BigInt(pkt) + BigInt(i), 0);
            }
            mem.set(BigInt(pkt), w0);
            mem.set(BigInt(pkt) + 4n, w1);
        },
        write32: (addr, value) => mem.set(BigInt(addr), value),
        sendIPC: (handle, pkt) => {
            calls.push({fn: "sendIPC", handle, pkt, typeWord: mem.get(BigInt(pkt) + 0x10n),
                objWord: mem.get(BigInt(pkt) + 0x14n)});

            if (throwOnSend) {
                throw new Error("simulated send failure");
            }

            return 0;
        }
    });
    vm.runInContext(helperSource + "\nthis.closeRoDomainObject = closeRoDomainObject;", context);
    return {close: context.closeRoDomainObject, calls};
}

{
    const {close, calls} = makeHarness();
    const pkt = 0x100000n;
    close(0x42, 0x10a, pkt);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].fn, "prepPacket");
    assert.equal(calls[0].w0, 4, "HIPC type 4");
    assert.equal(calls[0].w1, 8, "8 data words like cmifMakeCloseRequest");
    assert.equal(calls[1].handle, 0x42);
    assert.equal(calls[1].typeWord, 2n, "CmifDomainRequestType_Close (2)");
    assert.equal(calls[1].objWord, 0x10an, "object id at domain header +0x14");

    close(0x42, 0, pkt);
    close(0x42, null, pkt);
    assert.equal(calls.length, 2, "falsy object ids send nothing");
}

{
    const {close} = makeHarness({throwOnSend: true});
    assert.doesNotThrow(() => close(0x42, 0x10b, 0x100000n));
}

console.log("Domain close packet tests passed");
