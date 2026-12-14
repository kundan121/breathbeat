// Tracking health: silent-stall watchdog, light check and pause reasons.
// Pure logic, unit-tested in Docker.
//
// Why: in the spike the SDK sometimes stopped sending data with no error
// after a short fps dip, and in dim light the webcam fell to about 17 fps and
// the SDK stopped ("frame rate too low"). The game must notice both, pause
// fairly and tell the player what to do.

'use strict';

class Watchdog {
    constructor(opts = {}) {
        this.stallMs = opts.stallMs ?? 2000;
        this.restartMs = opts.restartMs ?? 8000;
        this.last = null;
    }
    feed(t) { this.last = t; }
    reset() { this.last = null; }
    check(t) {
        if (this.last === null) return { stalled: false, restart: false, sinceMs: NaN };
        const since = t - this.last;
        return { stalled: since >= this.stallMs, restart: since >= this.restartMs, sinceMs: since };
    }
}

// Camera frame rate -> light verdict. The SDK needs 25 fps or more; aim for 30.
function assessLight(fps) {
    if (!Number.isFinite(fps)) return { level: 'unknown', ok: false };
    if (fps >= 27) return { level: 'good', ok: true };
    if (fps >= 24) return { level: 'dim', ok: true };
    return { level: 'dark', ok: false };
}

const VALIDATION_TEXT = {
    NoFaceFound: 'I can\'t see a face. Sit in front of the camera.',
    MultipleFacesFound: 'I can see more than one face. Only the player should be in view.',
    FaceNotCentered: 'Move so your face is in the middle of the camera view.',
    FaceSizeOutOfRange: 'Move a little closer to or further from the camera.',
    TooDark: 'It\'s too dark. Turn on a light in front of you.',
    TooBright: 'It\'s too bright. Avoid a bright window behind or beside you.',
    ChestNotVisible: 'Sit back a little so your shoulders and upper chest are in view.',
    FrameRateTooLow: 'The camera is too slow, usually because the room is dim. Add light in front of you.',
    ExcessiveMotion: 'Try to keep still. Only your breathing should move.',
    FaceTooClose: 'Move back from the camera a little.',
    FaceTooFar: 'Move closer to the camera.',
    FaceTooHigh: 'Your face is too high in the view. Lower the camera or sit up less.',
    FaceTooLow: 'Your face is too low in the view. Raise the camera or sit up.',
    FaceNotForward: 'Face the camera.',
};

// Validation codes that are hints only and should not pause the game.
const SOFT_VALIDATION = new Set(['Ok', 'CameraTuning']);

/**
 * Decide whether play must pause, and why. Highest priority first.
 * s: { stalled, sdkError, validation, validationSinceMs, talking, pauseOnTalk }
 * Returns null (keep playing) or { code, text }.
 */
function pauseReason(s) {
    if (s.sdkError) return { code: 'sdk-error', text: s.sdkError };
    if (s.stalled) return { code: 'stalled', text: 'Tracking paused: the signal stopped. Hold still for a moment; it will restart by itself.' };
    if (s.validation && !SOFT_VALIDATION.has(s.validation) && (s.validationSinceMs ?? 0) >= (s.validationGraceMs ?? 1000)) {
        return { code: 'validation', text: VALIDATION_TEXT[s.validation] || `Tracking paused (${s.validation}).` };
    }
    if (s.pauseOnTalk && s.talking) return { code: 'talking', text: 'Paused while you talk. It carries on when you stop.' };
    return null;
}

module.exports = { Watchdog, assessLight, pauseReason, VALIDATION_TEXT };
