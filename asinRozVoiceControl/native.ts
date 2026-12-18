/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 asinRoz
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { IpcMainInvokeEvent } from "electron";

/**
 * Unthrottled high-precision timer executed in Electron's Node.js main process.
 * Immune to Chromium's 1000ms background/minimized window timer throttling.
 */
export function sleepExact(_event: IpcMainInvokeEvent, ms: number): Promise<void> {
    const safeMs = Math.max(0, Math.min(Math.round(Number(ms) || 0), 30000));
    return new Promise(resolve => setTimeout(resolve, safeMs));
}
