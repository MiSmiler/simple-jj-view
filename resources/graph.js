'use strict';
const vscode = acquireVsCodeApi();
const main = document.querySelector('main');
const state = vscode.getState() || { expanded: [], selected: '', outgoingExpanded: false };
const expanded = new Set(state.expanded);
const groups = new Map();
const cache = new Map();
let outgoingSection = null;
const x = column => 9 + 13 * column;
const lane = color => `lane${color % 6}`;

function element(tag, className, text = '') {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
}

function svg(parent, tag, attributes) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    parent.append(node);
    return node;
}

function draw(button, row, continuation = false) {
    const graph = svg(button, 'svg', { width: x(row.width) - 2, height: 23, 'aria-hidden': true });
    if (continuation) {
        for (const { to, color } of row.bottom) {
            svg(graph, 'path', { d: `M${x(to)} 0V23`, class: lane(color) });
        }
        return;
    }
    function edge({ from, to, color }, y) {
        const a = x(from), b = x(to), mid = y + 5.75;
        svg(graph, 'path', { d: `M${a} ${y}C${a} ${mid} ${b} ${mid} ${b} ${y + 11.5}`, class: lane(color) });
    }
    row.top.forEach(line => edge(line, 0));
    row.bottom.forEach(line => edge(line, 11.5));
    const cx = x(row.column);
    const dot = svg(graph, 'g', { class: lane(row.color), transform: `translate(${cx} 11.5)` });
    if (row.conflict) {
        svg(dot, 'path', { class: 'conflict', d: 'M-4 -4L4 4M4 -4L-4 4' });
    } else if (row.immutable && !row.current) {
        svg(dot, 'path', { class: 'solid', d: 'M0 -5L5 0L0 5L-5 0Z' });
    } else if (row.current || row.parents.length > 1) {
        svg(dot, 'circle', { class: 'ring', r: 5 });
        if (row.parents.length > 1) svg(dot, 'circle', { class: 'solid', r: 2 });
    } else {
        svg(dot, 'circle', { class: 'solid', r: 4 });
    }
}

function select(button, key) {
    main.querySelector('.selected')?.classList.remove('selected');
    button.classList.add('selected');
    state.selected = key;
    vscode.setState(state);
}

const fonts = new Map();

function appendIcon(item, icon) {
    if (icon?.image) {
        const image = element('img', 'file-icon');
        image.alt = '';
        image.onerror = () => image.remove();
        image.src = icon.image;
        item.append(image);
    } else if (icon?.font) {
        if (!fonts.has(icon.font)) {
            const face = new FontFace(`fileIcon${fonts.size}`, `url("${icon.font}")`);
            document.fonts.add(face);
            fonts.set(icon.font, face);
        }
        const face = fonts.get(icon.font);
        const glyph = element('span', 'file-icon', icon.character);
        glyph.setAttribute('aria-hidden', 'true');
        glyph.style.fontFamily = face.family;
        glyph.style.fontSize = icon.size || '16px';
        glyph.style.color = icon.color || 'inherit';
        face.load().catch(() => glyph.remove());
        item.append(glyph);
    }
}

function renderFileEntries(container, files, keyPrefix, options) {
    files.forEach((file, index) => {
        const item = element('button', 'row file');
        const split = file.after.lastIndexOf('/');
        const name = file.after.slice(split + 1);
        const directory = split < 0 ? '' : file.after.slice(0, split);
        const renamed = file.before !== file.after;
        const fileKey = `${keyPrefix}:${file.after}`;
        if (state.selected === fileKey) item.classList.add('selected');
        item.title = renamed ? `${file.before} → ${file.after}` : file.after;
        if (options.row) draw(item, options.row, true);
        else item.classList.add('outgoing-file');
        appendIcon(item, file.icon);
        item.append(element('span', 'filename', name),
            element('span', 'muted directory', renamed ? `← ${file.before}` : directory),
            element('b', `status ${file.status}`, file.status));
        item.onclick = () => {
            select(item, fileKey);
            options.onDiff(index);
        };
        const entry = element('div', 'file-entry');
        entry.append(item);
        if (file.status !== 'D') {
            const openFile = element('button', 'open-file');
            openFile.title = 'Open File';
            openFile.setAttribute('aria-label', `Open File: ${file.after}`);
            openFile.onclick = () => {
                select(item, fileKey);
                options.onOpenFile(index);
            };
            entry.append(openFile);
        }
        container.append(entry);
    });
}

function showFiles(group) {
    const { row, container, button, key } = group;
    const open = expanded.has(key) && !row.empty;
    button.setAttribute('aria-expanded', String(open));
    container.replaceChildren();
    if (!open) return;
    const files = cache.get(row.id);
    if (!files) {
        const placeholder = element('div', 'row');
        draw(placeholder, row, true);
        placeholder.append(element('span', 'muted', 'Loading...'));
        container.append(placeholder);
        vscode.postMessage({ type: 'files', id: row.id });
        return;
    }
    renderFileEntries(container, files, key, {
        row,
        onDiff: index => vscode.postMessage({ type: 'diff', id: row.id, index }),
        onOpenFile: index => vscode.postMessage({ type: 'openFile', id: row.id, index })
    });
}

function showOutgoingFiles() {
    if (!outgoingSection) return;
    const { outgoing, button, container } = outgoingSection;
    const open = Boolean(state.outgoingExpanded);
    button.setAttribute('aria-expanded', String(open));
    button.classList.toggle('expanded', open);
    container.replaceChildren();
    if (!open) return;
    renderFileEntries(container, outgoing.files, 'outgoing', {
        onDiff: index => vscode.postMessage({
            type: 'outgoingDiff', baseId: outgoing.baseId, headId: outgoing.headId, index
        }),
        onOpenFile: index => vscode.postMessage({
            type: 'outgoingOpenFile', baseId: outgoing.baseId, headId: outgoing.headId, index
        })
    });
}

function renderOutgoing(outgoing) {
    const section = element('section', 'outgoing-section');
    const button = element('button', 'row outgoing');
    const key = 'outgoing';
    if (state.selected === key) button.classList.add('selected');
    const changesText = `${outgoing.count} ${outgoing.count === 1 ? 'change' : 'changes'}`;
    const filesText = `${outgoing.files.length} ${outgoing.files.length === 1 ? 'file' : 'files'}`;
    button.title = `Outgoing Changes (${outgoing.baseLabel}..@)\n${changesText}, ${filesText}`;
    const chevron = svg(button, 'svg', { width: 16, height: 16, viewBox: '0 0 16 16', class: 'chevron', 'aria-hidden': true });
    svg(chevron, 'path', { d: 'M6 4L10 8L6 12' });
    button.append(
        element('span', 'subject', 'Outgoing Changes'),
        element('span', 'muted short', outgoing.baseLabel),
        element('span', 'badge', String(outgoing.files.length))
    );
    const container = element('div', 'files');
    outgoingSection = { outgoing, button, container };
    button.onclick = () => {
        state.outgoingExpanded = !state.outgoingExpanded;
        select(button, key);
        showOutgoingFiles();
    };
    section.append(button, container);
    main.append(section);
    showOutgoingFiles();
}

function render(row) {
    const key = row.divergent ? row.id : row.change;
    const button = element('button', 'row change');
    button.dataset.vscodeContext = JSON.stringify({ webviewSection: 'change', commitId: row.id });
    const description = row.title || '(no description set)';
    const title = !row.parents.length ? 'root()' : row.empty ? `(empty) ${description}` : description;
    button.title = row.tooltip;
    if (state.selected === key) button.classList.add('selected');
    if (row.current) button.classList.add('current');
    draw(button, row);
    button.append(element('span', 'subject', `${row.current ? '@ ' : ''}${title}`),
        element('span', 'muted short', row.change.slice(0, 8)));
    if (row.bookmarks.length) button.append(element('span', `bookmark ${lane(row.color)}`, row.bookmarks.join(' · ')));
    const container = element('div', 'files');
    const group = { row, key, button, container };
    groups.set(row.id, group);
    button.onclick = () => {
        if (!row.empty) {
            if (expanded.has(key)) expanded.delete(key);
            else expanded.add(key);
            state.expanded = [...expanded];
            showFiles(group);
        }
        select(button, key);
    };
    main.append(button, container);
    showFiles(group);
}

window.addEventListener('message', ({ data }) => {
    if (data.type === 'icons') {
        cache.clear();
        for (const group of groups.values()) showFiles(group);
        if (outgoingSection && data.outgoingFiles) {
            outgoingSection.outgoing = { ...outgoingSection.outgoing, files: data.outgoingFiles };
            showOutgoingFiles();
        }
    } else if (data.type === 'graph') {
        const scroll = window.scrollY;
        groups.clear();
        outgoingSection = null;
        main.replaceChildren();
        if (data.outgoing) renderOutgoing(data.outgoing);
        if (!data.rows.length) main.append(element('div', 'notice', data.message));
        if (!state.initialized && data.rows.length) {
            const current = data.rows.find(row => row.current);
            if (current) expanded.add(current.divergent ? current.id : current.change);
            state.initialized = true;
            state.expanded = [...expanded];
            vscode.setState(state);
        }
        for (const row of data.rows) render(row);
        for (const id of cache.keys()) if (!groups.has(id)) cache.delete(id);
        window.scrollTo(0, scroll);
    } else if (data.type === 'files' && groups.has(data.id)) {
        cache.set(data.id, data.files);
        showFiles(groups.get(data.id));
    } else if (data.type === 'error' && groups.has(data.id)) {
        groups.get(data.id).container.replaceChildren(element('div', 'notice', data.message));
    }
});
vscode.postMessage({ type: 'ready' });
