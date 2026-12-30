import { el } from "./panel.js";

function localTime(value, full = false) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return "Unavailable";
    const showDate = full || date.toDateString() !== new Date().toDateString();
    return date.toLocaleString(undefined, {dateStyle: showDate ? "medium" : undefined, timeStyle:"medium"});
}

function phase(row) {
    if (row.error || row.status === "failed" || row.phase === "failed") return "Failed";
    if (row.status === "success" || row.phase === "success" || row.cached) return "Completed";
    const value = row.phase || row.status || "queued";
    return value[0].toUpperCase() + value.slice(1);
}

function duration(seconds) {
    if (!(seconds > 0)) return "—";
    const n = Math.ceil(seconds);
    return [Math.floor(n / 3600) + "h", Math.floor(n / 60) % 60 + "m", n % 60 + "s"]
        .filter(part => !part.startsWith("0")).join(" ");
}

function estimateReport({total, items, available}) {
    let text = "Estimate incomplete · View task report";
    if (total != null && items.length) {
        const price = total.toLocaleString() + (total === 1 ? " Credit" : " Credits");
        const times = items.map(item => item.seconds);
        text = price + "  •  " + (times.every(seconds => Number.isFinite(seconds) && seconds > 0)
            ? "~" + duration(Math.max(...times)) + " execution"
            : "Execution time unavailable");
    }
    return {text, items, available, estimate:true};
}

export function taskReport(message, collecting, lastPoll) {
    let data = message;
    if (typeof data === "string") {
        try { data = JSON.parse(data); } catch { return {text:message}; }
    }
    if (data?.request_error) {
        return {text:"Request failed · View details", requestError:data.request_error};
    }
    if (Array.isArray(data?.items)) return estimateReport(data);
    const items = data?.tasks ?? data;
    if (!Array.isArray(items) || !items.length) return {text:"No tasks"};
    const checked = data.last_poll ?? lastPoll;
    const report = {items, collecting, checked, header:checked ? "Last checked: " + localTime(checked) : ""};
    if (collecting && !checked && items.every(row => row.cached && !row.error)) {
        report.loaded = Date.now();
        report.header = "Loaded from local cache · " + localTime(report.loaded);
    }
    const first = items[0];
    if (!collecting) {
        const submitted = items.filter(row => row.id).length;
        const text = items.length === 1 && submitted ? "Task #" + first.id + " submitted" :
            submitted + (submitted === 1 ? " task submitted" : " tasks submitted");
        report.text = text + (submitted < items.length ? " · " + (items.length - submitted) + " failed" : "");
        if (items.some(row => row.submission_code === "model_not_ready")) {
            report.text += " · Model downloading";
        }
    } else if (items.length === 1) {
        const eta = first.estimated_completion_at;
        report.text = (first.id ? "#" + first.id + "  " : "") + phase(first) +
            (eta && phase(first) === "Running" ? " · ETA " + localTime(eta) : "");
    } else {
        const counts = {completed:0, failed:0, running:0, queued:0};
        for (const row of items) {
            const key = phase(row).toLowerCase();
            // Validation, upload and finalization are still in progress.
            counts[Object.hasOwn(counts, key) ? key : "running"]++;
        }
        report.text = Object.entries(counts).filter(([,n]) => n)
            .map(([name,n]) => n + " " + name).join(" · ");
        const done = counts.completed + counts.failed;
        if (done < items.length) report.progress = {done, total:items.length, failed:counts.failed};
    }
    return report;
}

const pageSize = 10;

export function renderReport(root, report, requestedPage) {
    const {items, checked, text, estimate, available, collecting} = report;
    const previous = root.querySelector(".cx-table");
    const pages = Math.max(1, Math.ceil(items.length / pageSize));
    const page = Math.min(pages, Math.max(1, requestedPage ?? Number(previous?.dataset.page ?? 1)));
    const offset = (page - 1) * pageSize;
    const summary = el("div", text, {className:"cx-summary"});
    if (report.loaded) summary.prepend(el("small", "Loaded from local cache · " + localTime(report.loaded, true)));
    if (checked) summary.prepend(el("small", "Last checked: " + localTime(checked, true)));
    if (available?.credits != null) summary.append(el("small", "Balance: " + Number(available.credits).toLocaleString() + " Credits"));
    const table = el("table");
    const head = table.createTHead().insertRow();
    const columns = estimate ? ["#", "Model", "Credits", "Estimated Time", "Ready", "Error"] :
        ["#", "Task ID", "Status"];
    if (collecting) columns.push("Estimated completion");
    const showDetails = !estimate && (collecting || items.some(row => row.error || row.submission_note));
    if (showDetails) columns.push(collecting ? "Error / Note" : "Submission details");
    for (const name of columns) head.append(el("th", name));
    const body = table.createTBody();
    items.slice(offset, offset + pageSize).forEach((row, index) => {
        const i = offset + index;
        const tr = body.insertRow();
        const status = collecting ? phase(row) : row.id ? "Submitted" : "Failed";
        const cells = estimate ? [i+1, row.model, row.credits, duration(row.seconds),
            row.ready == null ? null : row.ready ? "Yes" : "No"] :
            [i+1, row.id, status];
        if (collecting) cells.push(status === "Running" && row.estimated_completion_at
            ? localTime(row.estimated_completion_at, true) : null);
        tr.dataset.status = estimate ? "" : status;
        for (const value of cells) tr.insertCell().textContent = value ?? "—";
        if (estimate || showDetails) {
            const cell = tr.insertCell();
            const failed = !estimate && status === "Failed";
            const code = estimate || failed ? row.error_code : collecting ? null : row.submission_code;
            const note = collecting ? (row.cached ? "Local cache" : null) : row.submission_note;
            cell.textContent = row.error || (failed ? "Task failed." : note || "—");
            if (code) cell.append(el("code", code, {className:"cx-error-code"}));
        }
    });
    const scroll = el("div", null, {className:"cx-table"});
    scroll.dataset.page = String(page);
    const top = previous?.dataset.page === String(page) ? previous.scrollTop : 0;
    const left = previous?.scrollLeft || 0;
    scroll.append(table);
    root.replaceChildren(summary, scroll);
    if (pages > 1) {
        const pager = el("nav", null, {className:"cx-pager"});
        const button = (label, target) => el("button", label, {
            type:"button", disabled:target < 1 || target > pages,
            onclick:() => renderReport(root, report, target)
        });
        pager.append(
            el("span", (offset + 1) + "–" + Math.min(offset + pageSize, items.length) + " of " + items.length),
            button("Previous", page - 1), el("span", page + " / " + pages), button("Next", page + 1)
        );
        root.append(pager);
    }
    scroll.scrollTop = top;
    scroll.scrollLeft = left;
}
