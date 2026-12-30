import { taskReport, renderReport } from "./report.js";
import { quantizationDisplayLabel } from "./quantization.js";
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { connectText, el, inlineSettings, needsConnection, panel, request, settings, showMessage } from "./panel.js";

const widget = (node, name) => node.widgets?.find(w => w.name === name);
const byId = id => app.graph.getNodeById(id);
let connected = null;
let catalogRequest;

function syncConnection(node) {
    for (const button of node.widgets || []) {
        if (button.crynuxTask) button.disabled = !connected || !!node.crynuxCollection || !!node.crynuxSnapshot;
    }
    if (connected === false) node.showStatus(connectText);
    else if (widget(node, "crynux_status")?.text === connectText) node.showStatus("");
    if (connected && needsConnection(node.crynuxMessage)) node.crynuxMessage = "";
    node.setDirtyCanvas(true);
}

function setConnected(value) {
    connected = value;
    for (const node of app.graph.nodes) {
        if (widget(node, "crynux_status")) syncConnection(node);
    }
}

// Share the in-flight check when a workflow restores several nodes at once.
function getCatalog() {
    if (catalogRequest) return catalogRequest;
    const check = request("catalog").then(rows => {
        if (catalogRequest === check) setConnected(true);
        return rows;
    }, error => {
        if (catalogRequest === check) {
            const missing = needsConnection(error.message) || /^AS HTTP (401|403):/.test(error.message);
            // A catalog outage must not prevent collecting previously saved videos.
            setConnected(!missing);
        }
        throw error;
    }).finally(() => {
        if (catalogRequest === check) catalogRequest = null;
    });
    catalogRequest = check;
    return check;
}

function addStatusLine(node) {
    const line = {
        name: "crynux_status", type: "crynux_status", options: {serialize: false},
        computeSize: width => [width, 22 + (line.header ? 22 : 0) + (line.progress ? 22 : 0)],
        mouse(event, [x,y], owner) {
            if (!this.linkWidth || Math.abs(x - owner.size[0]/2) > this.linkWidth/2 ||
                y < this.last_y || y > this.last_y + this.computeSize(owner.size[0])[1]) return false;
            if ((event.type === "pointerup" || event.type === "mouseup") && event.button === 0) {
                if (this.text === connectText) settings();
                else details(owner);
            }
            return true;
        },
        draw(ctx, owner, width, y) {
            ctx.save();
            ctx.font = "600 13px system-ui";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            if (this.header) {
                ctx.fillStyle = "#cbd2d1";
                ctx.fillText(this.header, width / 2, y + 11, width - 30);
                y += 22;
            }
            if (this.progress) {
                const {done, total, failed} = this.progress;
                const label = done + "/" + total;
                const right = width - 18;
                const track = right - 30 - ctx.measureText(label).width;
                ctx.fillStyle = "#cbd2d1";
                ctx.textAlign = "right";
                ctx.fillText(label, right, y + 11);
                ctx.textAlign = "center";
                ctx.save();
                ctx.beginPath();
                ctx.roundRect(18, y + 7, track, 8, 4);
                ctx.clip();
                ctx.fillStyle = "#50585d";
                ctx.fill();
                ctx.fillStyle = "#f1a08c";
                ctx.fillRect(18, y + 7, track * done / total, 8);
                ctx.fillStyle = "#95e5cf";
                ctx.fillRect(18, y + 7, track * (done - failed) / total, 8);
                ctx.restore();
                y += 22;
            }
            ctx.fillStyle = "#95e5cf";
            ctx.fillText(this.text || "", width / 2, y + 11, width - 30);
            this.linkWidth = width - 24;
            const underline = Math.min(width - 30, ctx.measureText(this.text || "").width);
            ctx.fillRect((width - underline)/2, y + 20, underline, 1);
            ctx.restore();
        }
    };
    node.addCustomWidget(line);
    collapse(line, true);
    node.showStatus = (text, header = "", progress = null) => {
        if (connected === false) {
            text = connectText;
            header = "";
            progress = null;
        }
        if (line.text === text && line.header === header && !!line.progress === !!progress) return;
        line.progress = progress;
        line.header = header;
        line.linkWidth = 0;
        line.text = text;
        collapse(line, !text);
        fit(node);
    };
    const changed = node.onWidgetChanged;
    node.onWidgetChanged = function(...args) {
        this.showStatus("");
        return changed?.apply(this, args);
    };
    syncConnection(node);
    if (connected === null) getCatalog().catch(() => {}).finally(() => syncConnection(node));
}

const pending = new Map();

function finishEstimate(node) {
    const button = widget(node, "Estimate");
    if (button) button.label = "Estimate";
    pending.delete(node);
    node.setDirtyCanvas(true);
}

function refreshReport(node) {
    const root = node.crynuxReport;
    if (!root) return;
    if (connected !== false && node.crynuxData?.items) renderReport(root, node.crynuxData);
    else if (connected !== false && node.crynuxData?.requestError) {
        const {error, error_code} = node.crynuxData.requestError;
        root.replaceChildren(el("p", error));
        if (error_code) root.append(el("code", error_code, {className:"cx-error-code"}));
    } else showMessage(root, connected === false ? connectText : node.crynuxMessage || "Run or estimate this node first.");
}

function display(node, message, lastPoll) {
    if (!node) return;
    const data = taskReport(message, (node.comfyClass || node.type) === "CrynuxCollectResults", lastPoll);
    if (needsConnection(data.text)) setConnected(false);
    if (data.estimate) finishEstimate(node);
    node.crynuxData = data;
    node.crynuxMessage = data.text;
    node.showStatus?.(data.text, data.header, data.progress);
    refreshReport(node);
    node.setDirtyCanvas(true);
}

const action = (node, label, fn) => node.addWidget("button", label, null, async () => {
    try { await fn(); } catch (e) { alert(e.message); }
}, {serialize: false});

function settingsIcon(node) {
    if (!node.addTitleButton) return action(node, "Crynux AS Settings", settings);
    const gear = node.addTitleButton({
        name: "crynux_settings", label: "Crynux AS Settings", iconClass: "pi pi-cog",
        text: "\u00a0", xOffset: -6, yOffset: 0
    });
    // Keep native title hit testing without depending on an installed icon font.
    gear.getWidth = () => 24;
    const draw = gear.draw;
    gear.draw = function(ctx, x, y) {
        if (!this.visible) return;
        draw.call(this, ctx, x, y);
        ctx.save();
        ctx.translate(x + this.xOffset + 12, y + this.yOffset + this.height / 2);
        ctx.strokeStyle = "#cbd2d1";
        ctx.lineWidth = 1.6;
        ctx.lineJoin = "round";
        ctx.beginPath();
        for (let i = 0; i < 32; ++i) {
            const angle = i * Math.PI / 16;
            const radius = i % 4 < 2 ? 8.3 : 6.3;
            ctx.lineTo(radius * Math.cos(angle), radius * Math.sin(angle));
        }
        ctx.closePath();
        ctx.moveTo(2.7, 0);
        ctx.arc(0, 0, 2.7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
    };
    const original = node.onTitleButtonClick;
    node.onTitleButtonClick = function(button, canvas) {
        if (button.name === "crynux_settings") return settings();
        return original?.call(this, button, canvas);
    };
}

function taskButton(node, label, fn, primary = true) {
    // Keep the space above each button outside its click target.
    const gap = node.widgets.some(w => w.crynuxTask) ? 2 : 6;
    node.addCustomWidget({
        name: "crynux_gap_" + label, type: "crynux_gap", options: {serialize: false},
        computeSize: width => [width, gap],
        draw() {}
    });
    const button = action(node, label, () => { if (connected && !button.disabled) return fn(); });
    button.crynuxTask = true;
    button.computeSize = width => [width, 36];
    button.draw = function(ctx, owner, width, y) {
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(12, y + 1, width - 24, 34, 7);
        ctx.fillStyle = this.disabled ? "#34383b" : primary ? "#95e5cf" : "#404446";
        ctx.fill();
        if (!primary && !this.disabled) {
            ctx.strokeStyle = "#707679";
            ctx.stroke();
        }
        ctx.font = "600 14px system-ui";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = this.disabled ? "#939b9f" : primary ? "#12312b" : "#eef1f2";
        ctx.fillText(this.label || label, width / 2, y + 18);
        ctx.restore();
    };
    return button;
}

function details(node) {
    const {body, dialog} = panel("Crynux AS task report");
    if (!connected || needsConnection(node.crynuxMessage)) {
        const close = () => dialog.close();
        document.addEventListener("crynux:settings-saved", close);
        dialog.addEventListener("close", () => document.removeEventListener("crynux:settings-saved", close));
    }
    if (node.crynuxMask) body.append(el("p", "Last estimate • first mask frame"),
        el("img", null, {src:node.crynuxMask}));
    dialog.classList.add("cx-task-report");
    const report = el("div");
    node.crynuxReport = report;
    dialog.addEventListener("close", () => {
        if (node.crynuxReport === report) delete node.crynuxReport;
    });
    refreshReport(node);
    body.append(report);
}

function update(node, name, value) {
    const w = widget(node, name);
    w.value = value;
    w.callback?.(value);
    node.graph?.change();
    node.setDirtyCanvas(true);
}

// ComfyUI hides the multiline editor when wired and leaves its socket unlabeled.
function labelPromptInput(node) {
    const reveal = () => {
        const slot = node.inputs?.find(input => input.name === "prompt");
        if (slot) slot.alwaysVisible = true;
        const editor = widget(node, "prompt")?.element;
        if (editor) {
            editor.style.marginLeft = "12px";
            editor.style.width = "calc(100% - 12px)";
        }
    };
    reveal();
    const configure = node.onConfigure;
    node.onConfigure = function(info) {
        configure?.call(this, info);
        reveal();
    };
    const draw = node.onDrawForeground;
    node.onDrawForeground = function(ctx, ...args) {
        draw?.call(this, ctx, ...args);
        if (this.flags?.collapsed) return;
        const slot = this.inputs?.find(input => input.name === "prompt");
        if (slot?.link == null || !slot.widget || !slot.pos) return;
        ctx.save();
        ctx.font = "500 13px system-ui";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#b6dece";
        ctx.fillText("prompt", slot.pos[0] + 12, slot.pos[1]);
        ctx.restore();
    };
}

// Group the two native widgets without adding serialized inputs or changing hit targets.
function groupSeedControls(node) {
    const draw = node.onDrawForeground;
    node.onDrawForeground = function(ctx, ...args) {
        draw?.call(this, ctx, ...args);
        if (this.flags?.collapsed) return;
        const seed = widget(this, "seed");
        const control = widget(this, "control_after_generate");
        if (!seed || !control || seed.type === "hidden" || control.type === "hidden") return;
        const top = seed.last_y;
        const bottom = control.last_y + (control.last_y - top) - 4;
        if (!Number.isFinite(top + bottom) || bottom <= top) return;
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(8, top - 2, this.size[0] - 16, bottom - top + 4, 10);
        ctx.strokeStyle = "#808080";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
    };
}

function initializeSeed(node) {
    const seed = widget(node, "seed");
    const control = widget(node, "control_after_generate");
    seed.label = "Seed";
    if (control) {
        control.value = "randomize";
        control.label = app.ui.settings.getSettingValue("Comfy.WidgetControlMode") === "before"
            ? "Seed before generation" : "Seed after generation";
        control.tooltip = "Choose how the seed changes between runs. Fixed keeps the same seed. Randomize picks a new one. Increment and decrement change it by one.";
    }
    seed.value = Math.floor(Math.random() * 2147483648);
}

// Direct queue calls bypass ComfyUI's normal Run widget hooks.
async function queueBranch(workflow, branch, target, estimate = false) {
    const result = await api.queuePrompt(0, {workflow, output:branch},
        target ? {partialExecutionTargets:[target]} : {});
    if (!estimate && result?.prompt_id) {
        for (const [id, item] of Object.entries(branch)) {
            if (!item.class_type.startsWith("Crynux") || typeof item.inputs.seed !== "number") continue;
            const node = byId(id);
            if (!node || widget(node, "seed")?.value !== item.inputs.seed) continue;
            widget(node, "control_after_generate")?.afterQueued?.();
            node.setDirtyCanvas(true);
        }
    }
    return result;
}

function optionLabel(row) {
    return [row.id, row.vram + " GB", quantizationDisplayLabel(row.quantization_config)].join(" • ");
}

// Keep the model in the first serialized slot so older workflows retain their inputs.
function modelHeader(model, mode) {
    model.type = "crynux_model";
    model.computeSize = width => [width, 62];
    const buttonWidth = 72;
    const left = width => width - buttonWidth - 20;
    model.mouse = function(event, [x, y], node) {
        if (!connected) return false;
        const start = left(node.size[0]);
        if (x < start || x > start + buttonWidth || y < this.last_y + 15 || y > this.last_y + 47) return false;
        if ((event.type === "pointerup" || event.type === "mouseup") && event.button === 0) catalog(node, mode);
        return true;
    };
    model.draw = function(ctx, node, width, y) {
        const start = left(width);
        const [name, vram, quant] = this.summary || [];
        ctx.save();
        ctx.fillStyle = "#193532";
        ctx.beginPath();
        ctx.roundRect(10, y + 2, width - 20, 58, 8);
        ctx.fill();
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.font = "600 15px system-ui";
        ctx.fillStyle = "#effffb";
        ctx.fillText(name || "No model selected", 22, y + 20, start - 32);
        ctx.font = "500 12px system-ui";
        ctx.fillStyle = "#8ee3cd";
        ctx.fillText([quant, vram].filter(Boolean).join("   •   ") || "Choose a video model", 22, y + 42, start - 32);
        ctx.beginPath();
        ctx.roundRect(start, y + 15, buttonWidth, 32, 6);
        ctx.fillStyle = connected ? "#95e5cf" : "#34383b";
        ctx.fill();
        ctx.fillStyle = connected ? "#12312b" : "#939b9f";
        ctx.textAlign = "center";
        ctx.font = "600 13px system-ui";
        ctx.fillText("Change", start + buttonWidth / 2, y + 31);
        ctx.restore();
    };
}

async function catalog(node, mode) {
    const {body, dialog, button, run} = panel("Crynux AS • " + mode.toUpperCase());
    const reload = () => run(refresh);
    document.addEventListener("crynux:settings-saved", reload);
    dialog.addEventListener("close", () => document.removeEventListener("crynux:settings-saved", reload));
    async function refresh() {
        body.replaceChildren();
        const rows = (await getCatalog()).filter(r => r.modes.includes(mode));
        const selected = widget(node, "model").value?.split(" | ").pop();
        for (const r of rows) {
            const title = optionLabel(r);
            const pick = button(title, () => {
                update(node, "model", title + " | " + r.key);
                dialog.close();
            });
            pick.className = "crynux-option";
            pick.setAttribute("aria-pressed", String(r.key === selected));
            pick.replaceChildren(el("strong", r.id), el("span", quantizationDisplayLabel(r.quantization_config)), el("span", r.vram + " GB"));
            body.append(pick);
        }
        body.append(button("Refresh", refresh));
        if (!rows.length) return "No available model for this mode.";
    }
    await run(refresh);
}

function updateCollection(node, event) {
    if (!node || !widget(node, "Collect") || node.graph?.id !== event.workflow) return;
    if (!event.active && node.crynuxCollection && node.crynuxCollection !== event.token) return;
    node.crynuxSnapshot = null;
    node.crynuxCollection = event.active ? event.token : null;
    syncConnection(node);
    display(node, event.message, event.last_poll);
}

async function restoreCollection(node) {
    const workflow = node.graph?.id;
    if (!workflow || !api.clientId || !widget(node, "Collect")) return;
    const snapshot = node.crynuxSnapshot = {};
    syncConnection(node);
    try {
        const event = await request("collection", {workflow, node:node.id, client_id:api.clientId});
        // A live update may have arrived while the snapshot was in flight.
        if (node.crynuxSnapshot !== snapshot || node.graph?.id !== workflow) return;
        if (event.active) updateCollection(node, event);
        else if (node.crynuxCollection) {
            node.crynuxCollection = null;
            node.crynuxMessage = "";
            node.crynuxData = null;
            node.showStatus("");
            syncConnection(node);
        }
    } catch (error) {
        if (needsConnection(error.message)) setConnected(false);
    } finally {
        if (node.crynuxSnapshot === snapshot) {
            node.crynuxSnapshot = null;
            syncConnection(node);
        }
    }
}

// Resolve original video nodes from project-local receipts, never by re-running their inputs.
async function continueWorkflow(node) {
    const {workflow, output} = await app.graphToPrompt();
    const id = String(node.id);
    const collector = output[id];
    if (!collector) throw Error("Enable this collector first.");
    const sources = [];
    const inputs = {...collector.inputs};
    const isVideo = item => item?.class_type?.startsWith("Crynux") &&
        !["CrynuxCollectResults", "CrynuxLoRA"].includes(item.class_type);
    for (const [name, link] of Object.entries(inputs)) {
        if (!name.startsWith("tasks_")) continue;
        const source = output[link[0]];
        if (!isVideo(source) || link[1] !== 0)
            throw Error("Connect each tasks input directly to a Crynux AS video node.");
        sources.push([Number(name.slice(6)), String(link[0]), source.class_type.slice(6).toLowerCase()]);
        delete inputs[name];
    }
    if (!sources.length) throw Error("Connect a video node's tasks output first.");
    output[id] = {...collector, inputs, _meta:{...collector._meta, crynux_resume:sources}};

    const dependencies = key => Object.values(output[key].inputs)
        .filter(v => Array.isArray(v) && output[v[0]]).map(v => String(v[0]));
    const downstream = new Set([id]);
    for (const parent of downstream) {
        for (const key of Object.keys(output))
            if (dependencies(key).includes(parent)) downstream.add(key);
    }
    const branch = {};
    const include = key => {
        if (branch[key]) return;
        const item = output[key];
        if (isVideo(item) && !downstream.has(key))
            throw Error("Another video branch is required. Connect its tasks to Collect Results first.");
        branch[key] = item;
        dependencies(key).forEach(include);
    };
    downstream.forEach(include);
    if (Object.values(branch).some(isVideo) &&
        !confirm("Collect will also run the connected video generation nodes downstream. Continue?")) return;
    const target = "crynux_result_" + id;
    branch[target] = {class_type:"PreviewAny", inputs:{source:[id,3]}};
    display(node, "Queued for collection…");
    try {
        await queueBranch(workflow, branch);
    } catch (error) {
        display(node, error.message || "Could not queue collection.");
        throw error;
    }
}

// Use a temporary output. Never queue unrelated output branches or save the edited graph.
async function targeted(node, estimate) {
    if (estimate) node.crynuxMask = null;
    const id = String(node.id);
    const {workflow, output} = await app.graphToPrompt();
    if (!output[id]) throw Error("Open the active graph and enable this node first.");
    const branch = {};
    const visit = key => {
        if (branch[key]) return;
        const item = output[key];
        if (estimate && key !== id && item.class_type.startsWith("Crynux") &&
            !["CrynuxCollectResults", "CrynuxLoRA"].includes(item.class_type))
            throw Error("Use a saved input before estimating dependent shots.");
        branch[key] = item;
        for (const value of Object.values(item.inputs))
            if (Array.isArray(value) && output[value[0]]) visit(String(value[0]));
    };
    visit(id);
    const target = "crynux_preview_" + id;
    branch[id].inputs.estimate_only = estimate;
    if (!estimate) branch[id].inputs.submit_id = crypto.randomUUID();
    branch[target] = {class_type: "PreviewAny", inputs: {source: [id, 1]}};
    node.showStatus("");
    if (!estimate) display(node, "Queued for submission");
    return queueBranch(workflow, branch, target, estimate);
}

function slots(node, kind) {
    const sockets = node.inputs.filter(s => /^(tasks|keyframe|ref_image|ref_audio|ref_video)_1(_frames)?$/.test(s.name))
        .map(({name, type}) => ({name, type}));
    if (!sockets.length) return;
    const controls = node.widgets.filter(w => /^(frame_index_1|frame_strength_1|ref_video_1_fps)$/.test(w.name));
    const start = node.widgets.indexOf(controls[0]);
    const numbered = (name, i) => name.replace("_1", "_" + i);
    const prefix = sockets[0].name.split("_1")[0] + "_";
    const count = inputs => inputs.filter(s => s.name.startsWith(prefix) && /^\d+$/.test(s.name.slice(prefix.length))).length;
    let groups = count(node.inputs);
    function resize(n) {
        while (groups < n) {
            const i = ++groups;
            for (const {name, type} of sockets) {
                const slot = numbered(name, i);
                if (node.findInputSlot(slot) < 0) node.addInput(slot, type);
            }
            if (!controls.length) continue;
            for (const w of controls) {
                const value = w.name === "frame_index_1" ? i - 1 : w.name === "frame_strength_1" ? 1 : 0;
                node.addWidget("number", numbered(w.name, i), value, null, {...w.options});
            }
            // Keep group values ahead of the action buttons in saved workflows.
            const added = node.widgets.splice(-controls.length);
            node.widgets.splice(start + controls.length * (i - 1), 0, ...added);
        }
        while (groups > n) {
            const indices = sockets.map(s => node.findInputSlot(numbered(s.name, groups)))
                .filter(i => i >= 0).sort((a, b) => b - a);
            if (indices.some(i => node.inputs[i].link != null)) break;
            for (const i of indices) node.removeInput(i);
            groups--;
            if (controls.length) node.widgets.splice(start + groups * controls.length, controls.length);
        }
        fit(node);
    }
    action(node, "+ " + kind, () => resize(groups + 1));
    action(node, "− " + kind, () => resize(Math.max(1, groups - 1)));
    const configure = node.configure;
    node.configure = function(info) {
        // Recreate numbered widgets before ComfyUI restores saved values by position.
        resize(Math.max(1, count(info.inputs || [])));
        return configure.call(this, info);
    };
    resize(1);
}

function collapse(w, hide) {
    if (!w) return;
    if (!w.crynuxOriginal) w.crynuxOriginal = { type:w.type, computeSize:w.computeSize };
    if (hide) {
        w.type = "hidden";
        w.computeSize = () => [0,-4];
    } else Object.assign(w, w.crynuxOriginal);
}
function fit(node) {
    const [width, height] = node.computeSize();
    node.setSize([Math.max(width, 360, node.size[0]), height]);
    node.setDirtyCanvas(true);
}

app.registerExtension({
    name: "Crynux.Video",
    // Older servers can still supply the original labels until ComfyUI restarts.
    addCustomNodeDefs(defs) {
        for (const def of Object.values(defs)) {
            if (!def.category?.startsWith("Crynux/")) continue;
            def.category = def.category.replace("Crynux/", "Crynux AS/");
            def.display_name = def.display_name.replace(/^Crynux /, "Crynux AS ");
        }
    },
    settings: [{
        id: "Crynux.Project.Connection",
        name: "API connection, Cost Level and queue timeout",
        category: ["Crynux AS", "Settings", "Connection"],
        type: inlineSettings,
        defaultValue: ""
    }],
    setup() {
        const restore = () => {
            for (const node of app.graph.nodes) {
                if (node.comfyClass === "CrynuxCollectResults") restoreCollection(node);
            }
        };
        document.addEventListener("crynux:settings-saved", () => {
            catalogRequest = null;
            setConnected(true);
            restore();
        });
        api.addEventListener("reconnected", () => {
            getCatalog().catch(() => {});
            restore();
        });
        if (!api.clientId) api.addEventListener("status", restore, {once:true});
        api.addEventListener("crynux.collection", ({detail}) => updateCollection(byId(detail.node), detail));
        for (const event of ["execution_error", "execution_interrupted", "execution_success"]) {
            api.addEventListener(event, ({detail}) => {
                const node = byId(detail.node_id);
                if (event === "execution_error" && (needsConnection(detail.exception_message) ||
                    (node?.comfyClass === "CrynuxCollectResults" && !node.crynuxData?.requestError)))
                    display(node, detail.exception_message?.trim() || "Collection failed.");
                if (event === "execution_interrupted" && node?.comfyClass === "CrynuxCollectResults")
                    display(node, "Collection stopped.");
                for (const [node, id] of pending) {
                    if (id && id === detail.prompt_id) finishEstimate(node);
                }
            });
        }
        api.addEventListener("disconnected", () => {
            for (const node of pending.keys()) finishEstimate(node);
        });
        api.addEventListener("crynux.mask", ({detail}) => {
            const node = byId(detail.node);
            if (node) node.crynuxMask = detail.image;
        });
        api.addEventListener("crynux.progress", ({detail}) => display(byId(detail.node), detail.message));
    },
    nodeCreated(node) {
        const type = node.comfyClass || node.type;
        if (!type?.startsWith("Crynux")) return;
        if (type === "CrynuxLoRA") return addStatusLine(node);
        const old = node.onExecuted;
        node.onExecuted = function(data) {
            old?.call(this, data);
            if (data?.crynux) display(this, data.crynux.join("\n"), data.last_poll?.[0]);
        };
        if (type === "CrynuxCollectResults") {
            const configure = node.onConfigure;
            node.onConfigure = function(info) {
                configure?.call(this, info);
                queueMicrotask(() => restoreCollection(this));
                // Older workflows stored [ids, wait, poll_seconds].
                if (typeof info.widgets_values?.[1] === "boolean")
                    widget(this, "poll_seconds").value = info.widgets_values[2] || 5;
            };
            slots(node, "Task input");
            taskButton(node, "Collect", () => continueWorkflow(node));
            addStatusLine(node);
        } else {
            const mode = type.slice(6).toLowerCase();
            labelPromptInput(node);
            groupSeedControls(node);
            initializeSeed(node);
            settingsIcon(node);
            if (mode === "keyframes") slots(node, "Keyframe");
            if (["r2v","v2v"].includes(mode)) slots(node, "Reference");
            const estimate = taskButton(node, "Estimate", async () => {
                if (pending.has(node)) return;
                pending.set(node, null);
                estimate.label = "Estimating…";
                node.showStatus("");
                node.setDirtyCanvas(true);
                let result;
                try {
                    result = await targeted(node, true);
                } finally {
                    if (!result?.prompt_id) finishEstimate(node);
                    else if (pending.has(node)) pending.set(node, result.prompt_id);
                }
            }, false);
            taskButton(node, "Submit", () => targeted(node, false));
            addStatusLine(node);
            const model = widget(node, "model");
            modelHeader(model, mode);
            const duration = () => {
                const frames = widget(node, "num_frames"), fps = widget(node, "fps");
                frames.label = fps.value > 0 ? "num_frames (" + (frames.value / fps.value).toFixed(2) + " s)" : "num_frames";
            };
            for (const key of ["num_frames", "fps"]) {
                const input = widget(node, key);
                const previous = input.callback;
                input.callback = function(...args) { previous?.apply(this, args); duration(); };
            }
            const refresh = () => {
                duration();
                node.showStatus("");
                const parts = String(model.value || "").split(" | ")[0].split(" • ");
                const name = parts[0];
                model.summary = parts.length === 3 ? parts : parts.length > 3 ? [name, parts[1]] : [];
                collapse(widget(node, "strength"), !/^wan-ai\/wan2\.1-t2v-/.test(name));
                collapse(widget(node, "conditioning_scale"), !/^wan-ai\/wan2\.1-vace-/.test(name));
                fit(node);
            };
            model.callback = refresh;
            const configure = node.onConfigure;
            node.onConfigure = function(info) {
                // Old graphs had a numeric retry counter before estimate_only.
                const values = info.widgets_values;
                if (typeof values?.[11] === "number" && typeof values[12] === "boolean") {
                    const restored = values.slice();
                    restored.splice(11, 1);
                    this.widgets.forEach((w, i) => {
                        if (i >= 11 && i < restored.length && w.options?.serialize !== false)
                            w.value = restored[i];
                    });
                    info = {...info, widgets_values: restored};
                }
                configure?.call(this,info);
                // Migrate only the former Auto sentinel. Preserve saved numeric seeds and modes.
                if (info.widgets_values?.[7] === -1 || widget(node, "seed").value === -1)
                    initializeSeed(node);
                refresh();
                const key = model.value?.split(" | ").pop();
                if (key) getCatalog().then(rows => {
                    if (model.value?.split(" | ").pop() !== key) return;
                    const row = rows.find(r => r.key === key && r.modes.includes(mode));
                    if (!row) return display(node, "Model unavailable. Click Change to choose another.");
                    model.summary = optionLabel(row).split(" • ");
                    node.setDirtyCanvas(true);
                }).catch(e => display(node, e.message));
            };
            collapse(widget(node, "estimate_only"), true);
            refresh();
        }
        const menu = node.getExtraMenuOptions;
        node.getExtraMenuOptions = function(canvas, options) {
            const result = menu?.call(this, canvas, options);
            options.push({content: "Crynux AS task report", callback: () => details(this)});
            return result;
        };
        fit(node);
    }
});
