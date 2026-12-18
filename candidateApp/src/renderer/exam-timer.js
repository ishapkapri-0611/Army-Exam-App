class ExamTimer {
    constructor(duration, onTick, onComplete, isSeconds = false) {
        this.duration = isSeconds ? duration : duration * 60; // convert minutes to seconds if needed
        this.onTick = onTick;
        this.onComplete = onComplete;
        this.interval = null;
        this.totalSeconds = this.duration;
    }

    emitTick() {
        const safeSeconds = Math.max(0, this.totalSeconds);
        const minutes = Math.floor(safeSeconds / 60);
        const seconds = safeSeconds % 60;

        // Amber warning under 5 minutes (<= 300s), pulsing red under 1 minute (<= 60s)
        const isWarning = safeSeconds <= 300 && safeSeconds > 60;
        const isBlinking = safeSeconds <= 60;
        const isCritical = safeSeconds <= 60;

        this.onTick({
            minutes,
            seconds,
            isWarning,
            isBlinking,
            isCritical,
            totalSeconds: safeSeconds
        });
    }

    start() {
        this.emitTick();
        this.interval = setInterval(() => {
            this.totalSeconds--;
            this.emitTick();

            if (this.totalSeconds <= 0) {
                this.destroy();
                this.onComplete();
            }
        }, 1000);
    }

    destroy() {
        if (this.interval) {
            clearInterval(this.interval);
            this.interval = null;
        }
    }
}
