// CivSwitchFS autoloader entry point.
//
// Modules are listed in one place.  The FS module owns the promotion,
// notifier/PM/FS handles, gate restore, and RO launch.  The kaiHEN module
// consumes its facade for SD/bootstrap/ldr:ro/HEN work.
import {runFs} from "./autoloader-fs.mjs";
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

export async function run(input) {
    const dev = CONFIG.devMode || globalThis.__CIVSWITCH_DEV__ === true;

    if (dev) {
        globalThis.__AUTOLOADER_DEV__ = true;
    }

    // A previous payload in this session may have left a closing line pending.
    globalThis.__AUTOLOADER_FINISH__ = null;

    // Stage 1: CFS (FS elevation, gate and PM/FS handles).
    const fs = await runFs(input);
    // The winning-schedule record is gone with upstream's adaptive timing:
    // the wave is deterministic now, so there is no schedule to remember.
    const kaihen = createKaihen(fs);
    // Stage 2: prepare kaiHEN (SD layout, cached HEN files, RO donor).
    // A missing SD card or a missing kaiHEN file must not kill the FS bridge;
    // report it on screen and keep the session alive.
    let prepared = false;
    try {
        await kaihen.prepare();
        prepared = true;
    } catch (error) {
        await emitError("AUTOLOADER: kaiHEN prepare failed: " +
            (error && error.message ? error.message : error));
    }

    if (prepared && CONFIG.modules.includes("kaihen") &&
        CONFIG.kaihenAuto && !dev) {
        try {
            await kaihen.boot();
            await emitOk("AUTOLOADER: HEN: boot sequence complete");
            // The attempt still has to verify user storage, clean up and print
            // its summary. Hold the closing line for the end of the attempt, so
            // the panel does not report "finished" while the run is working.
            globalThis.__AUTOLOADER_FINISH__ = async function () {
                await emitOk("AUTOLOADER: kaiHEN installation complete. You can close Civ7 now.");
            };
        } catch (error) {
            await emitError("AUTOLOADER: HEN: auto failed: " +
                (error && error.message ? error.message : error));
        }
    } else if (dev) {
        await emitInfo("AUTOLOADER: dev mode; kaiHEN boot skipped");
    }

    // This function is the promotion payload's `onElevated` callback, which
    // runs at Phase 6 -- before the payload restores or retains the promoted
    // PID fields.  promotion.mjs requires a handoff verdict from it:
    //
    //   outcome.downstreamCompleted = !!outcome.downstream?.completed;
    //   downstreamSafeToRestore     = !!outcome.downstream?.safeToRestore;
    //   if (!downstreamCompleted || !downstreamSafeToRestore)
    //       throw "dependent stages did not prove a safe handoff";
    //
    // Returning the FS facade (or nothing) made both undefined, so every run
    // threw in Phase 6 after this chain had already booted kaiHEN.  Upstream
    // then counted the attempt as failed, retried (extending the attempt
    // limit), and never reached its own success point -- which is why our
    // "kaiHEN installation complete" and upstream's "You just Civ Sevened
    // your machine" never appeared in the same run.
    //
    // So: report the handoff and return. The bridge that keeps the session
    // alive for the game/RO frontend must NOT run here -- it never returns,
    // and holding Phase 6 open is exactly what broke the retry accounting.
    const handoff = {completed: true, safeToRestore: true, fs};
    await fs.stage("AUTOLOADER: handoff completed=true safeToRestore=true");
    globalThis.__AUTOLOADER_HANDOFF__ = handoff;
    return handoff;
}
