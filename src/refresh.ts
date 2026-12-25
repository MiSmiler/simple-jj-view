export class Refresh {
    private visible = false;
    private focused = true;
    private dirty = true;
    private timer?: NodeJS.Timeout;
    private current?: AbortController;

    constructor(private load: (signal: AbortSignal) => Promise<void>) {}

    private get active() {
        return this.visible && this.focused;
    }

    private update() {
        if (!this.active) clearTimeout(this.timer);
        else if (this.dirty) return this.run();
    }

    setVisible(visible: boolean) {
        this.visible = visible;
        return this.update();
    }

    setFocused(focused: boolean) {
        this.focused = focused;
        return this.update();
    }

    invalidate() {
        this.dirty = true;
        if (!this.active) return;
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
        this.visible = false;
        this.focused = false;
        clearTimeout(this.timer);
        this.current?.abort();
    }
}
