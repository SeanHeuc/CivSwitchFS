// Civ-Autoloader log surface.
//
// Replaces CivSwitchFS's own log panel: installAutoloaderUI() takes over
// globalThis.log / __CIVSWITCH_CORE_API__.log and renders the two stages a
// user actually watches --
//
//   1. install:   the save goes over local wireless
//   2. autoload:  Load Game -> FS payload -> kaiHEN
//
// One row per meaningful event, colour-coded, one progress bar, and a final
// green or red verdict line.  Everything else is filtered out by
// classifyStage(); the raw text stays available through setVerbose(true).
//
// The game runs this inside its own WebKit view: inline styles only, no
// external resources.

const UI_KEY = "__CIV_AUTOLOADER_UI__";

// Kept in sync with the stylesheet in packages/firmware/esp32/ui/index.html.
const COLORS = {
    bg: "#09090b",
    card: "rgba(24,24,27,.8)",
    line: "rgba(255,255,255,.1)",
    txt: "#f4f4f5",
    muted: "#a1a1aa",
    dim: "#52525b",
    info: "#d4d4d8",
    stage: "#fbbf24",
    ok: "#34d399",
    err: "#fb7185"
};

// Stage text -> {phase, kind, label, percent, conclusion}.
// Anything not listed is either dropped or, when it looks like a failure,
// promoted to an error row: the list has to stay short enough to read on a
// TV-sized screen.
const STAGES = [
    // ---- phase 1: installer over local wireless -----------------------
    ["UDP PAYLOAD CHANNEL", 1, "info", null, null],
    ["RUNNING PERSIST", 1, "stage", 55, "Installing the autoloader save..."],
    ["persistence installer ready", 1, "info", 62, null],
    ["PERSIST RETURNED", 1, "info", 70, null],
    ["PERSIST INSTALL DONE", 1, "ok", 80, "Save installed."],
    ["Installed. Restart the game", 1, "ok", 100,
        "Autoloader installed."],
    ["CivSwitch 1.0 by", 1, "info", null, null],

    // ---- phase 2: Load Game -> FS payload -> kaiHEN -------------------
    ["AUTOLOADER: BUILD:", 2, "info", 4, null],
    ["Preparing file-system access and save data", 2, "stage", 10,
        "Preparing file-system access..."],
    ["File-system access and save data are ready", 2, "info", 18,
        "File-system access ready."],
    ["Checking the canary window", 2, "stage", 26, "Finding the race window..."],
    // A miss is the normal case: the campaign retries until a schedule wins.
    // Only report it once per attempt as an informational row.
    ["Canary did not flip", 2, "info", 26, "Race window missed; retrying..."],
    ["Installing the memory alias", 2, "stage", 38, "Mapping memory..."],
    ["MEMORY ALIAS INSTALLED", 2, "info", 48, "Memory mapped."],
    ["Preparing memory search", 2, "stage", 56, "Searching memory..."],
    ["Memory search is ready", 2, "info", 60, null],
    ["Verifying the memory address", 2, "stage", 66, "Verifying the address..."],
    ["MEMORY ADDRESS VERIFIED", 2, "info", 72, "Memory address verified."],
    ["Preparing candidate storage", 2, "stage", 76, null],
    ["CANDIDATE STORAGE IS READY", 2, "info", 80, null],
    ["Checking access to user storage", 2, "stage", 84,
        "Checking user storage..."],
    ["USER STORAGE ACCESS VERIFIED", 2, "info", 88,
        "User storage access verified."],
    ["You just Civ Sevened your machine", 2, "ok", 90,
        "File-system payload complete."],
    ["AUTOLOADER: handoff completed", 2, "info", 92, null],
    ["KAIHEN PREP: required SD files are present", 2, "info", 94,
        "SD layout verified."],
    ["DONOR: captured", 2, "info", 96, "RO donor captured."],
    ["HEN: boot sequence complete", 2, "ok", 98, "kaiHEN booted."],
    ["AUTOLOADER: kaiHEN installation complete", 2, "ok", 100,
        "Autoloader finished."]
];

const FAILURES = [
    ["AUTOLOADER: ERROR:", "Autoloader failed"],
    ["AUTOLOADER: kaiHEN prepare failed", "kaiHEN preparation failed"],
    ["AUTOLOADER: HEN: auto failed", "kaiHEN did not start"],
    ["HEN: auto failed", "kaiHEN did not start"],
    ["PROMOTION: failed", "Promotion failed"],
    ["Attempt failed", "Promotion attempt failed"],
    ["Could not start an attempt", "The exploit could not start"],
    ["Cleanup failed", "Cleanup failed; another attempt is unsafe"],
    ["stopped responding", "The file-system service stopped responding"],
    ["stopped safely", "Stopped safely"],
    ["is unavailable", "A required service is unavailable"]
];

function matches(text, prefix) {
    return text.indexOf(prefix) >= 0;
}

// Returns {phase, kind, label, percent, conclusion} or null to drop the line.
export function classifyStage(text) {
    if (typeof text !== "string" || !text.length) return null;

    for (const [needle, phase, kind, percent, label] of STAGES) {
        if (!matches(text, needle)) continue;
        return {phase, kind, percent, label: label || null};
    }
    for (const [needle, label] of FAILURES) {
        if (!matches(text, needle)) continue;
        return {phase: 2, kind: "err", percent: null,
            label: label + ": " + text};
    }
    return null;
}

function el(document, tag, style, text) {
    const node = document.createElement(tag);
    if (style) Object.assign(node.style, style);
    if (text != null) node.textContent = text;
    return node;
}

export function installAutoloaderUI() {
    const document = globalThis.document;
    if (!document || !document.body) return null;
    const existing = globalThis[UI_KEY];
    if (existing) return existing;

    // The game may already have a console patch; drop its surface so only
    // ours is visible.
    for (const selector of ['[aria-label="CivSwitchFS logs"]',
                             '[aria-label="CivSwitchFS status"]']) {
        document.querySelectorAll(selector).forEach(node => node.remove());
    }
    const nativePre = document.querySelector("pre");
    if (nativePre) nativePre.style.display = "none";

    const root = el(document, "div", {
        position: "fixed", inset: "0", zIndex: "2147483647",
        display: "grid", placeItems: "center",
        background: "radial-gradient(760px 360px at 50% -8%, " +
            "rgba(225,29,72,.18), transparent 70%), " + COLORS.bg,
        color: COLORS.txt, boxSizing: "border-box", padding: "16px",
        font: '15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", ' +
            "Roboto, sans-serif"
    });

    const wrap = el(document, "div", {
        width: "min(94vw, 1100px)", height: "88vh",
        display: "grid", gridTemplateRows: "1fr auto", gap: "16px",
        boxSizing: "border-box"
    });

    const card = el(document, "section", {
        background: COLORS.card, border: "1px solid " + COLORS.line,
        borderRadius: "16px", boxSizing: "border-box",
        display: "flex", flexDirection: "column",
        minHeight: "0", overflow: "hidden"
    });
    const bar = el(document, "div", {
        padding: "13px 20px", borderBottom: "1px solid " + COLORS.line,
        background: "rgba(0,0,0,.32)", color: COLORS.txt,
        font: "600 14px/1.2 ui-monospace, SFMono-Regular, Menlo, " +
            "Consolas, monospace", letterSpacing: ".2px"
    }, "Civ-Autoloader v1.0");
    const term = el(document, "div", {
        flex: "1", minHeight: "0", overflowY: "auto",
        padding: "18px 20px", background: "rgba(0,0,0,.72)",
        font: "14px/1.68 ui-monospace, SFMono-Regular, Menlo, Consolas, " +
            "monospace"
    });

    const prog = el(document, "section", {
        background: COLORS.card, border: "1px solid " + COLORS.line,
        borderRadius: "16px", padding: "18px 22px", boxSizing: "border-box",
        display: "grid", gap: "12px"
    });
    const top = el(document, "div", {
        display: "flex", justifyContent: "space-between", alignItems: "center",
        fontSize: "15px"
    });
    const label = el(document, "strong", null, "Waiting");
    const pct = el(document, "span", {
        font: "13px/1 ui-monospace, monospace", color: COLORS.muted
    }, "0%");
    top.append(label, pct);
    const track = el(document, "div", {
        height: "14px", borderRadius: "99px", background: "#27272a",
        overflow: "hidden"
    });
    const fill = el(document, "div", {
        height: "100%", width: "0%", borderRadius: "99px",
        background: "linear-gradient(90deg, #e11d48, #fbbf24)",
        transition: "width .3s ease"
    });
    track.append(fill);

    prog.append(top, track);
    card.append(bar, term);
    wrap.append(card, prog);
    root.append(wrap);
    document.body.appendChild(root);

    const state = {
        root, term, fill, label, pct,
        verbose: false,
        percent: 0,
        phase: 0,
        finished: false,
        lines: 0
    };

    function stamp() {
        const now = new Date();
        const two = v => String(v).padStart(2, "0");
        return two(now.getHours()) + ":" + two(now.getMinutes()) + ":" +
            two(now.getSeconds());
    }

    function trim() {
        // The console view is small; never keep more rows than fit a screen
        // the user can read without scrolling far.
        while (state.term.childElementCount > 40)
            state.term.removeChild(state.term.firstElementChild);
    }

    state.progress = function (percent, text) {
        if (typeof percent === "number") {
            state.percent = Math.max(state.percent, Math.min(100, percent));
            state.fill.style.width = state.percent + "%";
            state.pct.textContent = Math.round(state.percent) + "%";
        }
        if (text) state.label.textContent = text;
    };

    state.log = function (text, kind) {
        kind = kind || "info";
        const row = el(document, "div", {
            display: "flex", gap: "12px", wordBreak: "break-all"
        });
        row.append(el(document, "span", {
            color: COLORS.dim, userSelect: "none", flexShrink: "0"
        }, stamp()));
        row.append(el(document, "span", {
            color: COLORS[kind] || COLORS.info,
            fontWeight: kind === "stage" || kind === "ok" || kind === "err"
                ? "500" : "400"
        }, text));
        state.term.append(row);
        trim();
        state.term.scrollTop = state.term.scrollHeight;
        state.lines++;
    };

    state.finish = function (ok, text) {
        if (state.finished) return;
        state.finished = true;
        state.fill.style.width = "100%";
        state.pct.textContent = "100%";
        state.fill.style.background = ok
            ? "linear-gradient(90deg, #10b981, #2dd4bf)"
            : "linear-gradient(90deg, #e11d48, #fb7185)";
        state.progress(100, ok ? "Finished" : "Failed");
        state.log(text, ok ? "ok" : "err");
    };

    // Routes one raw log line. Returns true when the line was consumed.
    state.handle = function (text) {
        if (typeof text !== "string") return false;
        const stage = classifyStage(text);
        if (stage) {
            if (stage.phase > state.phase) {
                state.phase = stage.phase;
                state.progress(stage.percent, stage.phase === 2
                    ? "Autoloading..." : "Installing...");
                state.log(stage.phase === 2
                    ? "--- Load Game: FS payload and kaiHEN ---"
                    : "--- Installing the autoloader save ---", "stage");
            }
            if (stage.label) state.log(stage.label, stage.kind);
            if (typeof stage.percent === "number")
                state.progress(stage.percent, stage.label || undefined);
            if (stage.kind === "ok" && stage.percent === 100)
                state.finish(true, "Autoloader finished.");
            if (stage.kind === "err")
                state.finish(false, stage.label || "Autoloader failed.");
            return true;
        }
        if (state.verbose) {
            state.log(text, "info");
            return true;
        }
        return false;
    };

    globalThis[UI_KEY] = state;
    return state;
}

export function autoloaderUILog(text, kind) {
    const ui = globalThis[UI_KEY];
    if (!ui) return false;
    ui.log(text, kind);
    return true;
}

export function autoloaderUIFinish(ok, text) {
    const ui = globalThis[UI_KEY];
    if (ui) ui.finish(ok, text);
}
