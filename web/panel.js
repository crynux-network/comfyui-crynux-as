import {
    computePriorityAxis, computeCreditsAxis, priorityToLogPercent, logPercentToPriority,
    mapQueueRangeBar, normalizeAutoQueuePosition, kgweiToGwei, gweiToDisplayKgwei,
    quantizePriorityGweiToKgwei, AUTO_QUEUE_POSITION_BAR_MARGIN, AUTO_QUEUE_POSITION_MIN, AUTO_QUEUE_POSITION_MAX
} from "./billing.js";
import { api } from "../../scripts/api.js";

export async function request(action, data = {}) {
    const response = await api.fetchApi("/crynux/" + action, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Crynux-UI": "1" },
        body: JSON.stringify(data)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Crynux AS request failed");
    return result;
}

export function el(tag, text, props = {}) {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    return Object.assign(e, props);
}

export const connectText = "Connect your Crynux AS account";
export const needsConnection = text => [connectText, "Connect your project in Settings > Crynux first."].includes(text?.trim());

export function showMessage(element, text) {
    if (!needsConnection(text)) {
        element.textContent = text;
        return;
    }
    element.replaceChildren(el("button", connectText, {type:"button", className:"cx-connect", onclick:settings}));
}

export function panel(title, inline = false) {
    const dialog = el(inline ? "section" : "dialog");
    dialog.className = "crynux-panel";
    const style = el("style", `
    .crynux-panel {width:min(540px,90vw);background:#172026;color:#ecf3f6;border:1px solid #44535a;
        font:14px/1.5 system-ui;border-radius:15px;padding:24px;max-height:84vh;overflow:auto;margin:auto}
    .crynux-panel::backdrop{background:#0007}
    .crynux-panel button,.crynux-panel input,.crynux-panel select {padding:9px 12px;border-radius:7px;
        color:inherit;background:#26343e;border:1px solid #495761;font:inherit;margin:4px 5px 4px 0}
    .crynux-panel button {cursor:pointer;text-align:left}
    .crynux-panel button:hover {background:#344954}
    .crynux-panel button.cx-connect {background:none;color:#95e5cf;text-decoration:underline;border:0;padding:0;margin:0}
    .crynux-panel .crynux-option {display:grid;width:100%;grid-template-columns:1fr auto auto;
        gap:8px 14px;align-items:center;margin:0 0 6px;padding:12px}
    .crynux-option strong {overflow-wrap:anywhere;font-weight:500}
    .crynux-option span {font-size:12px;color:#b9cbd2;white-space:nowrap}
    .crynux-option[aria-pressed=true] {border-color:#81e0cd;background:#203e3b}
    .crynux-panel h2{font-size:19px;margin:0 0 16px}.crynux-panel h3{font-size:15px;margin:16px 0 4px;color:#81e0cd}
    .crynux-panel label{display:grid;grid-template-columns:38% 62%;align-items:center}
    .crynux-panel pre{white-space:pre-wrap;overflow-wrap:anywhere;color:#a3d9d5;margin-top:10px}
    .crynux-panel p{margin:6px 0;color:#b3c4cc}
    .crynux-panel.cx-task-report {width:min(840px,94vw);box-sizing:border-box}
    .cx-task-report img {max-width:100%;max-height:22vh}
    .cx-summary {margin:12px 0;font-weight:600;color:#a2f2dc}
    .cx-summary small {display:block;font-weight:400;color:#bac9cd;margin:4px 0}
    .cx-table {overflow:auto;max-height:53vh;border:1px solid #38494f;border-radius:9px}
    .cx-table table {width:100%;font-size:13px;font-variant-numeric:tabular-nums;border-collapse:collapse}
    .cx-table :is(th,td) {padding:9px 12px;text-align:left;white-space:nowrap}
    .cx-table th {position:sticky;top:0;background:#27353c;color:#cedce0}
    .cx-table td {border-top:1px solid #324047}
    .cx-table td:last-child {white-space:normal;min-width:120px;overflow-wrap:anywhere}
    .cx-task-report .cx-error-code {display:block;margin-top:4px;font-size:12px;color:#b6c5cc;user-select:text}
    .cx-table tr[data-status="Completed"] td:nth-child(3) {color:#95e5cf}
    .cx-table tr[data-status="Failed"] td:nth-child(3) {color:#f1a08c}
    .cx-table tr[data-status="Running"] td:nth-child(3) {color:#9dccff}
    .cx-pager {display:flex;align-items:center;justify-content:flex-end;gap:10px;flex-wrap:wrap;
        margin-top:12px;color:#cedce0;font-size:13px;font-variant-numeric:tabular-nums}
    .cx-pager span:first-child {margin-right:auto}
    .cx-pager button {margin:0;padding:6px 12px}
    .cx-pager button:disabled {opacity:.45;cursor:default;background:#26343e}
    `);
    const close = el("button", "Close", { onclick: () => dialog.close() });
    close.style.float = "right";
    const body = el("div"), message = el("pre");
    const run = async fn => {
        try { message.textContent = "Loading…"; message.textContent = await fn() || ""; }
        catch (err) { showMessage(message, err.message); }
    };
    const button = (label, fn) => el("button", label, { onclick: () => run(fn) });
    dialog.append(style);
    if (!inline) dialog.append(close, el("h2", title));
    dialog.append(body, message);
    if (!inline) {
        dialog.onclose = () => dialog.remove();
        document.body.append(dialog);
        dialog.showModal();
    }
    return { body, button, dialog, run, message, close };
}

function costEditor(root, {price, hints: h}) {
    if (!h) {
        root.append(el("p", "Queue information unavailable. Test to retry."));
        return () => ({});
    }
    const {min_priority_gwei:min, max_priority_gwei:max} = h;
    let mode = price.cost_level_mode;
    const cards = el("div", null, {className:"cx-modes"});
    const controls = el("div");
    const auto = el("button", null, {type:"button", onclick:()=>choose("auto")});
    const fixed = el("button", null, {type:"button", onclick:()=>choose("static")});
    auto.append(el("strong","Auto"), el("small","Adjust cost to target a queue position within your budget."));
    fixed.append(el("strong","Static"), el("small","Use a fixed Cost Level even when the queue changes."));
    cards.append(auto, fixed);
    root.append(cards, controls);

    function slider(label, value, low, high, left, right, axisFor, unit = 1) {
        const group = el("div", null, {className:"cx-control"});
        const number = el("input", null, {type:"number", min:low, max:high, step:1, value, required:true});
        number.setAttribute("aria-label",label);
        const track = el("input", null, {type:"range", min:axisFor ? 0 : low, max:axisFor ? 1000 : high, step:1});
        track.setAttribute("aria-label",label+" slider");
        const scale = el("div", null, {className:"cx-scale"});
        const bar = el("div", null, {className:"cx-bar"});
        scale.append(track);
        function drawQueue(range) {
            bar.replaceChildren();
            const plot = el("div", null, {className:"cx-plot"});
            const rail = el("div", null, {className:"cx-rail"});
            bar.append(el("strong",axisFor ? "Task queue" : "Queue range"),plot);
            plot.append(rail);
            if (!range) {
                rail.classList.add("cx-empty");
                rail.textContent = "Queue empty";
                return;
            }
            if (!range.outOfRange) {
                const fill = el("div",null,{className:"cx-band"});
                fill.style.left = range.blueLeft + "%";
                fill.style.width = range.blueWidth + "%";
                rail.append(fill);
            }
            const marker = (percent, text, side) => {
                const tick = el("span",null,{className:"cx-tick "+side});
                tick.style.left = percent + "%";
                tick.append(el("span",text));
                plot.append(tick);
            };
            marker(range.minPercent,axisFor ? "Min " + gweiToDisplayKgwei(h.lowest_priority_gwei) : "Queue min","cx-min");
            marker(range.maxPercent,axisFor ? "Max " + gweiToDisplayKgwei(h.highest_priority_gwei) : "Queue max","cx-max");
        }
        if (!axisFor) {
            // The central 80% must span the entire usable slider, thumb center to thumb center.
            const margin = AUTO_QUEUE_POSITION_BAR_MARGIN;
            bar.style.setProperty("--overhang", 100 * margin / (100 - 2 * margin) + "%");
            drawQueue({minPercent:margin, maxPercent:100-margin, blueLeft:margin, blueWidth:100-2*margin});
        }
        const field = el("div",null,{className:"cx-value"});
        field.append(number);
        if (!axisFor) field.append(el("span","%"));
        const row = el("div",null,{className:"cx-row"});
        row.append(field,el("span",axisFor ? left : ""),scale,el("span",axisFor ? right : ""));
        group.append(el("strong",label),row);
        if (unit !== 1 || !axisFor) group.append(bar);
        let axis;
        function sync() {
            if (!number.validity.valid) return;
            const v = Number(number.value) * unit;
            if (!axisFor) {
                track.value = v;
                return;
            }
            axis = axisFor(v);
            track.value = Math.round(priorityToLogPercent(v,axis.axisMin,axis.axisMax)*10);
            if (unit === 1) return;
            const range = mapQueueRangeBar({lowestPriorityGwei:h.lowest_priority_gwei,
                highestPriorityGwei:h.highest_priority_gwei,...axis});
            drawQueue(range);
        }
        number.oninput = sync;
        track.oninput = () => {
            if (!axisFor) number.value = track.value;
            else {
                const raw = logPercentToPriority(Number(track.value)/10,axis.axisMin,axis.axisMax);
                number.value = unit === 1 ? raw : gweiToDisplayKgwei(quantizePriorityGweiToKgwei(raw,min,max));
            }
            sync();
        };
        sync();
        return {group, number, value: () => {
            if (!number.reportValidity()) throw Error("Check " + label + ".");
            return Number(number.value);
        }};
    }
    const position = slider("Queue position",normalizeAutoQueuePosition(price.auto_queue_position ?? 50),
        AUTO_QUEUE_POSITION_MIN,AUTO_QUEUE_POSITION_MAX,"Queue min","Queue max");
    const priority = slider("Cost Level", gweiToDisplayKgwei(price.priority_gwei) || Math.ceil(min/1000),
        Math.ceil(min/1000),Math.floor(max/1000),"Cheaper","Faster",
        userPriorityGwei => computePriorityAxis({userPriorityGwei, minPriorityGwei:min, maxPriorityGwei:max,
            lowestPriorityGwei:h.lowest_priority_gwei, highestPriorityGwei:h.highest_priority_gwei,
            medianPriorityGwei:h.median_priority_gwei}),1000);
    const cap = slider("Max Credits per task",Number(price.auto_max_credits_per_task) ||
        Number(h.default_auto_max_credits_per_task) || 100, 1,10000,"Lower","Higher",
        userCredits => computeCreditsAxis({userCredits}));
    function choose(next) {
        mode = next;
        auto.setAttribute("aria-pressed",String(mode==="auto"));
        fixed.setAttribute("aria-pressed",String(mode==="static"));
        controls.replaceChildren(mode==="auto" ? position.group : priority.group,cap.group);
    }
    choose(mode);
    const original = [position.number.value,priority.number.value,cap.number.value];
    return () => {
        const changes = {};
        if (mode !== price.cost_level_mode) changes.cost_level_mode = mode;
        if (mode==="auto" && (changes.cost_level_mode || position.number.value!==original[0]))
            changes.auto_queue_position = position.value();
        if (mode==="static" && (changes.cost_level_mode || priority.number.value!==original[1]))
            changes.priority_gwei = String(kgweiToGwei(priority.value()));
        if (changes.cost_level_mode || cap.number.value!==original[2])
            changes.auto_max_credits_per_task = String(cap.value());
        return changes;
    };
}

export function settings() {
    if (document.querySelector("dialog.cx-settings[open]")) return;
    renderSettings(false);
}

export function inlineSettings() {
    return renderSettings(true);
}

function renderSettings(inline) {
    const {body, dialog, message, close} = panel("Crynux AS Settings", inline);
    close.remove();
    dialog.classList.add("cx-settings");
    const style = el("style", `
    .cx-settings {width:min(660px,94vw);padding:0;max-height:93vh;background:#1b2227;container-type:inline-size}
    [data-setting-id="Crynux.Project.Connection"]:has(section.cx-settings) > div > :first-child {display:none}
    [data-setting-id="Crynux.Project.Connection"]:has(section.cx-settings) > div > :last-child,
    [id="Crynux.Project.Connection"]:has(section.cx-settings) {width:100%;min-width:0}
    section.cx-settings {width:100%;max-height:none;overflow:visible;margin:12px 0 0;padding-top:8px}
    .cx-settings h2 {padding:18px 22px 0;margin:0}
    .cx-settings .cx-body {padding:0 22px 16px}
    .cx-settings h3 {margin:0}
    .cx-settings .cx-between,.cx-settings footer {display:flex;align-items:center;gap:12px;justify-content:space-between}
    .cx-settings .cx-heading {margin:16px 0 9px;border-top:1px solid #38444a;padding-top:13px}
    .cx-settings .cx-heading:first-child {border:0;margin-top:0}
    .cx-settings .cx-signup:not([hidden]) {display:block;margin-top:9px}
    .cx-settings .cx-signup a {color:#a2f2dc;text-decoration:underline}
    .cx-settings small,.cx-settings .cx-scale,.cx-settings .cx-bar {color:#acbbc3;font-size:12px;line-height:1.4}
    .cx-settings input,.cx-settings button {box-sizing:border-box;margin:0;min-width:0;padding:7px 12px}
    .cx-settings input {width:100%;background:#141b20}
    .cx-settings button:disabled {opacity:.5;cursor:default}
    .cx-settings label {grid-template-columns:140px 1fr;margin-top:7px}
    .cx-settings footer {position:sticky;bottom:0;padding:13px 22px;background:#1b2227;border-top:1px solid #38444a}
    section.cx-settings footer {position:static;border-radius:0 0 15px 15px}
    .cx-settings footer pre {margin:0;flex:1;font:12px/1.4 system-ui;white-space:normal}
    .cx-settings .cx-balance strong {color:#a2f2dc;font-variant-numeric:tabular-nums}
    .cx-settings .cx-balance:empty {display:none}
    .cx-settings footer button {min-width:84px;text-align:center;font-weight:600}
    .cx-settings .cx-save {background:#95e5cf;color:#12312b}
    .cx-settings .cx-save:hover {background:#b0f4e1}
    .cx-modes {display:grid;grid-template-columns:1fr 1fr;gap:10px}
    .cx-modes button {background:transparent;padding:10px 13px}
    .cx-modes small {display:block;margin-top:3px}
    .cx-modes button[aria-pressed=true] {background:#193532;border-color:#81e0cd;color:#a2f2dc}
    .cx-control {margin-top:14px;padding:12px 14px;border:1px solid #38444a;border-radius:10px;
        --columns:122px max(72px,10cqi) minmax(0,1fr) max(62px,10cqi)}
    .cx-control strong {font-size:13px}
    .cx-control .cx-row,.cx-control .cx-bar {display:grid;grid-template-columns:var(--columns);
        column-gap:8px;align-items:center;margin-top:7px;color:#b8c6cc;font-size:12px}
    .cx-row>span:first-of-type {text-align:right}
    .cx-settings .cx-value {display:flex;align-items:center;height:56px;position:relative;
        border-radius:8px;border:1px solid #495761;background:#141b20}
    .cx-settings .cx-value input {border:0;background:none;text-align:center;min-width:0;color:#95e5cf;
        font:600 19px/1.25 monospace;appearance:textfield;padding:5px}
    .cx-value input::-webkit-inner-spin-button {appearance:none}
    .cx-value span {position:absolute;right:12px;color:#a2f2dc}
    .cx-settings .cx-scale {position:relative;height:24px;grid-column:3}
    .cx-scale::before {content:"";position:absolute;inset:9px 0;border-radius:6px;background:#53616a}
    .cx-settings input[type=range] {position:absolute;appearance:none;inset:0 -8px;
        width:calc(100% + 16px);height:24px;padding:0;margin:0;border:none;background:transparent;cursor:pointer}
    .cx-scale input::-webkit-slider-thumb {appearance:none;width:16px;height:16px;background:#95e5cf;
        border-radius:50%;box-shadow:0 0 0 2px #193532}
    .cx-scale input::-moz-range-thumb {width:16px;height:16px;background:#95e5cf;border:0;border-radius:50%}
    .cx-bar {padding:8px 0 3px;border-top:1px solid #38444a}
    .cx-bar strong {font-size:12px;font-weight:500}
    .cx-plot {grid-column:3;position:relative;margin-inline:calc(-1 * var(--overhang,0%));padding-top:23px}
    .cx-rail {position:relative;background:#d86061;height:12px;border-radius:8px;overflow:hidden}
    .cx-rail.cx-empty {height:16px;text-align:center;background:#38444a;font-size:11px;line-height:16px}
    .cx-plot:has(.cx-empty) {padding-top:0}
    .cx-band {position:absolute;height:100%;min-width:2px;background:#4899ff}
    .cx-tick {position:absolute;top:14px;height:9px;width:0;border-left:1px solid #cad8e0}
    .cx-tick span {position:absolute;bottom:5px;white-space:nowrap;font-size:11px}
    .cx-min span {right:4px}
    .cx-max span {left:4px}
    @container (max-width:590px) {
        .cx-control {--columns:0px 66px minmax(0,1fr) 66px;padding:10px}
        .cx-settings .cx-row {row-gap:8px}
        .cx-settings .cx-value {grid-column:1/-1;height:38px}
        .cx-row>span:first-of-type {grid-column:2}
        .cx-bar strong {grid-column:1/-1;margin-bottom:4px}
        .cx-tick span {font-size:10px}
        .cx-settings .cx-body {padding-inline:12px}
    }
    @container (max-width:470px) {.cx-settings label{grid-template-columns:1fr}.cx-modes{grid-template-columns:1fr}}
    `);
    body.className = "cx-body";
    const heading = (title, right) => {
        const line = el("div",null,{className:"cx-heading cx-between"});
        line.append(el("h3",title));
        if (right) line.append(right);
        body.append(line);
    };
    const field = (name, placeholder, type="password") => {
        const input = el("input",null,{type,placeholder,autocomplete:"off",spellcheck:false});
        const label = el("label",name);
        label.append(input);
        body.append(label);
        return input;
    };
    const test = el("button","Test");
    const connection = el("small");
    const actions = el("div",null,{className:"cx-between"});
    actions.append(connection,test);
    heading("Connection",actions);
    const url = field("API Base URL","https://…/api/…/v1","url");
    const key = field("API Key","API Key");
    const signup = el("small",null,{className:"cx-signup"});
    const offer = el("strong","Get free Credits as soon as you sign up at ");
    offer.append(el("a","crynux-as.xyz",{
        href:"https://crynux-as.xyz", target:"_blank", rel:"noopener noreferrer"
    }), ".");
    signup.append(offer, " Enjoy ", el("strong","nearly free video generation"),
        " with all major open-source models. All you need is an Ethereum-compatible wallet, even an empty one.");
    body.append(signup);
    heading("Cost Level");
    const cost = el("div");
    body.append(cost);
    heading("Queue Timeout");
    const defaultMinutes = "15";
    const minutes = field("Minutes","","number");
    minutes.value = defaultMinutes;
    minutes.required = true;
    minutes.min = 1;
    minutes.step = 1;
    const cancel = inline ? null : el("button","Cancel",{onclick:()=>dialog.close()});
    const save = el("button","Save",{className:"cx-save"});
    const footer = el("footer");
    const balance = el("span",null,{className:"cx-balance"});
    balance.setAttribute("aria-live","polite");
    footer.append(balance,message);
    if (cancel) footer.append(cancel);
    footer.append(save);
    dialog.append(style,footer);

    const mask = "••••••••••••";
    let state, readChanges, initialMinutes = defaultMinutes, savedUrl = "";
    function render(s) {
        state = s;

        cost.replaceChildren();
        readChanges = s.connected ? costEditor(cost,s) : null;
        if (!s.connected) cost.append(el("small","Test your connection to load Cost Level."));
        initialMinutes = s.timeout == null ? defaultMinutes : String(s.timeout / 60);
        minutes.value = initialMinutes;
    }
    const usingSaved = () => key.value === mask && url.value === savedUrl;
    const credentials = () => usingSaved() ? {} : {url:url.value.trim(),key:key.value.trim()};
    const canTest = () => usingSaved() || !!(url.value.trim() && key.value.trim() && !key.value.includes("•"));
    const missingCredentials = "Enter both API Base URL and API Key.";
    function validateCredentials() {
        if (canTest()) return true;
        message.textContent = missingCredentials;
        (url.value.trim() ? key : url).focus();
        return false;
    }
    key.onbeforeinput = () => {
        if (key.value === mask) key.value = "";
    };
    url.oninput = key.oninput = () => {
        if (key.value.includes("•")) key.value = "";
        signup.hidden = false;
        message.textContent = "";
        state = null;
        test.disabled = !canTest();
        readChanges = null;
        connection.textContent = "";
        balance.textContent = "";
        cost.replaceChildren(el("small","Test the new connection to load its Cost Level."));
        minutes.value = initialMinutes = defaultMinutes;
    };
    const busy = (loading, saving=false) => {
        body.inert = loading;
        test.disabled = loading || !canTest();
        save.disabled = loading;
        if (cancel) cancel.disabled = saving;
        dialog.oncancel = e => { if (saving) e.preventDefault(); };
    };
    function reloadAfterSave() {
        savedUrl = url.value;
        key.value = mask;
        state = readChanges = null;
        cost.replaceChildren();
        minutes.value = initialMinutes = defaultMinutes;
        return load(false, true);
    }
    async function load(testing, saved = false) {
        busy(true);
        connection.textContent = "";
        balance.textContent = "";
        message.textContent = testing ? "Testing…" : "Loading…";
        try {
            let s;
            if (testing) {
                s = await request("test", credentials());
            } else {
                const local = await request("settings", {local_only:true});
                if ("has_key" in local) {
                    url.value = savedUrl = local.url;
                    key.value = local.has_key ? mask : "";
                    s = local.has_key ? await request("settings") : {connected:false};
                } else {
                    // A running older backend only provides the host until restarted.
                    s = local;
                    if (s.connected) {
                        url.placeholder = s.origin;
                        key.value = mask;
                    }
                }
            }
            if (!testing || !state || !state.hints || state.scope !== s.scope ||
                JSON.stringify(state.price) !== JSON.stringify(s.price)) {
                const pendingMinutes = minutes.value;
                const edited = minutes.value !== initialMinutes;
                render(s);
                if (testing && edited) minutes.value = pendingMinutes;
            }
            signup.hidden = Boolean(s.connected);
            if (s.connected && s.hints && s.balance != null) connection.textContent = "Connected";
            if (s.balance != null) balance.replaceChildren("Balance: ", el("strong", BigInt(s.balance).toLocaleString()), " Credits");
            message.textContent = s.connected && s.balance == null ? "Balance unavailable" : saved ? "Saved" : "";
        } catch (e) {
            signup.hidden = false;
            message.textContent = needsConnection(e.message) ? missingCredentials : e.message;
        } finally { busy(false); }
    }
    test.onclick = () => { if (validateCredentials()) return load(true); };
    save.onclick = async () => {
        try {
            if (!validateCredentials()) return;
            const payload = {scope:state?.scope,changes:readChanges?.() || {},original:state?.price};
            Object.assign(payload, credentials());
            if (minutes.value !== initialMinutes || minutes.validity.badInput) {
                if (!minutes.reportValidity()) return;
                payload.seconds = minutes.valueAsNumber * 60;
                if (!Number.isSafeInteger(payload.seconds)) throw Error("Invalid timeout.");
            }
            busy(true,true);
            message.textContent = "Saving…";
            await request("save",payload);
            if (!inline) dialog.close();
            document.dispatchEvent(new Event("crynux:settings-saved"));
            if (inline) await reloadAfterSave();
        } catch (e) {
            message.textContent = needsConnection(e.message) ? missingCredentials : e.message;
        } finally { busy(false); }
    };
    load(false);
    return dialog;
}
