// Civ-Autoloader entry point for the CivSwitchFS follow-up stage.
//
// Core promotion publishes the retained session in `globalThis.fsKaihen`.
// This module re-arms the endpoint from that snapshot, prepares kaiHEN on the
// SD card, launches the RO frontend and runs the bootstrap. A failure before
// HEN startup retires the retained endpoint and closes the chain's handles; a
// verified startup leaves the endpoint live for HEN and, unless disabled,
// closes Civilization VII cleanly through nn::oe::ExitApplication.
import {
    openFsKaihenInput,
    runFs,
    retireFsKaihenEndpoint,
    closeAutoloaderHandles
} from "./autoloader-fs.mjs";
import {createKaihen} from "./autoloader-kaihen.mjs";
import {emitError, emitInfo, emitOk} from "./logger.mjs";

const CONFIG = {
    modules: ["fs", "kaihen"],
    // One-click path: prepare and boot kaiHEN automatically.
    kaihenAuto: true,
    // Build-time manual override.  Set this to true (or define
    // globalThis.__CIVSWITCH_DEV__ before the payload) to only prepare
    // kaiHEN and keep the bridge alive.
    devMode: false
};

function errorText(error) {
    return error && error.message ? error.message : String(error);
}

export async function run() {
    const dev = CONFIG.devMode || globalThis.__CIVSWITCH_DEV__ === true;

    globalThis.__AUTOLOADER_DEV__ = dev;

    globalThis.__AUTOLOADER_FINISH__ = null;

    let input = null;
    let fs = null;
    let prepared = false;
    let success = false;

    try {
        input = await openFsKaihenInput();
        fs = await runFs(input);
        const kaihen = createKaihen(fs);

        try {
            await kaihen.prepare();
            prepared = true;
        } catch (error) {
            await emitError("AUTOLOADER: kaiHEN prepare failed: " + errorText(error));
        }

        if (prepared && CONFIG.modules.includes("kaihen") &&
            CONFIG.kaihenAuto && !dev) {
            try {
                await kaihen.boot();
                await emitOk("AUTOLOADER: HEN: boot sequence complete");
                success = true;
            } catch (error) {
                await emitError("AUTOLOADER: HEN: auto failed: " + errorText(error));
            }
        } else if (dev) {
            await emitInfo("AUTOLOADER: dev mode; kaiHEN boot skipped");
            // Keep the elevated session usable for manual commands (including
            // henboot) until the operator sends quit or the peer channel ends.
            await fs.keepAlive(kaihen.commands());
        }
    } catch (error) {
        await emitError("AUTOLOADER: ERROR: " + errorText(error));
    }

    if (!success) {
        if (input && input.endpoint) {
            try {
                await retireFsKaihenEndpoint(input);
            } catch (error) {
                await emitError("AUTOLOADER: endpoint retirement failed: " +
                    errorText(error));
            }
        }

        if (fs && typeof fs.disposeHandles === "function") {
            fs.disposeHandles();
        }

        await closeAutoloaderHandles();
        return false;
    }

    await emitOk("AUTOLOADER: kaiHEN installation complete. You can close Civ7 now.");

    if (globalThis.__AUTOLOADER_NO_CLOSE !== true &&
        globalThis.__KH_NO_CLOSE !== true && fs) {
        try {
            await fs.requestCleanExit();
        } catch (error) {
            await emitError("AUTOLOADER: clean exit failed: " + errorText(error) +
                " - close Civ7 manually.");
        }
    }

    return true;
}
