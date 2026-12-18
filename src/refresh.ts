export class Refresh {
    private visible = false;
    private dirty = true;
    private timer?: NodeJS.Timeout;
    private current?: AbortController;

    constructor(private load: (signal: AbortSignal) => Promise<void>) {}

    setVisible(visible: boolean) {
        this.visible = visible;
        if (!visible) clearTimeout(this.timer);
        else if (this.dirty) return this.run();
    }

    invalidate() {
        this.dirty = true;
        if (!this.visible) return;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.run(), 250);
    }

    run() {
        clearTimeout(this.timer);
        this.dirty = false;
        this.current?.abort();
        this.current = new AbortController();
        return this.load(this.current.signal);
    }

    dispose() {
        this.setVisible(false);
        this.current?.abort();
    }
}
