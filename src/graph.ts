import type { Change } from './jj';

export function changeInfo(row: Change): string {
    const title = row.parents.length ? row.title || '(no description set)' : 'root()';
    const flags = [row.current && '@', row.empty && row.parents.length && '(empty)', row.conflict && '(conflict)'];
    return [
        [...flags, title].filter(Boolean).join(' '),
        `Change ID: ${row.change}`,
        `Commit ID: ${row.id}`,
        ...(row.bookmarks.length ? [`Bookmarks: ${row.bookmarks.join(', ')}`] : [])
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
        return { ...row, column, color, width, top, bottom };
    });
}
