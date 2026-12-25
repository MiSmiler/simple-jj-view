import type { Change } from './jj';

function formatAuthor(row: Change): string {
    const name = row.authorName?.trim() || '';
    const email = row.authorEmail?.trim() || '';
    if (name && email) return `${name} <${email}>`;
    return name || email;
}

export function changeInfo(row: Change): string {
    const isRoot = !row.parents.length;
    const title = isRoot ? 'root()' : row.title || '(no description set)';
    const flags = [row.current && '@', row.empty && !isRoot && '(empty)', row.conflict && '(conflict)'];
    const author = isRoot ? '' : formatAuthor(row);
    const status = row.conflict ? 'Conflict' : row.immutable ? 'Immutable' : 'Mutable';
    return [
        [...flags, title].filter(Boolean).join(' '),
        ...(author ? [`Author: ${author}`] : []),
        ...(!isRoot && row.timestamp ? [`Date: ${row.timestamp}`] : []),
        ...(row.bookmarks?.length ? [`Bookmarks: ${row.bookmarks.join(', ')}`] : []),
        `Change ID: ${row.change}`,
        `Commit ID: ${row.id}`,
        `Status: ${status}`
    ].join('\n');
}

type Lane = { target: string; color: number };
type Edge = { from: number; to: number; color: number };

// A lane stays open until its target row, even when another lane targets the same parent.
export function layout(rows: Change[]) {
    const remaining = new Set(rows.map(row => row.id));
    let lanes: Lane[] = [];
    let nextColor = 0;
    return rows.map(row => {
        remaining.delete(row.id);
        const incoming = lanes.findIndex(lane => lane.target === row.id);
        const column = incoming < 0 ? lanes.length : incoming;
        const color = lanes[column]?.color ?? nextColor++;
        const top: Edge[] = [];
        const bottom: Edge[] = [];
        const next: Lane[] = [];

        for (let i = 0; i <= lanes.length; i++) {
            if (i === column) {
                for (const target of row.parents.filter(parent => remaining.has(parent))) {
                    const branch = next.length === column ? color : nextColor++;
                    bottom.push({ from: column, to: next.length, color: branch });
                    next.push({ target, color: branch });
                }
            }
            const lane = lanes[i];
            if (!lane) break;
            const joins = lane.target === row.id;
            top.push({ from: i, to: joins ? column : i, color: lane.color });
            if (!joins) {
                bottom.push({ from: i, to: next.length, color: lane.color });
                next.push(lane);
            }
        }
        const width = Math.max(lanes.length, column + 1, next.length);
        lanes = next;
        return { ...row, tooltip: changeInfo(row), column, color, width, top, bottom };
    });
}
