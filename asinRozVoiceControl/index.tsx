/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 asinRoz
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addGlobalContextMenuPatch, removeGlobalContextMenuPatch } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { classes } from "@utils/misc";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import type { Channel, ToastVariant, User } from "@vencord/discord-types";
import { findByPropsLazy, findStoreLazy } from "@webpack";
import {
    AuthenticationStore,
    ChannelStore,
    ColorPicker,
    createRoot,
    FluxDispatcher,
    GuildChannelStore,
    Menu,
    PermissionsBits,
    React,
    RestAPI,
    SelectedChannelStore,
    showToast as showDiscordToast,
    Slider,
    UserStore
} from "@webpack/common";
import { copyToClipboard } from "@utils/clipboard";
import type { PropsWithChildren, SVGProps } from "react";
import type { Root } from "react-dom/client";
import { settings as followUserSettings } from "../FollowUser";
import { getActiveClearDMTargets, stopClearDM } from "../clearDM";

interface IconProps extends SVGProps<SVGSVGElement> {
    className?: string;
    height?: string | number;
    width?: string | number;
}

interface BaseIconProps extends IconProps {
    viewBox: string;
}

interface VoiceState {
    userId: string;
    guildId?: string | null;
    channelId?: string | null;
    oldChannelId?: string | null;
    mute?: boolean;
    deaf?: boolean;
    seq?: number;
    updatedAt?: number;
}

interface VoiceStateStore {
    getAllVoiceStates(): Record<string, Record<string, VoiceState>>;
}

type ActionId = "disconnect" | "mute" | "deafen";
type ProtectionId = "muteProtection" | "deafenProtection" | "moveProtection" | "disconnectProtection";

interface VoiceAction {
    id: ActionId;
    label: string;
    key: "disconnectUserId" | "muteUserId" | "deafenUserId";
    permission: bigint;
    body: Record<string, unknown>;
    undoBody?: Record<string, unknown>;
    successMsg: string;
    undoSuccessMsg?: string;
}

interface ActiveTarget {
    actionId: ActionId;
    userId: string;
    label?: string;
    avatarUrl?: string;
}

interface ProtectionAction {
    id: ProtectionId;
    label: string;
    body: Record<string, unknown>;
    successMsg: string;
}

interface ActiveProtectionTarget {
    protectionId: ProtectionId;
    userId: string;
    label?: string;
    avatarUrl?: string;
}

interface ActiveFollowTarget {
    userId: string;
    label?: string;
    avatarUrl?: string;
}

interface ActiveTetherTarget {
    userId: string;
    label?: string;
    avatarUrl?: string;
}

interface ActiveWhitelistTarget {
    userId: string;
    label?: string;
    avatarUrl?: string;
}

interface ActiveShakeTarget {
    userId: string;
    guildId: string;
    label?: string;
    avatarUrl?: string;
    durationSeconds: number;
    startedAt: number;
    expiresAt: number;
}

interface ActiveRoomTarget {
    channelId: string;
    guildId: string;
    channelName?: string;
}

interface FloatingPanelPosition {
    x: number;
    y: number;
}

export const settings = definePluginSettings({
    disconnectUserId: { type: OptionType.STRING, description: "", hidden: true, default: "" },
    muteUserId: { type: OptionType.STRING, description: "", hidden: true, default: "" },
    deafenUserId: { type: OptionType.STRING, description: "", hidden: true, default: "" },
    targetsJson: { type: OptionType.STRING, description: "", hidden: true, default: "[]" },
    protectionTargetsJson: { type: OptionType.STRING, description: "", hidden: true, default: "[]" },
    protectedRoomsJson: { type: OptionType.STRING, description: "", hidden: true, default: "[]" },
    mutedRoomsJson: { type: OptionType.STRING, description: "", hidden: true, default: "[]" },
    tetherTargetsJson: { type: OptionType.STRING, description: "", hidden: true, default: "[]" },
    whitelistJson: { type: OptionType.STRING, description: "", hidden: true, default: "[]" },
    floatingPanelPositionJson: { type: OptionType.STRING, description: "", hidden: true, default: "{\"x\":24,\"y\":120}" },
    floatingPanelCollapsed: { type: OptionType.BOOLEAN, description: "", hidden: true, default: false },
    panelBackgroundColor: { type: OptionType.STRING, description: "", hidden: true, default: "111214" },
    panelBackgroundOpacity: { type: OptionType.NUMBER, description: "", hidden: true, default: 95 },
    autoRemoveSelfMute: {
        type: OptionType.BOOLEAN,
        description: "Biri seni sunucuda susturursa otomatik geri kaldir",
        hidden: true,
        default: false
    },
    autoRemoveSelfDeafen: {
        type: OptionType.BOOLEAN,
        description: "Biri senin kulakligini kapatirsa otomatik geri ac",
        hidden: true,
        default: false
    },
    keepMuteOnLeave: {
        type: OptionType.BOOLEAN,
        description: "Susturulan veya kulaklığı kapatılan kullanıcı odadan çıkınca takibi koru (kapalıysa odadan çıktığında otomatik kaldırır)",
        default: false
    },
    showAutoToasts: {
        type: OptionType.BOOLEAN,
        description: "Otomatik susturma ve koruma müdahalelerinde bildirim (toast) göster",
        default: true
    },
    shieldKeybind: {
        type: OptionType.STRING,
        description: "Tam Anti-Bot Kalkanı hızlı aç/kapat kısayol tuşu (Örnek: F8 veya Ctrl+Shift+K - boş bırakılırsa kapalı)",
        default: ""
    }
});

const VoiceStateStore: VoiceStateStore = findStoreLazy("VoiceStateStore");
const SuperPropertiesModule = findByPropsLazy("getSuperPropertiesBase64");
const ChannelActions: {
    disconnect?: () => void;
    selectVoiceChannel?: (channelId: string | null) => void;
} = findByPropsLazy("disconnect", "selectVoiceChannel");

const Native = (VencordNative?.pluginHelpers?.asinRozVoiceControl as PluginNative<typeof import("./native")> | undefined);

let quickPanelNode: HTMLDivElement | null = null;
let quickPanelRoot: Root | null = null;
let quickPanelObserver: MutationObserver | null = null;
let quickPanelInterval: ReturnType<typeof setInterval> | null = null;
let watchdogRunning = false;
let globalVoiceSeq = 0;
let ewmaRttMs = 45;

interface GuildBucketState {
    remaining: number;
    resetAt: number;
    extraMarginMs: number;
    wakeScheduled: boolean;
    waitingUsers: Set<string>;
}

interface MemberPatchQueueEntry {
    inFlightCount: number;
    pendingBody: Record<string, unknown> | null;
    pendingToast: string | null;
    pendingIsAuto: boolean;
    pendingIsProtection: boolean;
    pendingSeq: number;
    lastDispatchedSeq: number;
    lastDispatchedAt: number;
    lastDispatchedBodyKey: string;
    lastSuccessAt: number;
}

const guildBuckets = new Map<string, GuildBucketState>();
const memberPatchQueues = new Map<string, MemberPatchQueueEntry>();
const latestVoiceStates = new Map<string, VoiceState>();
const lastRawEventSignature = new Map<string, { sig: string; at: number; }>();
const forbiddenGuildUntil = new Map<string, number>();
const lastAutoToastAt = new Map<string, number>();
const lockedChannelByUser = new Map<string, { guildId: string; channelId: string; }>();
const seenInVoiceUsers = new Set<string>();
let lastMyVoiceChannelId: string | null = null;
let lastManualDisconnectAt = 0;
let lastAutoReconnectAt = 0;
let blockedAttackCount = 0;
const defaultPanelBackgroundColor = "111214";
const panelColorPresets = [
    "#111214", "#1E1F22", "#2B2D31", "#0B1020", "#18231B",
    "#231A1A", "#1A2030", "#251B2E", "#12303A", "#332414",
    "#3A1D2D", "#16352B", "#27324A", "#3A2D18", "#202020"
];

const actions: VoiceAction[] = [
    {
        id: "disconnect",
        label: "Baglantiyi Kes",
        key: "disconnectUserId",
        permission: PermissionsBits.MOVE_MEMBERS,
        body: { channel_id: null },
        successMsg: "Kullanici baglantidan atildi"
    },
    {
        id: "mute",
        label: "Sustur",
        key: "muteUserId",
        permission: PermissionsBits.MUTE_MEMBERS,
        body: { mute: true },
        undoBody: { mute: false },
        successMsg: "Kullanici susturuldu",
        undoSuccessMsg: "Kullanicinin susturmasi kaldirildi"
    },
    {
        id: "deafen",
        label: "Kulakligi Kapat",
        key: "deafenUserId",
        permission: PermissionsBits.DEAFEN_MEMBERS,
        body: { deaf: true },
        undoBody: { deaf: false },
        successMsg: "Kullanicinin kulakligi kapatildi",
        undoSuccessMsg: "Kullanicinin kulakligi acildi"
    }
];

const protections: ProtectionAction[] = [
    {
        id: "muteProtection",
        label: "Sustur Korumasi",
        body: { mute: false },
        successMsg: "Sustur korumasi aninda kaldirdi"
    },
    {
        id: "deafenProtection",
        label: "Kulaklik Korumasi",
        body: { deaf: false },
        successMsg: "Kulaklik korumasi aninda acti"
    },
    {
        id: "moveProtection",
        label: "Tasima Korumasi (Kanal Kilidi)",
        body: {},
        successMsg: "Tasima korumasi odaya geri cekti"
    },
    {
        id: "disconnectProtection",
        label: "Atilma Korumasi (Oto Geri Gir)",
        body: {},
        successMsg: "Atilma korumasi odaya geri baglandi"
    }
];

function Icon({ height = 24, width = 24, className, children, viewBox, ...svgProps }: PropsWithChildren<BaseIconProps>) {
    return (
        <svg className={classes(className, "vc-icon")} role="img" width={width} height={height} viewBox={viewBox} {...svgProps}>
            {children}
        </svg>
    );
}

function VoiceControlIcon(props: IconProps) {
    return (
        <Icon {...props} viewBox="0 -960 960 960">
            <path fill="currentColor" d="M480-120 120-360l360-240 360 240-360 240Zm0-96 216-144-216-144-216 144 216 144Zm0-384L120-840l360-240 360 240-360 240Zm0-96 216-144-216-144-216 144 216 144Z" />
        </Icon>
    );
}

const Toasts = {
    Type: {
        SUCCESS: "success" as ToastVariant,
        FAILURE: "critical" as ToastVariant,
        INFO: "default" as ToastVariant
    }
} as const;

const Forms = {
    FormSection: ({ title, children }: PropsWithChildren<{ title?: string }>) => (
        <section style={{ marginBottom: 16 }}>
            {title && <Heading tag="h4" style={{ marginBottom: 8 }}>{title}</Heading>}
            {children}
        </section>
    ),
    FormTitle: ({ tag = "h5", style, children }: PropsWithChildren<{ tag?: "h4" | "h5"; style?: React.CSSProperties }>) => (
        <Heading tag={tag} style={style}>{children}</Heading>
    ),
    FormText: ({ style, children }: PropsWithChildren<{ style?: React.CSSProperties }>) => (
        <Paragraph style={style}>{children}</Paragraph>
    )
};

function showToast(message: string, type: ToastVariant = Toasts.Type.SUCCESS) {
    showDiscordToast({ text: message, variant: type });
}

function canUseVoiceControl() {
    return true;
}

function normalizePanelColor(value: string | null | undefined) {
    const color = (value || defaultPanelBackgroundColor).trim().replace(/^#/, "");
    return /^[0-9a-f]{6}$/i.test(color) ? color : defaultPanelBackgroundColor;
}

function getPanelBackgroundColor() {
    const color = normalizePanelColor(settings.store.panelBackgroundColor);
    const opacity = Math.min(Math.max(settings.store.panelBackgroundOpacity ?? 95, 15), 100) / 100;
    const red = parseInt(color.slice(0, 2), 16);
    const green = parseInt(color.slice(2, 4), 16);
    const blue = parseInt(color.slice(4, 6), 16);

    return `rgba(${red}, ${green}, ${blue}, ${opacity})`;
}

function getPanelSolidColor() {
    return `#${normalizePanelColor(settings.store.panelBackgroundColor)}`;
}

function setPanelBackgroundColor(color: number) {
    settings.store.panelBackgroundColor = color.toString(16).padStart(6, "0");
}

function clampPanelPosition(position: FloatingPanelPosition): FloatingPanelPosition {
    const maxX = Math.max(8, window.innerWidth - 300);
    const maxY = Math.max(8, window.innerHeight - 120);

    return {
        x: Math.min(Math.max(8, position.x), maxX),
        y: Math.min(Math.max(8, position.y), maxY)
    };
}

function getFloatingPanelPosition() {
    try {
        const position = JSON.parse(settings.store.floatingPanelPositionJson || "{}") as FloatingPanelPosition;
        if (typeof position.x === "number" && typeof position.y === "number")
            return clampPanelPosition(position);
    } catch { }

    return clampPanelPosition({ x: 24, y: 120 });
}

function setFloatingPanelPosition(position: FloatingPanelPosition) {
    settings.store.floatingPanelPositionJson = JSON.stringify(clampPanelPosition(position));
}

function setFloatingPanelCollapsed(collapsed: boolean) {
    settings.store.floatingPanelCollapsed = collapsed;
}

function getGuildId(channel: Channel | null | undefined) {
    return (channel as any)?.guild_id ?? (channel as any)?.guildId ?? null;
}

function resolveGuildIdFromState(state: VoiceState | null | undefined): string | null {
    if (!state) return null;
    if (state.guildId) return state.guildId;
    if (!state.channelId) return null;
    return getGuildId(ChannelStore.getChannel(state.channelId));
}

function getStoreVoiceState(userId: string): VoiceState | null {
    const states = VoiceStateStore.getAllVoiceStates();
    for (const [guildKey, guildStates] of Object.entries(states ?? {})) {
        const state = guildStates?.[userId];
        if (state && state.channelId) {
            return {
                ...state,
                guildId: state.guildId ?? (guildKey !== "@me" ? guildKey : getGuildId(ChannelStore.getChannel(state.channelId)))
            };
        }
    }
    return null;
}

function getVoiceState(userId: string): VoiceState | null {
    const shadow = latestVoiceStates.get(userId);
    if (shadow && shadow.channelId) {
        return shadow;
    }
    const fromStore = getStoreVoiceState(userId);
    if (fromStore) {
        latestVoiceStates.set(userId, fromStore);
    }
    return fromStore;
}

function showAutoToast(key: string, message: string, type: ToastVariant = Toasts.Type.SUCCESS) {
    if (!settings.store.showAutoToasts) return;
    const now = Date.now();
    if (now - (lastAutoToastAt.get(key) ?? 0) < 1600) return;
    lastAutoToastAt.set(key, now);
    showToast(message, type);
}

function sleepUnthrottled(ms: number): Promise<void> {
    const safeMs = Math.max(0, Math.round(ms));
    if (safeMs === 0) return Promise.resolve();
    if (Native && typeof Native.sleepExact === "function" && (document.hidden || safeMs >= 15)) {
        return Native.sleepExact(safeMs).catch(() => new Promise(r => setTimeout(r, safeMs)));
    }
    return new Promise(r => setTimeout(r, safeMs));
}

function getApiBaseUrl(): string {
    const envEp: string | undefined = (window as any)?.GLOBAL_ENV?.API_ENDPOINT;
    const version = (window as any)?.GLOBAL_ENV?.API_VERSION ?? 9;
    if (envEp) {
        const normalized = envEp.startsWith("//")
            ? `${window.location.protocol}${envEp}`
            : envEp.startsWith("/")
                ? `${window.location.origin}${envEp}`
                : envEp;
        return `${normalized.replace(/\/$/, "")}/v${version}`;
    }
    return `${window.location.origin}/api/v${version}`;
}

function getGuildBucket(guildId: string): GuildBucketState {
    let bucket = guildBuckets.get(guildId);
    if (!bucket) {
        bucket = {
            remaining: 5,
            resetAt: 0,
            extraMarginMs: 8,
            wakeScheduled: false,
            waitingUsers: new Set()
        };
        guildBuckets.set(guildId, bucket);
    }
    return bucket;
}

interface FastPatchResult {
    ok: boolean;
    status: number;
    code?: number;
    retryAfterMs?: number;
    remaining?: number;
    resetAfterMs?: number;
    aborted?: boolean;
}

/**
 * Direct same-origin HTTP/2-QUIC fetch to Discord API.
 * Completely bypasses Discord's HTTPUtils / RestAPI 1s->60s exponential backoff freeze queue!
 */
async function fastRawMemberPatch(guildId: string, userId: string, body: Record<string, unknown>, timeoutMs = 2200): Promise<FastPatchResult> {
    const token: string | undefined = (AuthenticationStore as any)?.getToken?.();
    if (!token) {
        try {
            await RestAPI.patch({
                url: `/guilds/${guildId}/members/${userId}`,
                body,
                // @ts-ignore Discord HTTPUtils flag to never block inside its internal rate-limit queue
                failImmediatelyWhenRateLimited: true
            });
            return { ok: true, status: 200 };
        } catch (err: any) {
            const retrySec = Number(err?.body?.retry_after ?? err?.retryAfter ?? 0);
            return {
                ok: false,
                status: Number(err?.status ?? 0),
                code: err?.body?.code,
                retryAfterMs: retrySec > 0 ? retrySec * 1000 : undefined
            };
        }
    }

    const headers: Record<string, string> = {
        "Authorization": token,
        "Content-Type": "application/json",
        "X-Discord-Locale": navigator.language || "tr"
    };

    try {
        const superProps: string | null | undefined = SuperPropertiesModule?.getSuperPropertiesBase64?.();
        if (superProps) headers["X-Super-Properties"] = superProps;
        const fp: string | null | undefined = (AuthenticationStore as any)?.getFingerprint?.();
        if (fp) headers["X-Fingerprint"] = fp;
    } catch { }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const reqStart = performance.now();

    try {
        const res = await window.fetch(`${getApiBaseUrl()}/guilds/${guildId}/members/${userId}`, {
            method: "PATCH",
            headers,
            body: JSON.stringify(body),
            signal: controller.signal,
            cache: "no-store"
        });

        const rtt = performance.now() - reqStart;
        if (rtt > 2 && rtt < 1500) {
            ewmaRttMs = ewmaRttMs * 0.7 + rtt * 0.3;
        }

        const remHeader = res.headers.get("x-ratelimit-remaining");
        const resetAfterHeader = res.headers.get("x-ratelimit-reset-after");
        const remaining = remHeader !== null && remHeader !== "" ? Number(remHeader) : undefined;
        const resetAfterMs = resetAfterHeader !== null && resetAfterHeader !== "" ? Number(resetAfterHeader) * 1000 : undefined;

        if (res.ok) {
            return {
                ok: true,
                status: res.status,
                remaining: Number.isFinite(remaining) ? remaining : undefined,
                resetAfterMs: Number.isFinite(resetAfterMs) ? resetAfterMs : undefined
            };
        }

        let jsonBody: any = null;
        try {
            jsonBody = await res.json();
        } catch { }

        let retryAfterMs: number | undefined;
        if (jsonBody && typeof jsonBody.retry_after === "number" && jsonBody.retry_after > 0) {
            retryAfterMs = jsonBody.retry_after * 1000;
        } else if (Number.isFinite(resetAfterMs) && (resetAfterMs as number) > 0) {
            retryAfterMs = resetAfterMs;
        } else {
            const raHeader = res.headers.get("retry-after");
            if (raHeader) {
                const parsed = Number(raHeader);
                if (Number.isFinite(parsed) && parsed > 0) retryAfterMs = parsed * 1000;
            }
        }

        return {
            ok: false,
            status: res.status,
            code: jsonBody?.code,
            retryAfterMs,
            remaining: Number.isFinite(remaining) ? remaining : undefined,
            resetAfterMs: Number.isFinite(resetAfterMs) ? resetAfterMs : undefined
        };
    } catch (err: any) {
        return {
            ok: false,
            status: 0,
            aborted: err?.name === "AbortError"
        };
    } finally {
        clearTimeout(timer);
    }
}

function scheduleGuildBucketWakeup(guildId: string, bucket: GuildBucketState) {
    if (bucket.wakeScheduled) return;
    bucket.wakeScheduled = true;

    const now = performance.now();
    // Account for one-way network transit so our request arrives right as Discord's bucket resets
    const leadMs = bucket.extraMarginMs <= 12 ? Math.min(ewmaRttMs * 0.32, 22) : 0;
    const waitMs = Math.max(12, bucket.resetAt - now - leadMs + bucket.extraMarginMs);

    void sleepUnthrottled(waitMs).then(() => {
        bucket.wakeScheduled = false;
        if (performance.now() >= bucket.resetAt - 30) {
            bucket.remaining = Math.max(bucket.remaining, 1);
        }

        const users = Array.from(bucket.waitingUsers);
        bucket.waitingUsers.clear();

        for (const uid of users) {
            const queueKey = `${guildId}:${uid}`;
            const entry = memberPatchQueues.get(queueKey);
            // Re-evaluate live state first so we only send what is STILL needed right now
            reconcileUserVoiceState(uid, undefined, false);
            if (entry?.pendingBody) {
                void drainMemberPatchQueue(guildId, uid, queueKey, entry);
            }
        }
    });
}

function enqueueMemberPatch(
    guildId: string,
    userId: string,
    body: Record<string, unknown>,
    successMsg: string,
    options: { isAuto?: boolean; manualForce?: boolean; isProtection?: boolean; stateSeq?: number; } = {}
): Promise<boolean> {
    if (!canUseVoiceControl()) return Promise.resolve(false);

    const isAuto = options.isAuto ?? false;
    const manualForce = options.manualForce ?? false;
    const isProtection = options.isProtection ?? false;
    const stateSeq = options.stateSeq ?? globalVoiceSeq;
    const queueKey = `${guildId}:${userId}`;

    if (manualForce) {
        forbiddenGuildUntil.delete(guildId);
    } else if (isAuto) {
        const blockedUntil = forbiddenGuildUntil.get(guildId) ?? 0;
        if (blockedUntil > Date.now()) {
            return Promise.resolve(false);
        }
    }

    let entry = memberPatchQueues.get(queueKey);
    if (!entry) {
        entry = {
            inFlightCount: 0,
            pendingBody: null,
            pendingToast: null,
            pendingIsAuto: isAuto,
            pendingIsProtection: isProtection,
            pendingSeq: stateSeq,
            lastDispatchedSeq: -1,
            lastDispatchedAt: 0,
            lastDispatchedBodyKey: "",
            lastSuccessAt: 0
        };
        memberPatchQueues.set(queueKey, entry);
    }

    const now = performance.now();
    const mergedBody = { ...(entry.pendingBody ?? {}), ...body };
    const bodyKey = JSON.stringify(mergedBody);

    // Deduplicate identical automated trigger for the EXACT same Gateway event sequence
    if (
        !manualForce &&
        stateSeq === entry.lastDispatchedSeq &&
        bodyKey === entry.lastDispatchedBodyKey &&
        (entry.inFlightCount > 0 || (now - entry.lastDispatchedAt) < 170)
    ) {
        return Promise.resolve(true);
    }

    entry.pendingBody = mergedBody;
    entry.pendingToast = successMsg;
    entry.pendingIsAuto = entry.pendingIsAuto && isAuto;
    entry.pendingIsProtection = entry.pendingIsProtection || isProtection;
    entry.pendingSeq = Math.max(entry.pendingSeq, stateSeq);

    const bucket = getGuildBucket(guildId);
    const bucketLocked = bucket.remaining <= 0 && now < bucket.resetAt;
    if (bucketLocked) {
        bucket.waitingUsers.add(userId);
        scheduleGuildBucketWakeup(guildId, bucket);
        return Promise.resolve(true);
    }

    // Allow up to 2 parallel in-flight shots for active protection when a brand-new bot attack packet arrives!
    const canParallelProtectionShot =
        entry.pendingIsProtection &&
        entry.inFlightCount === 1 &&
        entry.pendingSeq > entry.lastDispatchedSeq &&
        (now - entry.lastDispatchedAt) >= 16 &&
        bucket.remaining > 0;

    if (entry.inFlightCount === 0 || canParallelProtectionShot) {
        return drainMemberPatchQueue(guildId, userId, queueKey, entry);
    }

    return Promise.resolve(true);
}

async function drainMemberPatchQueue(
    guildId: string,
    userId: string,
    queueKey: string,
    entry: MemberPatchQueueEntry
): Promise<boolean> {
    if (!entry.pendingBody) return false;

    const bucket = getGuildBucket(guildId);
    const now = performance.now();

    if (bucket.remaining <= 0 && now < bucket.resetAt) {
        bucket.waitingUsers.add(userId);
        scheduleGuildBucketWakeup(guildId, bucket);
        return false;
    }

    const bodyToSend = entry.pendingBody;
    const toastMsg = entry.pendingToast;
    const isAuto = entry.pendingIsAuto;
    const isProtection = entry.pendingIsProtection;
    const sentSeq = entry.pendingSeq;
    const bodyKey = JSON.stringify(bodyToSend);

    entry.pendingBody = null;
    entry.pendingToast = null;
    entry.pendingIsAuto = true;
    entry.pendingIsProtection = false;
    entry.lastDispatchedSeq = sentSeq;
    entry.lastDispatchedAt = now;
    entry.lastDispatchedBodyKey = bodyKey;
    entry.inFlightCount++;

    if (bucket.remaining > 0) {
        bucket.remaining--;
    }

    try {
        const res = await fastRawMemberPatch(guildId, userId, bodyToSend);
        const respNow = performance.now();

        if (typeof res.remaining === "number") {
            bucket.remaining = res.remaining;
        }
        if (typeof res.resetAfterMs === "number" && res.resetAfterMs > 0) {
            bucket.resetAt = respNow + res.resetAfterMs;
        }

        if (res.ok) {
            forbiddenGuildUntil.delete(guildId);
            entry.lastSuccessAt = respNow;
            bucket.extraMarginMs = Math.max(6, bucket.extraMarginMs - 3);
            if (isProtection) {
                blockedAttackCount++;
            }

            if (toastMsg) {
                if (isAuto) {
                    showAutoToast(`${queueKey}:${toastMsg}`, toastMsg, Toasts.Type.SUCCESS);
                } else {
                    showToast(toastMsg, Toasts.Type.SUCCESS);
                }
            }
            return true;
        }

        if (res.status === 429) {
            // Precision exact retry — NEVER give up while protection is active and NEVER multiply with exponential backoff!
            const retryMs = res.retryAfterMs ?? res.resetAfterMs ?? 250;
            bucket.remaining = 0;
            bucket.resetAt = Math.max(bucket.resetAt, respNow + retryMs);
            bucket.extraMarginMs = Math.min(35, bucket.extraMarginMs + 6);
            bucket.waitingUsers.add(userId);

            // Re-queue if this was a manual action; auto protections/targets will also be re-checked against live state on wakeup
            if (!isAuto) {
                entry.pendingBody = { ...bodyToSend, ...(entry.pendingBody ?? {}) };
                entry.pendingToast = entry.pendingToast ?? toastMsg;
                entry.pendingIsAuto = false;
                entry.pendingIsProtection = isProtection;
            }

            scheduleGuildBucketWakeup(guildId, bucket);
            return false;
        }

        if (res.status === 403) {
            forbiddenGuildUntil.set(guildId, Date.now() + 6000);
        }

        if (!isAuto && res.code !== 40032 && !res.aborted) {
            const labelStatus = res.status || res.code || "bilinmiyor";
            showToast(`Islem basarisiz (${labelStatus})`, Toasts.Type.FAILURE);
        }
        return false;
    } finally {
        entry.inFlightCount = Math.max(0, entry.inFlightCount - 1);

        // If a newer state or pending patch arrived while we were in flight, drain immediately!
        if (entry.pendingBody) {
            void drainMemberPatchQueue(guildId, userId, queueKey, entry);
        } else {
            const current = latestVoiceStates.get(userId);
            if (current && (current.seq ?? 0) > sentSeq) {
                reconcileUserVoiceState(userId, current, false);
            }
        }
    }
}

async function patchGuildMember(guildId: string, userId: string, body: Record<string, unknown>, successMsg: string, isAuto = false) {
    await enqueueMemberPatch(guildId, userId, body, successMsg, { isAuto, manualForce: !isAuto });
}

function runAction(action: VoiceAction, userId: string, silentIfNotInVoice = false) {
    const state = getVoiceState(userId);
    const channelId = state?.channelId;
    if (!channelId) {
        if (!silentIfNotInVoice)
            showToast("Kullanici ses kanalinda degil", Toasts.Type.FAILURE);
        return;
    }

    const guildId = resolveGuildIdFromState(state);
    if (!guildId) {
        if (!silentIfNotInVoice)
            showToast("Ses kanalinin sunucusu bulunamadi", Toasts.Type.FAILURE);
        return;
    }

    void enqueueMemberPatch(guildId, userId, action.body, action.successMsg, {
        isAuto: silentIfNotInVoice,
        manualForce: !silentIfNotInVoice
    });
}

async function pullUserToMyVoiceChannel(user: User) {
    const myVoiceChannelId = SelectedChannelStore.getVoiceChannelId();
    if (!myVoiceChannelId) {
        showToast("Bir ses kanalinda degilsiniz", Toasts.Type.FAILURE);
        return;
    }

    const myChannel = ChannelStore.getChannel(myVoiceChannelId);
    const myGuildId = getGuildId(myChannel);
    if (!myGuildId) {
        showToast("Bulundugunuz ses kanalinin sunucusu bulunamadi", Toasts.Type.FAILURE);
        return;
    }

    const userState = getVoiceState(user.id);
    if (!userState || !userState.channelId) {
        showToast("Kullanici herhangi bir ses kanalinda degil", Toasts.Type.FAILURE);
        return;
    }

    const userChannel = ChannelStore.getChannel(userState.channelId);
    const userGuildId = getGuildId(userChannel);
    if (userGuildId !== myGuildId) {
        showToast("Kullanici sizinle ayni sunucudaki bir ses kanalinda degil", Toasts.Type.FAILURE);
        return;
    }

    if (userState.channelId === myVoiceChannelId) {
        showToast("Kullanici zaten sizin ses kanalinizda", Toasts.Type.INFO);
        return;
    }

    const targetLabel = (user as any)?.globalName || user.username;
    await patchGuildMember(
        myGuildId,
        user.id,
        { channel_id: myVoiceChannelId },
        `${targetLabel} yaniniza cekildi`
    );
}

function stopAction(action: VoiceAction, userId: string) {
    removeTarget(action, userId);

    if (!action.undoBody) {
        showToast("Takip kapatildi");
        return;
    }

    const state = getVoiceState(userId);
    const channelId = state?.channelId;
    if (!channelId) {
        showToast("Takip kapatildi");
        return;
    }

    const channel = ChannelStore.getChannel(channelId);
    const guildId = getGuildId(channel);
    if (!guildId) {
        showToast("Takip kapatildi");
        return;
    }

    void patchGuildMember(guildId, userId, action.undoBody, action.undoSuccessMsg ?? "Islem geri alindi");
}

function getUserLabel(userId: string) {
    const user = UserStore.getUser(userId);
    return (user as any)?.globalName || user?.username || userId;
}

function getTargetLabel(target: { userId: string; label?: string; }) {
    return target.label || getUserLabel(target.userId);
}

function getUserAvatarUrl(user: User | undefined, size = 64) {
    return user?.getAvatarURL?.(void 0, size, false) ?? "";
}

function getTargetAvatarUrl(target: { userId: string; avatarUrl?: string; }, size = 64) {
    const user = UserStore.getUser(target.userId);
    return getUserAvatarUrl(user, size) || target.avatarUrl || "";
}

let cachedTargetsRaw: string | null = null;
let cachedLegacyKey = "";
let cachedTargetsList: ActiveTarget[] = [];
const targetsByUserMap = new Map<string, Set<ActionId>>();

let cachedProtectionsRaw: string | null = null;
let cachedProtectionsList: ActiveProtectionTarget[] = [];
const protectionsByUserMap = new Map<string, Set<ProtectionId>>();

let cachedTethersRaw: string | null = null;
let cachedTethersList: ActiveTetherTarget[] = [];
const tetherUsersSet = new Set<string>();

function rebuildTargetsIndex(list: ActiveTarget[]) {
    targetsByUserMap.clear();
    for (const item of list) {
        let set = targetsByUserMap.get(item.userId);
        if (!set) {
            set = new Set();
            targetsByUserMap.set(item.userId, set);
        }
        set.add(item.actionId);
    }
}

function rebuildProtectionsIndex(list: ActiveProtectionTarget[]) {
    protectionsByUserMap.clear();
    for (const item of list) {
        let set = protectionsByUserMap.get(item.userId);
        if (!set) {
            set = new Set();
            protectionsByUserMap.set(item.userId, set);
        }
        set.add(item.protectionId);
    }
}

function rebuildTethersIndex(list: ActiveTetherTarget[]) {
    tetherUsersSet.clear();
    for (const item of list) {
        tetherUsersSet.add(item.userId);
    }
}

let cachedWhitelistRaw: string | null = null;
let cachedWhitelistList: ActiveWhitelistTarget[] = [];
const whitelistUsersSet = new Set<string>();

let cachedProtectedRoomsRaw: string | null = null;
let cachedProtectedRoomsList: ActiveRoomTarget[] = [];
const protectedRoomIdsSet = new Set<string>();

let cachedMutedRoomsRaw: string | null = null;
let cachedMutedRoomsList: ActiveRoomTarget[] = [];
const mutedRoomIdsSet = new Set<string>();

function rebuildProtectedRoomsIndex(list: ActiveRoomTarget[]) {
    protectedRoomIdsSet.clear();
    for (const room of list) {
        protectedRoomIdsSet.add(room.channelId);
    }
}

function rebuildMutedRoomsIndex(list: ActiveRoomTarget[]) {
    mutedRoomIdsSet.clear();
    for (const room of list) {
        mutedRoomIdsSet.add(room.channelId);
    }
}

function getProtectedRooms(): ActiveRoomTarget[] {
    const raw = settings.store.protectedRoomsJson || "[]";
    if (raw === cachedProtectedRoomsRaw) {
        return cachedProtectedRoomsList;
    }

    let valid: ActiveRoomTarget[];
    try {
        const parsed = JSON.parse(raw) as ActiveRoomTarget[];
        valid = parsed.filter(r => typeof r?.channelId === "string" && typeof r?.guildId === "string");
    } catch {
        valid = [];
    }

    cachedProtectedRoomsRaw = raw;
    cachedProtectedRoomsList = valid;
    rebuildProtectedRoomsIndex(valid);
    return valid;
}

function setProtectedRooms(rooms: ActiveRoomTarget[]) {
    const unique = rooms.filter((r, i, all) => all.findIndex(o => o.channelId === r.channelId) === i);
    const raw = JSON.stringify(unique);
    cachedProtectedRoomsRaw = raw;
    cachedProtectedRoomsList = unique;
    rebuildProtectedRoomsIndex(unique);
    settings.store.protectedRoomsJson = raw;
}

function isRoomProtected(channelId: string | null | undefined): boolean {
    if (!channelId) return false;
    getProtectedRooms();
    return protectedRoomIdsSet.has(channelId);
}

function getMutedRooms(): ActiveRoomTarget[] {
    const raw = settings.store.mutedRoomsJson || "[]";
    if (raw === cachedMutedRoomsRaw) {
        return cachedMutedRoomsList;
    }

    let valid: ActiveRoomTarget[];
    try {
        const parsed = JSON.parse(raw) as ActiveRoomTarget[];
        valid = parsed.filter(r => typeof r?.channelId === "string" && typeof r?.guildId === "string");
    } catch {
        valid = [];
    }

    cachedMutedRoomsRaw = raw;
    cachedMutedRoomsList = valid;
    rebuildMutedRoomsIndex(valid);
    return valid;
}

function setMutedRooms(rooms: ActiveRoomTarget[]) {
    const unique = rooms.filter((r, i, all) => all.findIndex(o => o.channelId === r.channelId) === i);
    const raw = JSON.stringify(unique);
    cachedMutedRoomsRaw = raw;
    cachedMutedRoomsList = unique;
    rebuildMutedRoomsIndex(unique);
    settings.store.mutedRoomsJson = raw;
}

function isRoomMuted(channelId: string | null | undefined): boolean {
    if (!channelId) return false;
    getMutedRooms();
    return mutedRoomIdsSet.has(channelId);
}

function getRoomDisplayName(room: ActiveRoomTarget): string {
    return ChannelStore.getChannel(room.channelId)?.name || room.channelName || room.channelId;
}

function removeProtectedRoom(channelId: string, silent = false) {
    const existing = getProtectedRooms().find(r => r.channelId === channelId);
    setProtectedRooms(getProtectedRooms().filter(r => r.channelId !== channelId));
    if (!silent) {
        const label = existing ? getRoomDisplayName(existing) : (ChannelStore.getChannel(channelId)?.name || "Oda");
        showToast(`${label}: Oda koruması kapatıldı`, Toasts.Type.INFO);
    }
}

function toggleRoomProtection(channel: Channel) {
    const guildId = getGuildId(channel);
    if (!guildId) return;

    const channelLabel = channel.name || "Ses Kanalı";
    if (isRoomProtected(channel.id)) {
        removeProtectedRoom(channel.id);
        return;
    }

    if (isRoomMuted(channel.id)) {
        setMutedRooms(getMutedRooms().filter(r => r.channelId !== channel.id));
    }

    setProtectedRooms([
        ...getProtectedRooms(),
        { channelId: channel.id, guildId, channelName: channelLabel }
    ]);

    const userIds = getChannelVoiceUserIds(channel.id, guildId, true);
    for (const uid of userIds) {
        reconcileUserVoiceState(uid, undefined, true);
    }

    showToast(`${channelLabel}: Oda korumaya alındı`, Toasts.Type.SUCCESS);
}

function disableRoomMute(channelId: string, unmuteMembers = true, silent = false) {
    const existing = getMutedRooms().find(r => r.channelId === channelId);
    const channel = ChannelStore.getChannel(channelId);
    const guildId = existing?.guildId ?? getGuildId(channel);
    const channelLabel = channel?.name || existing?.channelName || "Ses Kanalı";

    setMutedRooms(getMutedRooms().filter(r => r.channelId !== channelId));

    if (unmuteMembers && guildId) {
        const muteAction = getAction("mute");
        const userIds = getChannelVoiceUserIds(channelId, guildId, false).filter(uid => !isTargetActive(muteAction, uid));
        if (userIds.length > 0 && channel) {
            void bulkPatchChannelVoiceMembers(
                channel,
                { mute: false },
                c => `${c} kişinin oda susturması kaldırılıyor...`,
                c => `${c} kişinin oda susturması kaldırıldı`,
                false,
                false
            );
            return;
        }
    }

    if (!silent) {
        showToast(`${channelLabel}: Oda susturma kapatıldı`, Toasts.Type.INFO);
    }
}

function toggleRoomMute(channel: Channel) {
    const guildId = getGuildId(channel);
    if (!guildId) return;

    const channelLabel = channel.name || "Ses Kanalı";
    if (isRoomMuted(channel.id)) {
        disableRoomMute(channel.id, true, false);
        return;
    }

    if (isRoomProtected(channel.id)) {
        setProtectedRooms(getProtectedRooms().filter(r => r.channelId !== channel.id));
    }

    setMutedRooms([
        ...getMutedRooms(),
        { channelId: channel.id, guildId, channelName: channelLabel }
    ]);

    const userIds = getChannelVoiceUserIds(channel.id, guildId, false).filter(uid => !isImmuneFromBulkHarm(uid));
    if (userIds.length > 0) {
        void bulkPatchChannelVoiceMembers(
            channel,
            { mute: true },
            c => `${c} kişi oda susturmasına alınıyor...`,
            c => `${c} kişi oda susturmasına alındı`,
            false,
            true
        );
    } else {
        showToast(`${channelLabel}: Oda susturmaya alındı`, Toasts.Type.SUCCESS);
    }
}

function rebuildWhitelistIndex(list: ActiveWhitelistTarget[]) {
    whitelistUsersSet.clear();
    for (const item of list) {
        whitelistUsersSet.add(item.userId);
    }
}

function getWhitelistTargets(): ActiveWhitelistTarget[] {
    const raw = settings.store.whitelistJson || "[]";
    if (raw === cachedWhitelistRaw) {
        return cachedWhitelistList;
    }

    let valid: ActiveWhitelistTarget[];
    try {
        const parsed = JSON.parse(raw) as ActiveWhitelistTarget[];
        valid = parsed.filter(item => typeof item?.userId === "string");
    } catch {
        valid = [];
    }

    cachedWhitelistRaw = raw;
    cachedWhitelistList = valid;
    rebuildWhitelistIndex(valid);
    return valid;
}

function setWhitelistTargets(targets: ActiveWhitelistTarget[]) {
    const unique = targets.filter((t, i, all) => all.findIndex(o => o.userId === t.userId) === i);
    const raw = JSON.stringify(unique);
    cachedWhitelistRaw = raw;
    cachedWhitelistList = unique;
    rebuildWhitelistIndex(unique);
    settings.store.whitelistJson = raw;
}

function isWhitelisted(userId: string): boolean {
    getWhitelistTargets();
    return whitelistUsersSet.has(userId);
}

function addWhitelistTarget(user: User) {
    const targets = [...getWhitelistTargets()];
    const label = (user as any)?.globalName || user.username || user.id;
    const avatarUrl = getUserAvatarUrl(user, 64);
    targets.push({ userId: user.id, label, avatarUrl });
    setWhitelistTargets(targets);
}

function removeWhitelistTarget(userId: string) {
    setWhitelistTargets(getWhitelistTargets().filter(t => t.userId !== userId));
}

function isImmuneFromBulkHarm(userId: string): boolean {
    getWhitelistTargets();
    getProtectionTargets();
    getProtectedRooms();
    if (whitelistUsersSet.has(userId)) return true;
    const prots = protectionsByUserMap.get(userId);
    if (prots && prots.size > 0) return true;
    const st = getVoiceState(userId);
    if (st?.channelId && protectedRoomIdsSet.has(st.channelId)) return true;
    return false;
}

function getShieldProtectionsForUser(userId: string): ProtectionAction[] {
    const isSelf = userId === UserStore.getCurrentUser()?.id;
    return protections.filter(p => p.id !== "disconnectProtection" || isSelf);
}

function isFullShieldActive(userId: string): boolean {
    const list = getShieldProtectionsForUser(userId);
    return list.length > 0 && list.every(p => isProtectionActive(p, userId));
}

function toggleFullShield(user: User) {
    const list = getShieldProtectionsForUser(user.id);
    const active = isFullShieldActive(user.id);
    const label = (user as any)?.globalName || user.username || user.id;

    if (active) {
        for (const p of list) {
            removeProtectionTarget(p, user.id);
        }
        showToast(`${label}: Tam Anti-Bot Kalkanı kapatıldı`, Toasts.Type.INFO);
    } else {
        for (const p of list) {
            addProtectionTarget(p, user);
        }
        showToast(`${label}: Tam Anti-Bot Kalkanı açıldı`, Toasts.Type.SUCCESS);
        reconcileUserVoiceState(user.id, undefined, true);
    }
}

function matchesShieldKeybind(e: KeyboardEvent, rawKeybind: string): boolean {
    const spec = rawKeybind.trim().toLowerCase();
    if (!spec) return false;

    const target = e.target as HTMLElement | null;
    const isTyping = Boolean(target && (
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable
    ));

    const parts = spec.split("+").map(s => s.trim()).filter(Boolean);
    const needCtrl = parts.includes("ctrl") || parts.includes("control");
    const needShift = parts.includes("shift");
    const needAlt = parts.includes("alt");
    const mainKey = parts.find(p => p !== "ctrl" && p !== "control" && p !== "shift" && p !== "alt");

    if (!mainKey) return false;
    if (isTyping && !needCtrl && !needAlt && !/^f\d{1,2}$/.test(mainKey)) return false;

    return (
        e.ctrlKey === needCtrl &&
        e.shiftKey === needShift &&
        e.altKey === needAlt &&
        e.key.toLowerCase() === mainKey
    );
}

function onShieldKeyDown(e: KeyboardEvent) {
    if (e.repeat) return;
    const kb = settings.store.shieldKeybind;
    if (!kb) return;
    if (matchesShieldKeybind(e, kb)) {
        const me = UserStore.getCurrentUser();
        if (!me) return;
        e.preventDefault();
        e.stopPropagation();
        toggleFullShield(me);
    }
}

function getTargets(): ActiveTarget[] {
    const raw = settings.store.targetsJson || "[]";
    const legacyKey = `${settings.store.disconnectUserId}|${settings.store.muteUserId}|${settings.store.deafenUserId}`;
    if (raw === cachedTargetsRaw && legacyKey === cachedLegacyKey) {
        return cachedTargetsList;
    }

    let validTargets: ActiveTarget[];
    try {
        const targets = JSON.parse(raw) as ActiveTarget[];
        validTargets = targets.filter(target =>
            typeof target.userId === "string" &&
            actions.some(action => action.id === target.actionId)
        );

        for (const action of actions) {
            const legacyUserId = settings.store[action.key];
            if (legacyUserId && !validTargets.some(target => target.actionId === action.id && target.userId === legacyUserId))
                validTargets.push({ actionId: action.id, userId: legacyUserId });
        }
    } catch {
        validTargets = actions
            .map(action => ({ actionId: action.id, userId: settings.store[action.key] }))
            .filter((target): target is ActiveTarget => Boolean(target.userId));
    }

    cachedTargetsRaw = raw;
    cachedLegacyKey = legacyKey;
    cachedTargetsList = validTargets;
    rebuildTargetsIndex(validTargets);
    return validTargets;
}

function getProtectionTargets(): ActiveProtectionTarget[] {
    const raw = settings.store.protectionTargetsJson || "[]";
    if (raw === cachedProtectionsRaw) {
        return cachedProtectionsList;
    }

    let validTargets: ActiveProtectionTarget[];
    try {
        const targets = JSON.parse(raw) as ActiveProtectionTarget[];
        validTargets = targets.filter(target =>
            typeof target.userId === "string" &&
            protections.some(protection => protection.id === target.protectionId)
        );
    } catch {
        validTargets = [];
    }

    cachedProtectionsRaw = raw;
    cachedProtectionsList = validTargets;
    rebuildProtectionsIndex(validTargets);
    return validTargets;
}

function setTargets(targets: ActiveTarget[]) {
    const uniqueTargets = targets.filter((target, index, all) =>
        all.findIndex(other => other.userId === target.userId && other.actionId === target.actionId) === index
    );

    const raw = JSON.stringify(uniqueTargets);
    cachedTargetsRaw = raw;
    cachedLegacyKey = `${settings.store.disconnectUserId}|${settings.store.muteUserId}|${settings.store.deafenUserId}`;
    cachedTargetsList = uniqueTargets;
    rebuildTargetsIndex(uniqueTargets);
    settings.store.targetsJson = raw;
}

function setProtectionTargets(targets: ActiveProtectionTarget[]) {
    const uniqueTargets = targets.filter((target, index, all) =>
        all.findIndex(other => other.userId === target.userId && other.protectionId === target.protectionId) === index
    );

    const raw = JSON.stringify(uniqueTargets);
    cachedProtectionsRaw = raw;
    cachedProtectionsList = uniqueTargets;
    rebuildProtectionsIndex(uniqueTargets);
    settings.store.protectionTargetsJson = raw;
}

function migrateLegacyTargets() {
    const targets = getTargets();

    for (const action of actions) {
        const userId = settings.store[action.key];
        if (userId && !targets.some(target => target.userId === userId && target.actionId === action.id))
            targets.push({ actionId: action.id, userId, label: getUserLabel(userId) });

        settings.store[action.key] = "";
    }

    setTargets(targets);
}

function migrateLegacyProtections() {
    const currentUser = UserStore.getCurrentUser();
    if (!currentUser)
        return;

    const targets = getProtectionTargets();
    const label = (currentUser as any)?.globalName || currentUser.username || currentUser.id;
    const avatarUrl = getUserAvatarUrl(currentUser, 64);

    if (settings.store.autoRemoveSelfMute && !targets.some(target => target.userId === currentUser.id && target.protectionId === "muteProtection"))
        targets.push({ protectionId: "muteProtection", userId: currentUser.id, label, avatarUrl });

    if (settings.store.autoRemoveSelfDeafen && !targets.some(target => target.userId === currentUser.id && target.protectionId === "deafenProtection"))
        targets.push({ protectionId: "deafenProtection", userId: currentUser.id, label, avatarUrl });

    settings.store.autoRemoveSelfMute = false;
    settings.store.autoRemoveSelfDeafen = false;
    setProtectionTargets(targets);
}

function getAction(actionId: ActionId) {
    return actions.find(action => action.id === actionId)!;
}

function getProtection(protectionId: ProtectionId) {
    return protections.find(protection => protection.id === protectionId)!;
}

function getActiveTargets() {
    return getTargets().map(target => ({
        ...target,
        action: getAction(target.actionId)
    }));
}

function getActiveProtections() {
    return getProtectionTargets().map(target => ({
        ...target,
        protection: getProtection(target.protectionId)
    }));
}

function getActiveFollowTargets(): ActiveFollowTarget[] {
    const userId = followUserSettings.store.followUserId;
    if (!userId)
        return [];

    return [{
        userId,
        label: getUserLabel(userId),
        avatarUrl: getTargetAvatarUrl({ userId }, 64)
    }];
}

function getActiveClearDMs() {
    try {
        return getActiveClearDMTargets ? getActiveClearDMTargets() : [];
    } catch {
        return [];
    }
}

function getTetherTargets(): ActiveTetherTarget[] {
    const raw = settings.store.tetherTargetsJson || "[]";
    if (raw === cachedTethersRaw) {
        return cachedTethersList;
    }

    let valid: ActiveTetherTarget[];
    try {
        const targets = JSON.parse(raw) as ActiveTetherTarget[];
        valid = targets.filter(target => typeof target.userId === "string");
    } catch {
        valid = [];
    }

    cachedTethersRaw = raw;
    cachedTethersList = valid;
    rebuildTethersIndex(valid);
    return valid;
}

function setTetherTargets(targets: ActiveTetherTarget[]) {
    const uniqueTargets = targets.filter((target, index, all) =>
        all.findIndex(other => other.userId === target.userId) === index
    );
    const raw = JSON.stringify(uniqueTargets);
    cachedTethersRaw = raw;
    cachedTethersList = uniqueTargets;
    rebuildTethersIndex(uniqueTargets);
    settings.store.tetherTargetsJson = raw;
}

function isTetherActive(userId: string) {
    getTetherTargets();
    return tetherUsersSet.has(userId);
}

function addTetherTarget(user: User) {
    // Auto-clear conflicting disconnect action if tethering user to us
    const disconnectAction = getAction("disconnect");
    if (isTargetActive(disconnectAction, user.id)) {
        removeTarget(disconnectAction, user.id);
    }
    const targets = [...getTetherTargets()];
    const label = (user as any)?.globalName || user.username || user.id;
    const avatarUrl = getUserAvatarUrl(user, 64);
    targets.push({ userId: user.id, label, avatarUrl });
    setTetherTargets(targets);
}

function removeTetherTarget(userId: string) {
    setTetherTargets(getTetherTargets().filter(target => target.userId !== userId));
}

const lastTetherPullAt = new Map<string, number>();

async function pullTetherTarget(userId: string, targetChannelId: string, myGuildId: string) {
    const now = Date.now();
    if (now - (lastTetherPullAt.get(userId) ?? 0) < 600)
        return;

    const userState = getVoiceState(userId);
    if (!userState || !userState.channelId)
        return;

    if (userState.channelId === targetChannelId)
        return;

    const userGuildId = resolveGuildIdFromState(userState);
    if (userGuildId !== myGuildId)
        return;

    lastTetherPullAt.set(userId, now);
    await enqueueMemberPatch(myGuildId, userId, { channel_id: targetChannelId }, "Ses bağı: Kullanıcı yanınıza çekildi", { isAuto: true });
}

const activeShakes = new Map<string, {
    target: ActiveShakeTarget;
    intervalId: ReturnType<typeof setInterval>;
    timeoutId: ReturnType<typeof setTimeout> | null;
}>();

function getGuildVoiceChannels(guildId: string): Channel[] {
    const channels: Channel[] = [];
    const seenIds = new Set<string>();

    try {
        const guildChannels = GuildChannelStore?.getChannels?.(guildId);
        if (guildChannels?.VOCAL && Array.isArray(guildChannels.VOCAL)) {
            for (const item of guildChannels.VOCAL) {
                const chan = (item as any)?.channel ?? item;
                if (chan?.id && !seenIds.has(chan.id) && (chan.type === 2 || chan.type === 13 || (typeof chan.isVoice === "function" && chan.isVoice()))) {
                    seenIds.add(chan.id);
                    channels.push(chan);
                }
            }
        }
    } catch { }

    return channels;
}

function getActiveShakeTargets(): ActiveShakeTarget[] {
    return Array.from(activeShakes.values()).map(s => s.target);
}

function isShakingActive(userId: string) {
    return activeShakes.has(userId);
}

function stopShaking(userId: string, silent = false) {
    const session = activeShakes.get(userId);
    if (!session)
        return;

    clearInterval(session.intervalId);
    if (session.timeoutId)
        clearTimeout(session.timeoutId);
    activeShakes.delete(userId);

    if (!silent) {
        const label = session.target.label || userId;
        showToast(`${label} çalkalama durduruldu`, Toasts.Type.INFO);
    }
}

function stopAllShakes() {
    for (const userId of Array.from(activeShakes.keys())) {
        stopShaking(userId, true);
    }
    showToast("Tüm çalkalamalar durduruldu");
}

async function startShaking(user: User, durationSeconds: number) {
    if (!canUseVoiceControl())
        return;

    const userState = getVoiceState(user.id);
    if (!userState || !userState.channelId) {
        showToast("Kullanıcı herhangi bir ses kanalında değil", Toasts.Type.FAILURE);
        return;
    }

    const currentChannel = ChannelStore.getChannel(userState.channelId);
    const guildId = getGuildId(currentChannel);
    if (!guildId) {
        showToast("Ses kanalının sunucusu bulunamadı", Toasts.Type.FAILURE);
        return;
    }

    const voiceChannels = getGuildVoiceChannels(guildId);
    if (voiceChannels.length < 2) {
        showToast("Sunucuda çalkalamak için en az 2 ses kanalı olmalı", Toasts.Type.FAILURE);
        return;
    }

    stopShaking(user.id, true);

    const label = (user as any)?.globalName || user.username || user.id;
    const avatarUrl = getUserAvatarUrl(user, 64);
    const startedAt = Date.now();
    const expiresAt = durationSeconds > 0 ? startedAt + durationSeconds * 1000 : 0;

    const target: ActiveShakeTarget = {
        userId: user.id,
        guildId,
        label,
        avatarUrl,
        durationSeconds,
        startedAt,
        expiresAt
    };

    let currentIndex = 0;
    let isRunning = true;
    let inFlight = false;

    const doShakeStep = async () => {
        if (!isRunning)
            return;
        if (inFlight)
            return;

        const state = getVoiceState(user.id);
        if (!state || !state.channelId) {
            isRunning = false;
            stopShaking(user.id);
            showToast(`${label} sesten çıktığı için çalkalama durduruldu`, Toasts.Type.INFO);
            return;
        }

        const nextChannels = voiceChannels.filter(c => c.id !== state.channelId);
        if (nextChannels.length === 0)
            return;

        const targetChannel = nextChannels[currentIndex % nextChannels.length];
        currentIndex++;

        inFlight = true;
        try {
            const res = await fastRawMemberPatch(guildId, user.id, { channel_id: targetChannel.id });
            if (res.status === 429) {
                const waitMs = Math.max(40, Math.ceil((res.retryAfterMs ?? res.resetAfterMs ?? 250) + 15));
                await sleepUnthrottled(waitMs);
            }
        } finally {
            inFlight = false;
        }
    };

    const intervalId = setInterval(doShakeStep, 160);
    void doShakeStep();

    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    if (durationSeconds > 0) {
        timeoutId = setTimeout(() => {
            isRunning = false;
            stopShaking(user.id, true);
            showToast(`${label} çalkalama süresi doldu`, Toasts.Type.SUCCESS);
        }, durationSeconds * 1000);
    }

    activeShakes.set(user.id, {
        target,
        intervalId,
        timeoutId
    });

    const durationText = durationSeconds > 0 ? `${durationSeconds} saniye` : "Süresiz";
    showToast(`${label} çalkalanıyor (${durationText})`, Toasts.Type.SUCCESS);
}

function stopFollowTarget() {
    followUserSettings.store.followUserId = "";
    showToast("Follow takibi kapatildi");
}

function isTargetActive(action: VoiceAction, userId: string) {
    getTargets();
    return targetsByUserMap.get(userId)?.has(action.id) ?? false;
}

function isProtectionActive(protection: ProtectionAction, userId: string) {
    getProtectionTargets();
    return protectionsByUserMap.get(userId)?.has(protection.id) ?? false;
}

function addTarget(action: VoiceAction, user: User) {
    // Auto-clear conflicting protection/tether on the same user
    if (action.id === "mute") {
        removeProtectionTarget(getProtection("muteProtection"), user.id);
    } else if (action.id === "deafen") {
        removeProtectionTarget(getProtection("deafenProtection"), user.id);
    } else if (action.id === "disconnect" && isTetherActive(user.id)) {
        removeTetherTarget(user.id);
    }

    const targets = [...getTargets()];
    const label = (user as any)?.globalName || user.username || user.id;
    const avatarUrl = getUserAvatarUrl(user, 64);
    targets.push({ actionId: action.id, userId: user.id, label, avatarUrl });
    setTargets(targets);

    if (getVoiceState(user.id)?.channelId) {
        seenInVoiceUsers.add(user.id);
    }
}

function addProtectionTarget(protection: ProtectionAction, user: User) {
    // Auto-clear conflicting mute/deafen/disconnect target on the same user
    if (protection.id === "muteProtection") {
        removeTarget(getAction("mute"), user.id);
    } else if (protection.id === "deafenProtection") {
        removeTarget(getAction("deafen"), user.id);
    } else if (protection.id === "moveProtection") {
        removeTarget(getAction("disconnect"), user.id);
        const st = getVoiceState(user.id);
        const gId = resolveGuildIdFromState(st);
        if (st?.channelId && gId) {
            lockedChannelByUser.set(user.id, { guildId: gId, channelId: st.channelId });
        }
    } else if (protection.id === "disconnectProtection") {
        const myChan = SelectedChannelStore.getVoiceChannelId() ?? getVoiceState(user.id)?.channelId ?? null;
        if (myChan) lastMyVoiceChannelId = myChan;
    }

    const targets = [...getProtectionTargets()];
    const label = (user as any)?.globalName || user.username || user.id;
    const avatarUrl = getUserAvatarUrl(user, 64);
    targets.push({ protectionId: protection.id, userId: user.id, label, avatarUrl });
    setProtectionTargets(targets);
}

function removeTarget(action: VoiceAction, userId: string) {
    setTargets(getTargets().filter(target => target.actionId !== action.id || target.userId !== userId));
    if (settings.store[action.key] === userId)
        settings.store[action.key] = "";

    const remaining = targetsByUserMap.get(userId);
    if (!remaining || (!remaining.has("mute") && !remaining.has("deafen"))) {
        seenInVoiceUsers.delete(userId);
    }
}

function removeProtectionTarget(protection: ProtectionAction, userId: string) {
    if (protection.id === "moveProtection") {
        lockedChannelByUser.delete(userId);
    }
    setProtectionTargets(getProtectionTargets().filter(target => target.protectionId !== protection.id || target.userId !== userId));
}

function reconcileUserVoiceState(userId: string, explicitState?: VoiceState | null, manualForce = false) {
    if (!canUseVoiceControl()) return;

    getTargets();
    getProtectionTargets();
    getTetherTargets();
    getProtectedRooms();
    getMutedRooms();

    const userActions = targetsByUserMap.get(userId);
    const userProtections = protectionsByUserMap.get(userId);
    const userTethered = tetherUsersSet.has(userId);

    const currentUserId = UserStore.getCurrentUser()?.id;
    const state = explicitState !== undefined ? explicitState : getVoiceState(userId);
    const inProtectedRoom = Boolean(state?.channelId && protectedRoomIdsSet.has(state.channelId));
    const inMutedRoom = Boolean(state?.channelId && mutedRoomIdsSet.has(state.channelId));

    if (!userActions?.size && !userProtections?.size && !userTethered && !inProtectedRoom && !inMutedRoom) {
        return;
    }

    if (!state || !state.channelId) {
        // Auto-rejoin if a bot disconnected us while Atılma Koruması is active!
        if (
            userId === currentUserId &&
            userProtections?.has("disconnectProtection") &&
            lastMyVoiceChannelId &&
            (performance.now() - lastManualDisconnectAt) > 3000 &&
            (performance.now() - lastAutoReconnectAt) > 250
        ) {
            lastAutoReconnectAt = performance.now();
            blockedAttackCount++;
            ChannelActions?.selectVoiceChannel?.(lastMyVoiceChannelId);
            showAutoToast(`reconnect:${userId}`, getProtection("disconnectProtection").successMsg, Toasts.Type.SUCCESS);
            return;
        }

        if (!settings.store.keepMuteOnLeave && seenInVoiceUsers.has(userId)) {
            const removedLabels: string[] = [];
            if (userActions?.has("mute")) {
                removeTarget(getAction("mute"), userId);
                removedLabels.push("sustur");
            }
            if (userActions?.has("deafen")) {
                removeTarget(getAction("deafen"), userId);
                removedLabels.push("kulaklık");
            }
            if (removedLabels.length > 0) {
                seenInVoiceUsers.delete(userId);
                const label = getUserLabel(userId);
                showToast(`${label} odadan çıktığı için ${removedLabels.join(" ve ")} takibi kaldırıldı`, Toasts.Type.INFO);
            }
        }
        return;
    }

    seenInVoiceUsers.add(userId);

    const guildId = resolveGuildIdFromState(state);
    if (!guildId) return;

    const stateSeq = state.seq ?? globalVoiceSeq;
    const patchBody: Record<string, unknown> = {};
    const messages: string[] = [];
    let isProtectionPatch = false;

    // 1. Disconnect takes highest precedence if active
    if (userActions?.has("disconnect")) {
        void enqueueMemberPatch(guildId, userId, { channel_id: null }, getAction("disconnect").successMsg, {
            isAuto: !manualForce,
            manualForce,
            isProtection: false,
            stateSeq
        });
        return;
    }

    // 2. Protections (Sustur Koruması / Kulaklık Koruması / Taşıma Koruması / Oda Koruması)
    const hasMuteProt = (userProtections?.has("muteProtection") ?? false) || inProtectedRoom;
    const hasDeafProt = (userProtections?.has("deafenProtection") ?? false) || inProtectedRoom;
    const hasMoveProt = userProtections?.has("moveProtection") ?? false;
    const shouldRoomMute = inMutedRoom && userId !== currentUserId && !hasMuteProt && !isWhitelisted(userId);

    if (hasMuteProt && state.mute === true) {
        patchBody.mute = false;
        messages.push(inProtectedRoom ? "Oda koruması susturmayı kaldırdı" : getProtection("muteProtection").successMsg);
        isProtectionPatch = true;
    } else if (!hasMuteProt && (userActions?.has("mute") || shouldRoomMute) && state.mute !== true) {
        patchBody.mute = true;
        messages.push(shouldRoomMute && !userActions?.has("mute") ? "Oda susturması uygulandı" : getAction("mute").successMsg);
    }

    if (hasDeafProt && state.deaf === true) {
        patchBody.deaf = false;
        messages.push(inProtectedRoom ? "Oda koruması kulaklığı açtı" : getProtection("deafenProtection").successMsg);
        isProtectionPatch = true;
    } else if (!hasDeafProt && userActions?.has("deafen") && state.deaf !== true) {
        patchBody.deaf = true;
        messages.push(getAction("deafen").successMsg);
    }

    if (hasMoveProt) {
        const locked = lockedChannelByUser.get(userId);
        if (!locked) {
            lockedChannelByUser.set(userId, { guildId, channelId: state.channelId });
        } else if (locked.guildId === guildId && state.channelId !== locked.channelId) {
            patchBody.channel_id = locked.channelId;
            messages.push(getProtection("moveProtection").successMsg);
            isProtectionPatch = true;
        }
    }

    // 3. Tether (Bana Bağla)
    if (userTethered && !("channel_id" in patchBody)) {
        const myVoiceChannelId = SelectedChannelStore.getVoiceChannelId();
        if (myVoiceChannelId && state.channelId !== myVoiceChannelId) {
            const myChannel = ChannelStore.getChannel(myVoiceChannelId);
            if (getGuildId(myChannel) === guildId) {
                const now = Date.now();
                if (manualForce || now - (lastTetherPullAt.get(userId) ?? 0) >= 450) {
                    lastTetherPullAt.set(userId, now);
                    patchBody.channel_id = myVoiceChannelId;
                    messages.push("Ses bağı: Kullanıcı yanınıza çekildi");
                }
            }
        }
    }

    if (Object.keys(patchBody).length > 0) {
        void enqueueMemberPatch(
            guildId,
            userId,
            patchBody,
            messages.join(" • ") || "Ses kontrol uygulandı",
            {
                isAuto: !manualForce,
                manualForce,
                isProtection: isProtectionPatch,
                stateSeq
            }
        );
    }
}

function reconcileAllActiveTargets(manualForce = false) {
    if (!canUseVoiceControl()) return;

    getTargets();
    getProtectionTargets();
    getTetherTargets();
    const protectedRooms = getProtectedRooms();
    const mutedRooms = getMutedRooms();

    const allTrackedUserIds = new Set<string>([
        ...targetsByUserMap.keys(),
        ...protectionsByUserMap.keys(),
        ...tetherUsersSet.values()
    ]);

    for (const room of protectedRooms) {
        for (const uid of getChannelVoiceUserIds(room.channelId, room.guildId, true)) {
            allTrackedUserIds.add(uid);
        }
    }

    for (const room of mutedRooms) {
        for (const uid of getChannelVoiceUserIds(room.channelId, room.guildId, false)) {
            allTrackedUserIds.add(uid);
        }
    }

    if (allTrackedUserIds.size === 0) return;

    const now = performance.now();
    for (const userId of allTrackedUserIds) {
        const storeState = getStoreVoiceState(userId);
        const prev = latestVoiceStates.get(userId);

        if (storeState) {
            // Preserve newer raw Gateway state if it arrived within the last 120ms and store hasn't caught up yet
            const usePrev = prev && prev.channelId && (now - (prev.updatedAt ?? 0)) < 120;
            const effectiveState: VoiceState = usePrev ? prev : {
                ...storeState,
                seq: prev?.seq ?? globalVoiceSeq,
                updatedAt: prev?.updatedAt ?? now
            };
            if (!usePrev) {
                latestVoiceStates.set(userId, effectiveState);
            }
            reconcileUserVoiceState(userId, effectiveState, manualForce);
        } else {
            // User is not in voice according to store — handle disconnectProtection / leave
            const usePrev = prev && prev.channelId && (now - (prev.updatedAt ?? 0)) < 120;
            if (!usePrev) {
                latestVoiceStates.delete(userId);
                reconcileUserVoiceState(userId, null, manualForce);
            }
        }
    }
}

function ActiveTargetsPanel() {
    const [, forceUpdate] = React.useState(0);
    const activeTargets = getActiveTargets();
    const activeProtections = getActiveProtections();
    const activeProtectedRooms = getProtectedRooms();
    const activeMutedRooms = getMutedRooms();
    const activeFollowTargets = getActiveFollowTargets();
    const activeClearDMTargets = getActiveClearDMs();
    const activeTetherTargets = getTetherTargets();
    const activeShakeTargets = getActiveShakeTargets();
    const whitelistTargets = getWhitelistTargets();

    const refresh = () => forceUpdate(x => x + 1);
    const colorSection = (
        <Forms.FormSection title="Panel rengi">
            <div
                style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 16,
                    padding: "10px 0 16px"
                }}
            >
                <div style={{ minWidth: 0 }}>
                    <Forms.FormText>
                        Yuzer panelin arka plan rengini ve seffafligini ayarla.
                    </Forms.FormText>
                    <div
                        style={{
                            marginTop: 10,
                            display: "flex",
                            alignItems: "center",
                            gap: 10
                        }}
                    >
                        <div
                            style={{
                                width: 120,
                                height: 40,
                                borderRadius: 6,
                                border: "1px solid var(--background-modifier-accent)",
                                background: getPanelBackgroundColor()
                            }}
                        />
                        <input
                            type="color"
                            value={getPanelSolidColor()}
                            onChange={e => {
                                settings.store.panelBackgroundColor = normalizePanelColor(e.target.value);
                                refresh();
                            }}
                            style={{
                                width: 44,
                                height: 40,
                                padding: 0,
                                border: "1px solid var(--background-modifier-accent)",
                                borderRadius: 6,
                                background: "transparent",
                                cursor: "pointer"
                            }}
                            title="Renk Seç"
                        />
                    </div>
                    <div
                        style={{
                            marginTop: 10,
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 6
                        }}
                    >
                        {panelColorPresets.map(preset => (
                            <button
                                key={preset}
                                type="button"
                                onClick={() => {
                                    settings.store.panelBackgroundColor = normalizePanelColor(preset);
                                    refresh();
                                }}
                                style={{
                                    width: 22,
                                    height: 22,
                                    borderRadius: 4,
                                    background: preset,
                                    border: getPanelSolidColor().toLowerCase() === preset.toLowerCase()
                                        ? "2px solid var(--white-500, #fff)"
                                        : "1px solid rgba(255,255,255,0.2)",
                                    cursor: "pointer",
                                    padding: 0
                                }}
                                title={preset}
                            />
                        ))}
                    </div>
                    <Forms.FormTitle tag="h5" style={{ marginTop: 16, marginBottom: 8 }}>
                        Seffaflik: {settings.store.panelBackgroundOpacity ?? 95}%
                    </Forms.FormTitle>
                    <Slider
                        markers={[15, 30, 45, 60, 75, 90, 100]}
                        minValue={15}
                        maxValue={100}
                        initialValue={settings.store.panelBackgroundOpacity ?? 95}
                        onValueChange={value => {
                            settings.store.panelBackgroundOpacity = Math.round(value);
                            refresh();
                        }}
                        onValueRender={value => `${Math.round(value)}%`}
                        onMarkerRender={value => `${value}%`}
                        stickToMarkers={false}
                    />
                </div>
                <ErrorBoundary noop>
                    <ColorPicker
                        color={parseInt(normalizePanelColor(settings.store.panelBackgroundColor), 16)}
                        onChange={color => {
                            if (color !== null) {
                                setPanelBackgroundColor(color);
                                refresh();
                            }
                        }}
                        showEyeDropper={false}
                        suggestedColors={panelColorPresets}
                    />
                </ErrorBoundary>
            </div>
        </Forms.FormSection>
    );

    const whitelistSection = (
        <Forms.FormSection title={`Güvenli Liste - Toplu İşlemlerden Muaf (${whitelistTargets.length})`}>
            {whitelistTargets.length === 0 ? (
                <Forms.FormText>
                    Güvenli listede kimse yok. Bir kullanıcıya sağ tıklayıp &quot;Güvenli Liste (Toplu İşlemden Muaf)&quot; seçeneğiyle ekleyebilirsin.
                </Forms.FormText>
            ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {whitelistTargets.map(target => (
                        <div
                            key={`whitelist-${target.userId}`}
                            style={{
                                display: "grid",
                                gridTemplateColumns: "40px 1fr auto",
                                alignItems: "center",
                                gap: 12,
                                padding: "10px 12px",
                                border: "1px solid var(--background-modifier-accent)",
                                borderRadius: 6
                            }}
                        >
                            <img
                                src={getTargetAvatarUrl(target, 80)}
                                style={{ width: 40, height: 40, borderRadius: "50%", background: "var(--background-secondary)" }}
                            />
                            <div style={{ minWidth: 0 }}>
                                <Forms.FormTitle tag="h5" style={{ margin: 0 }}>
                                    Güvenli Liste (Muaf)
                                </Forms.FormTitle>
                                <Forms.FormText style={{ overflowWrap: "anywhere" }}>
                                    {getTargetLabel(target)} - {target.userId}
                                </Forms.FormText>
                            </div>
                            <Button
                                variant="secondary"
                                size="small"
                                onClick={() => {
                                    removeWhitelistTarget(target.userId);
                                    refresh();
                                }}
                            >
                                Çıkar
                            </Button>
                        </div>
                    ))}
                    {whitelistTargets.length > 1 && (
                        <Button
                            variant="secondary"
                            size="small"
                            onClick={() => {
                                setWhitelistTargets([]);
                                refresh();
                            }}
                        >
                            Güvenli listeyi temizle
                        </Button>
                    )}
                </div>
            )}
        </Forms.FormSection>
    );

    if (activeTargets.length === 0 && activeProtections.length === 0 && activeProtectedRooms.length === 0 && activeMutedRooms.length === 0 && activeFollowTargets.length === 0 && activeClearDMTargets.length === 0 && activeTetherTargets.length === 0 && activeShakeTargets.length === 0) {
        return (
            <>
                {colorSection}
                {whitelistSection}
                <Forms.FormSection title="Aktif hedefler">
                    <Forms.FormText>Su an takip edilen kimse yok.</Forms.FormText>
                </Forms.FormSection>
            </>
        );
    }

    return (
        <>
            {colorSection}
            {whitelistSection}
            {(activeTargets.length > 0 || activeMutedRooms.length > 0) && (
                <Forms.FormSection title="Aktif hedefler">
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {activeMutedRooms.map(room => (
                            <div
                                key={`muted-room-${room.channelId}`}
                                style={{
                                    display: "grid",
                                    gridTemplateColumns: "40px 1fr auto",
                                    alignItems: "center",
                                    gap: 12,
                                    padding: "10px 12px",
                                    border: "1px solid var(--background-modifier-accent)",
                                    borderRadius: 6
                                }}
                            >
                                <div
                                    style={{
                                        width: 40,
                                        height: 40,
                                        borderRadius: "50%",
                                        background: "var(--background-secondary)",
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "center",
                                        fontWeight: 700
                                    }}
                                >
                                    #
                                </div>
                                <div style={{ minWidth: 0 }}>
                                    <Forms.FormTitle tag="h5" style={{ margin: 0 }}>
                                        Oda Susturma
                                    </Forms.FormTitle>
                                    <Forms.FormText style={{ overflowWrap: "anywhere" }}>
                                        {getRoomDisplayName(room)} - {room.channelId}
                                    </Forms.FormText>
                                </div>
                                <Button
                                    variant="secondary"
                                    size="small"
                                    onClick={() => {
                                        disableRoomMute(room.channelId, true, false);
                                        refresh();
                                    }}
                                >
                                    Kapat
                                </Button>
                            </div>
                        ))}
                        {activeTargets.map(target => (
                            <div
                                key={`${target.action.id}-${target.userId}`}
                                style={{
                                    display: "grid",
                                    gridTemplateColumns: "40px 1fr auto",
                                    alignItems: "center",
                                    gap: 12,
                                    padding: "10px 12px",
                                    border: "1px solid var(--background-modifier-accent)",
                                    borderRadius: 6
                                }}
                            >
                                <img
                                    src={getTargetAvatarUrl(target, 80)}
                                    style={{ width: 40, height: 40, borderRadius: "50%", background: "var(--background-secondary)" }}
                                />
                                <div style={{ minWidth: 0 }}>
                                    <Forms.FormTitle tag="h5" style={{ margin: 0 }}>
                                        {target.action.label}
                                    </Forms.FormTitle>
                                    <Forms.FormText style={{ overflowWrap: "anywhere" }}>
                                        {getTargetLabel(target)} - {target.userId}
                                    </Forms.FormText>
                                </div>
                                <Button
                                    variant="secondary"
                                    size="small"
                                    onClick={() => {
                                        stopAction(target.action, target.userId);
                                        refresh();
                                    }}
                                >
                                    Kapat
                                </Button>
                            </div>
                        ))}
                        <Button
                            variant="secondary"
                            size="small"
                            onClick={() => {
                                for (const room of activeMutedRooms)
                                    disableRoomMute(room.channelId, true, true);
                                for (const { action, userId } of activeTargets)
                                    stopAction(action, userId);
                                refresh();
                            }}
                        >
                            Hepsini kapat
                        </Button>
                    </div>
                </Forms.FormSection>
            )}
            {(activeProtections.length > 0 || activeProtectedRooms.length > 0) && (
                <Forms.FormSection title="Koruma bolmesi">
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {activeProtectedRooms.map(room => (
                            <div
                                key={`protected-room-${room.channelId}`}
                                style={{
                                    display: "grid",
                                    gridTemplateColumns: "40px 1fr auto",
                                    alignItems: "center",
                                    gap: 12,
                                    padding: "10px 12px",
                                    border: "1px solid var(--background-modifier-accent)",
                                    borderRadius: 6
                                }}
                            >
                                <div
                                    style={{
                                        width: 40,
                                        height: 40,
                                        borderRadius: "50%",
                                        background: "var(--background-secondary)",
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "center",
                                        fontWeight: 700
                                    }}
                                >
                                    #
                                </div>
                                <div style={{ minWidth: 0 }}>
                                    <Forms.FormTitle tag="h5" style={{ margin: 0 }}>
                                        Oda Koruması
                                    </Forms.FormTitle>
                                    <Forms.FormText style={{ overflowWrap: "anywhere" }}>
                                        {getRoomDisplayName(room)} - {room.channelId}
                                    </Forms.FormText>
                                </div>
                                <Button
                                    variant="secondary"
                                    size="small"
                                    onClick={() => {
                                        removeProtectedRoom(room.channelId);
                                        refresh();
                                    }}
                                >
                                    Kapat
                                </Button>
                            </div>
                        ))}
                        {activeProtections.map(target => (
                            <div
                                key={`${target.protection.id}-${target.userId}`}
                                style={{
                                    display: "grid",
                                    gridTemplateColumns: "40px 1fr auto",
                                    alignItems: "center",
                                    gap: 12,
                                    padding: "10px 12px",
                                    border: "1px solid var(--background-modifier-accent)",
                                    borderRadius: 6
                                }}
                            >
                                <img
                                    src={getTargetAvatarUrl(target, 80)}
                                    style={{ width: 40, height: 40, borderRadius: "50%", background: "var(--background-secondary)" }}
                                />
                                <div style={{ minWidth: 0 }}>
                                    <Forms.FormTitle tag="h5" style={{ margin: 0 }}>
                                        {target.protection.label}
                                    </Forms.FormTitle>
                                    <Forms.FormText style={{ overflowWrap: "anywhere" }}>
                                        {getTargetLabel(target)} - {target.userId}
                                    </Forms.FormText>
                                </div>
                                <Button
                                    variant="secondary"
                                    size="small"
                                    onClick={() => {
                                        removeProtectionTarget(target.protection, target.userId);
                                        refresh();
                                    }}
                                >
                                    Kapat
                                </Button>
                            </div>
                        ))}
                        <Button
                            variant="secondary"
                            size="small"
                            onClick={() => {
                                for (const room of activeProtectedRooms)
                                    removeProtectedRoom(room.channelId, true);
                                for (const { protection, userId } of activeProtections)
                                    removeProtectionTarget(protection, userId);
                                refresh();
                            }}
                        >
                            Hepsini kapat
                        </Button>
                    </div>
                </Forms.FormSection>
            )}
            {activeFollowTargets.length > 0 && (
                <Forms.FormSection title="Follow takibi">
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {activeFollowTargets.map(target => (
                            <div
                                key={`follow-${target.userId}`}
                                style={{
                                    display: "grid",
                                    gridTemplateColumns: "40px 1fr auto",
                                    alignItems: "center",
                                    gap: 12,
                                    padding: "10px 12px",
                                    border: "1px solid var(--background-modifier-accent)",
                                    borderRadius: 6
                                }}
                            >
                                <img
                                    src={getTargetAvatarUrl(target, 80)}
                                    style={{ width: 40, height: 40, borderRadius: "50%", background: "var(--background-secondary)" }}
                                />
                                <div style={{ minWidth: 0 }}>
                                    <Forms.FormTitle tag="h5" style={{ margin: 0 }}>
                                        Follow User
                                    </Forms.FormTitle>
                                    <Forms.FormText style={{ overflowWrap: "anywhere" }}>
                                        {getTargetLabel(target)} - {target.userId}
                                    </Forms.FormText>
                                </div>
                                <Button
                                    variant="secondary"
                                    size="small"
                                    onClick={() => {
                                        stopFollowTarget();
                                        refresh();
                                    }}
                                >
                                    Kapat
                                </Button>
                            </div>
                        ))}
                    </div>
                </Forms.FormSection>
            )}
            {activeClearDMTargets.length > 0 && (
                <Forms.FormSection title="DM Silme Takibi">
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {activeClearDMTargets.map(target => (
                            <div
                                key={`cleardm-${target.channelId}`}
                                style={{
                                    display: "grid",
                                    gridTemplateColumns: "40px 1fr auto",
                                    alignItems: "center",
                                    gap: 12,
                                    padding: "10px 12px",
                                    border: "1px solid var(--background-modifier-accent)",
                                    borderRadius: 8
                                }}
                            >
                                <img
                                    src={target.avatarUrl || getTargetAvatarUrl({ userId: target.userId }, 80)}
                                    style={{ width: 40, height: 40, borderRadius: "50%", background: "var(--background-secondary)" }}
                                />
                                <div style={{ minWidth: 0 }}>
                                    <Forms.FormTitle tag="h5" style={{ margin: 0 }}>
                                        Clear DM ({target.deletedCount} mesaj silindi)
                                    </Forms.FormTitle>
                                    <Forms.FormText style={{ overflowWrap: "anywhere" }}>
                                        {target.displayName} {target.userId ? `- ${target.userId}` : ""}
                                    </Forms.FormText>
                                </div>
                                <Button
                                    variant="dangerPrimary"
                                    size="small"
                                    onClick={() => {
                                        stopClearDM(target.channelId);
                                        refresh();
                                    }}
                                >
                                    Durdur
                                </Button>
                            </div>
                        ))}
                    </div>
                </Forms.FormSection>
            )}
            {activeTetherTargets.length > 0 && (
                <Forms.FormSection title="Ses Bağı (Bana Bağlılar)">
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {activeTetherTargets.map(target => (
                            <div
                                key={`tether-${target.userId}`}
                                style={{
                                    display: "grid",
                                    gridTemplateColumns: "40px 1fr auto",
                                    alignItems: "center",
                                    gap: 12,
                                    padding: "10px 12px",
                                    border: "1px solid var(--background-modifier-accent)",
                                    borderRadius: 8
                                }}
                            >
                                <img
                                    src={getTargetAvatarUrl(target, 80)}
                                    style={{ width: 40, height: 40, borderRadius: "50%", background: "var(--background-secondary)" }}
                                />
                                <div style={{ minWidth: 0 }}>
                                    <Forms.FormTitle tag="h5" style={{ margin: 0 }}>
                                        Ses Bağı (Bana Bağlı)
                                    </Forms.FormTitle>
                                    <Forms.FormText style={{ overflowWrap: "anywhere" }}>
                                        {getTargetLabel(target)} - {target.userId}
                                    </Forms.FormText>
                                </div>
                                <Button
                                    variant="secondary"
                                    size="small"
                                    onClick={() => {
                                        removeTetherTarget(target.userId);
                                        showToast("Ses bağı kapatıldı");
                                        refresh();
                                    }}
                                >
                                    Kapat
                                </Button>
                            </div>
                        ))}
                    </div>
                </Forms.FormSection>
            )}
            {activeShakeTargets.length > 0 && (
                <Forms.FormSection title="Çalkalama Takibi">
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {activeShakeTargets.map(target => (
                            <div
                                key={`shake-${target.userId}`}
                                style={{
                                    display: "grid",
                                    gridTemplateColumns: "40px 1fr auto",
                                    alignItems: "center",
                                    gap: 12,
                                    padding: "10px 12px",
                                    border: "1px solid var(--background-modifier-accent)",
                                    borderRadius: 8
                                }}
                            >
                                <img
                                    src={getTargetAvatarUrl(target, 80)}
                                    style={{ width: 40, height: 40, borderRadius: "50%", background: "var(--background-secondary)" }}
                                />
                                <div style={{ minWidth: 0 }}>
                                    <Forms.FormTitle tag="h5" style={{ margin: 0 }}>
                                        Çalkalama ({target.durationSeconds > 0 ? `${target.durationSeconds}s` : "Süresiz"})
                                    </Forms.FormTitle>
                                    <Forms.FormText style={{ overflowWrap: "anywhere" }}>
                                        {getTargetLabel(target)} - {target.userId}
                                    </Forms.FormText>
                                </div>
                                <Button
                                    variant="dangerPrimary"
                                    size="small"
                                    onClick={() => {
                                        stopShaking(target.userId);
                                        refresh();
                                    }}
                                >
                                    Durdur
                                </Button>
                            </div>
                        ))}
                    </div>
                </Forms.FormSection>
            )}
        </>
    );
}

function getPanelTextPalette() {
    const color = normalizePanelColor(settings.store.panelBackgroundColor);
    const r = parseInt(color.slice(0, 2), 16);
    const g = parseInt(color.slice(2, 4), 16);
    const b = parseInt(color.slice(4, 6), 16);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const isLight = luminance > 0.62;

    if (isLight) {
        return {
            textPrimary: "#111214",
            textSecondary: "#4e5058",
            border: "rgba(0, 0, 0, 0.14)",
            divider: "rgba(0, 0, 0, 0.08)",
            headerBg: "rgba(0, 0, 0, 0.04)",
            rowHoverBg: "rgba(0, 0, 0, 0.05)",
            btnBg: "rgba(0, 0, 0, 0.08)",
            btnText: "#111214",
            dangerText: "#c62828",
            dangerBg: "rgba(218, 55, 60, 0.14)"
        };
    }

    return {
        textPrimary: "#f2f3f5",
        textSecondary: "#949ba4",
        border: "rgba(255, 255, 255, 0.08)",
        divider: "rgba(255, 255, 255, 0.06)",
        headerBg: "rgba(255, 255, 255, 0.03)",
        rowHoverBg: "rgba(255, 255, 255, 0.05)",
        btnBg: "rgba(255, 255, 255, 0.08)",
        btnText: "#dbdee1",
        dangerText: "#f27474",
        dangerBg: "rgba(218, 55, 60, 0.22)"
    };
}

function QuickPanelSection({
    title,
    count,
    showDivider,
    onClearAll,
    clearLabel = "Hepsini kapat",
    children
}: PropsWithChildren<{
    title: string;
    count: number;
    showDivider?: boolean;
    onClearAll?: () => void;
    clearLabel?: string;
}>) {
    const palette = getPanelTextPalette();

    return (
        <div
            style={{
                padding: "8px 10px",
                borderTop: showDivider ? `1px solid ${palette.divider}` : "none"
            }}
        >
            <div
                style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    marginBottom: 6
                }}
            >
                <span
                    style={{
                        color: palette.textSecondary,
                        fontSize: 11,
                        fontWeight: 600,
                        letterSpacing: "0.02em"
                    }}
                >
                    {title} ({count})
                </span>
                {onClearAll && count > 1 && (
                    <button
                        type="button"
                        onClick={onClearAll}
                        style={{
                            background: "transparent",
                            border: "none",
                            padding: "1px 4px",
                            margin: 0,
                            color: palette.textSecondary,
                            fontSize: 11,
                            fontWeight: 500,
                            cursor: "pointer",
                            borderRadius: 3
                        }}
                    >
                        {clearLabel}
                    </button>
                )}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {children}
            </div>
        </div>
    );
}

function QuickPanelRow({
    avatarUrl,
    badgeText,
    label,
    actionLabel,
    userId,
    copyLabel = "Kullanıcı ID",
    onClose,
    isDanger
}: {
    avatarUrl?: string;
    badgeText?: string;
    label: string;
    actionLabel: string;
    userId: string;
    copyLabel?: string;
    onClose(): void;
    isDanger?: boolean;
}) {
    const [hovered, setHovered] = React.useState(false);
    const palette = getPanelTextPalette();

    return (
        <div
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            onClick={e => {
                if ((e.target as HTMLElement)?.closest("button")) return;
                if (userId) {
                    void copyToClipboard(userId);
                    showToast(`${copyLabel} kopyalandı`, Toasts.Type.SUCCESS);
                }
            }}
            style={{
                display: "grid",
                gridTemplateColumns: "26px 1fr auto",
                alignItems: "center",
                gap: 8,
                padding: "4px 6px",
                borderRadius: 5,
                background: hovered ? palette.rowHoverBg : "transparent",
                transition: "background 0.12s ease",
                cursor: userId ? "pointer" : "default"
            }}
            title={userId ? `${copyLabel} kopyalamak için tıkla` : undefined}
        >
            {avatarUrl ? (
                <img
                    src={avatarUrl}
                    style={{
                        width: 26,
                        height: 26,
                        borderRadius: "50%",
                        background: "rgba(255, 255, 255, 0.06)",
                        objectFit: "cover"
                    }}
                />
            ) : (
                <div
                    style={{
                        width: 26,
                        height: 26,
                        borderRadius: "50%",
                        background: palette.btnBg,
                        color: palette.textPrimary,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: 12,
                        fontWeight: 700
                    }}
                >
                    {badgeText || "#"}
                </div>
            )}
            <div style={{ minWidth: 0, lineHeight: 1.2 }}>
                <div
                    style={{
                        color: palette.textPrimary,
                        fontSize: 12.5,
                        fontWeight: 600,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap"
                    }}
                >
                    {label}
                </div>
                <div
                    style={{
                        color: isDanger ? palette.dangerText : palette.textSecondary,
                        fontSize: 11,
                        fontWeight: 500,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        marginTop: 1
                    }}
                >
                    {actionLabel}
                </div>
            </div>
            <button
                type="button"
                onClick={e => {
                    e.stopPropagation();
                    onClose();
                }}
                style={{
                    background: isDanger ? palette.dangerBg : palette.btnBg,
                    color: isDanger ? palette.dangerText : palette.btnText,
                    border: "none",
                    borderRadius: 4,
                    fontSize: 11,
                    fontWeight: 600,
                    height: 22,
                    padding: "0 8px",
                    cursor: "pointer"
                }}
            >
                {isDanger ? "Durdur" : "Kapat"}
            </button>
        </div>
    );
}

function ActiveTargetsQuickPanel() {
    const [, forceUpdate] = React.useState(0);
    const [position, setPosition] = React.useState(() => getFloatingPanelPosition());
    const [collapsed, setCollapsed] = React.useState(() => settings.store.floatingPanelCollapsed);
    React.useEffect(() => {
        const interval = setInterval(() => forceUpdate(x => x + 1), 500);
        return () => clearInterval(interval);
    }, []);

    const activeTargets = getActiveTargets();
    const activeProtections = getActiveProtections();
    const activeProtectedRooms = getProtectedRooms();
    const activeMutedRooms = getMutedRooms();
    const activeFollowTargets = getActiveFollowTargets();
    const activeClearDMTargets = getActiveClearDMs();
    const activeTetherTargets = getTetherTargets();
    const activeShakeTargets = getActiveShakeTargets();

    if (!canUseVoiceControl())
        return null;

    const totalActiveCount =
        activeTargets.length +
        activeMutedRooms.length +
        activeProtections.length +
        activeProtectedRooms.length +
        activeFollowTargets.length +
        activeClearDMTargets.length +
        activeTetherTargets.length +
        activeShakeTargets.length;

    if (totalActiveCount === 0)
        return null;

    const palette = getPanelTextPalette();
    const refresh = () => forceUpdate(x => x + 1);

    const toggleCollapsed = (event: React.MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
        event.stopPropagation();

        setCollapsed(current => {
            const next = !current;
            setFloatingPanelCollapsed(next);
            return next;
        });
    };

    const beginDrag = (event: React.MouseEvent<HTMLDivElement>) => {
        if (event.button !== 0 || (event.target as HTMLElement)?.closest("button"))
            return;

        event.preventDefault();
        event.stopPropagation();

        const offsetX = event.clientX - position.x;
        const offsetY = event.clientY - position.y;
        let latestPosition = position;
        const oldUserSelect = document.body.style.userSelect;
        document.body.style.userSelect = "none";

        const move = (moveEvent: MouseEvent) => {
            moveEvent.preventDefault();
            latestPosition = clampPanelPosition({
                x: moveEvent.clientX - offsetX,
                y: moveEvent.clientY - offsetY
            });
            setPosition(latestPosition);
        };

        const stop = () => {
            document.removeEventListener("mousemove", move);
            document.removeEventListener("mouseup", stop);
            document.body.style.userSelect = oldUserSelect;
            setFloatingPanelPosition(latestPosition);
        };

        document.addEventListener("mousemove", move);
        document.addEventListener("mouseup", stop);
    };

    const sections: React.ReactNode[] = [];

    if (activeTargets.length > 0 || activeMutedRooms.length > 0) {
        sections.push(
            <QuickPanelSection
                key="sec-targets"
                title="Ses Kontrol"
                count={activeTargets.length + activeMutedRooms.length}
                showDivider={sections.length > 0}
                onClearAll={() => {
                    for (const room of activeMutedRooms)
                        disableRoomMute(room.channelId, true, true);
                    for (const { action, userId } of activeTargets)
                        stopAction(action, userId);
                    refresh();
                }}
            >
                {activeMutedRooms.map(room => (
                    <QuickPanelRow
                        key={`muted-room-${room.channelId}`}
                        badgeText="#"
                        label={getRoomDisplayName(room)}
                        actionLabel="Oda Susturma"
                        userId={room.channelId}
                        copyLabel="Kanal ID"
                        onClose={() => {
                            disableRoomMute(room.channelId, true, false);
                            refresh();
                        }}
                    />
                ))}
                {activeTargets.map(target => (
                    <QuickPanelRow
                        key={`${target.action.id}-${target.userId}`}
                        avatarUrl={getTargetAvatarUrl(target, 96)}
                        label={getTargetLabel(target)}
                        actionLabel={target.action.label}
                        userId={target.userId}
                        onClose={() => {
                            stopAction(target.action, target.userId);
                            refresh();
                        }}
                    />
                ))}
            </QuickPanelSection>
        );
    }

    if (activeProtections.length > 0 || activeProtectedRooms.length > 0) {
        sections.push(
            <QuickPanelSection
                key="sec-protections"
                title={blockedAttackCount > 0 ? `Koruma · ${blockedAttackCount} engellendi` : "Koruma"}
                count={activeProtections.length + activeProtectedRooms.length}
                showDivider={sections.length > 0}
                onClearAll={() => {
                    for (const room of activeProtectedRooms)
                        removeProtectedRoom(room.channelId, true);
                    for (const { protection, userId } of activeProtections)
                        removeProtectionTarget(protection, userId);
                    refresh();
                }}
            >
                {activeProtectedRooms.map(room => (
                    <QuickPanelRow
                        key={`protected-room-${room.channelId}`}
                        badgeText="#"
                        label={getRoomDisplayName(room)}
                        actionLabel="Oda Koruması"
                        userId={room.channelId}
                        copyLabel="Kanal ID"
                        onClose={() => {
                            removeProtectedRoom(room.channelId);
                            refresh();
                        }}
                    />
                ))}
                {activeProtections.map(target => (
                    <QuickPanelRow
                        key={`${target.protection.id}-${target.userId}`}
                        avatarUrl={getTargetAvatarUrl(target, 96)}
                        label={getTargetLabel(target)}
                        actionLabel={target.protection.label}
                        userId={target.userId}
                        onClose={() => {
                            removeProtectionTarget(target.protection, target.userId);
                            refresh();
                        }}
                    />
                ))}
            </QuickPanelSection>
        );
    }

    if (activeFollowTargets.length > 0) {
        sections.push(
            <QuickPanelSection
                key="sec-follow"
                title="Takip"
                count={activeFollowTargets.length}
                showDivider={sections.length > 0}
            >
                {activeFollowTargets.map(target => (
                    <QuickPanelRow
                        key={`follow-${target.userId}`}
                        avatarUrl={getTargetAvatarUrl(target, 96)}
                        label={getTargetLabel(target)}
                        actionLabel="Follow User"
                        userId={target.userId}
                        onClose={() => {
                            stopFollowTarget();
                            refresh();
                        }}
                    />
                ))}
            </QuickPanelSection>
        );
    }

    if (activeClearDMTargets.length > 0) {
        sections.push(
            <QuickPanelSection
                key="sec-cleardm"
                title="Clear DM"
                count={activeClearDMTargets.length}
                showDivider={sections.length > 0}
            >
                {activeClearDMTargets.map(target => (
                    <QuickPanelRow
                        key={`cleardm-${target.channelId}`}
                        avatarUrl={target.avatarUrl || getTargetAvatarUrl({ userId: target.userId }, 96)}
                        label={target.displayName}
                        actionLabel={`${target.deletedCount} mesaj silindi`}
                        userId={target.userId}
                        isDanger={true}
                        onClose={() => {
                            stopClearDM(target.channelId);
                            refresh();
                        }}
                    />
                ))}
            </QuickPanelSection>
        );
    }

    if (activeTetherTargets.length > 0) {
        sections.push(
            <QuickPanelSection
                key="sec-tether"
                title="Ses Bağı"
                count={activeTetherTargets.length}
                showDivider={sections.length > 0}
                onClearAll={() => {
                    setTetherTargets([]);
                    showToast("Tüm ses bağları kapatıldı");
                    refresh();
                }}
            >
                {activeTetherTargets.map(target => (
                    <QuickPanelRow
                        key={`tether-${target.userId}`}
                        avatarUrl={getTargetAvatarUrl(target, 96)}
                        label={getTargetLabel(target)}
                        actionLabel="Bana Bağlı"
                        userId={target.userId}
                        onClose={() => {
                            removeTetherTarget(target.userId);
                            showToast("Ses bağı kapatıldı");
                            refresh();
                        }}
                    />
                ))}
            </QuickPanelSection>
        );
    }

    if (activeShakeTargets.length > 0) {
        sections.push(
            <QuickPanelSection
                key="sec-shake"
                title="Çalkalama"
                count={activeShakeTargets.length}
                showDivider={sections.length > 0}
                clearLabel="Hepsini durdur"
                onClearAll={() => {
                    stopAllShakes();
                    refresh();
                }}
            >
                {activeShakeTargets.map(target => {
                    const remainingMs = target.expiresAt ? Math.max(0, target.expiresAt - Date.now()) : 0;
                    const remainingSec = Math.ceil(remainingMs / 1000);
                    const actionLabel = target.durationSeconds > 0
                        ? `Çalkalanıyor (${remainingSec}s)`
                        : "Çalkalanıyor (Süresiz)";
                    return (
                        <QuickPanelRow
                            key={`shake-${target.userId}`}
                            avatarUrl={getTargetAvatarUrl(target, 96)}
                            label={getTargetLabel(target)}
                            actionLabel={actionLabel}
                            userId={target.userId}
                            isDanger={true}
                            onClose={() => {
                                stopShaking(target.userId);
                                refresh();
                            }}
                        />
                    );
                })}
            </QuickPanelSection>
        );
    }

    return (
        <div
            style={{
                position: "fixed",
                left: position.x,
                top: position.y,
                width: collapsed ? 160 : 248,
                maxWidth: "calc(100vw - 16px)",
                borderRadius: 8,
                background: getPanelBackgroundColor(),
                border: `1px solid ${palette.border}`,
                boxShadow: "0 4px 16px rgba(0, 0, 0, 0.36)",
                zIndex: 2147483647,
                pointerEvents: "auto",
                overflow: "hidden",
                fontFamily: "var(--font-primary, sans-serif)"
            }}
        >
            <div
                onMouseDown={beginDrag}
                style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    height: 30,
                    padding: "0 8px 0 10px",
                    background: palette.headerBg,
                    borderBottom: collapsed ? "none" : `1px solid ${palette.divider}`,
                    cursor: "grab",
                    userSelect: "none"
                }}
                title="Taşımak için sürükle"
            >
                <span
                    style={{
                        color: palette.textPrimary,
                        fontSize: 12,
                        fontWeight: 600,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap"
                    }}
                >
                    {collapsed ? `Ses Kontrol (${totalActiveCount})` : "Ses Kontrol"}
                </span>
                <button
                    type="button"
                    onClick={toggleCollapsed}
                    style={{
                        width: 20,
                        height: 20,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        background: "transparent",
                        border: "none",
                        borderRadius: 4,
                        color: palette.textSecondary,
                        cursor: "pointer",
                        fontSize: 14,
                        fontWeight: 600,
                        lineHeight: 1,
                        padding: 0
                    }}
                    title={collapsed ? "Genişlet" : "Küçült"}
                >
                    {collapsed ? "+" : "-"}
                </button>
            </div>
            {!collapsed && (
                <div
                    style={{
                        maxHeight: "calc(100vh - 56px)",
                        overflowY: "auto",
                        overflowX: "hidden"
                    }}
                >
                    {sections}
                </div>
            )}
        </div>
    );
}

function hasActiveTargets() {
    if (!canUseVoiceControl())
        return false;

    return (
        getTargets().length > 0 ||
        getProtectionTargets().length > 0 ||
        getProtectedRooms().length > 0 ||
        getMutedRooms().length > 0 ||
        getActiveFollowTargets().length > 0 ||
        getActiveClearDMs().length > 0 ||
        getTetherTargets().length > 0 ||
        getActiveShakeTargets().length > 0
    );
}

function isUser(value: any): value is User {
    return value && typeof value.id === "string" && typeof value.username === "string";
}

function getUserFromContextArgs(args: any[]) {
    for (const arg of args) {
        if (isUser(arg))
            return arg;

        if (isUser(arg?.user))
            return arg.user;

        if (isUser(arg?.message?.author))
            return arg.message.author;

        if (isUser(arg?.guildMember?.user))
            return arg.guildMember.user;
    }

    return null;
}

function hasVoiceControlMenu(children: Array<any>): boolean {
    for (const child of children) {
        if (!child)
            continue;

        if (Array.isArray(child)) {
            if (hasVoiceControlMenu(child))
                return true;
            continue;
        }

        if (typeof child.props?.id === "string" && child.props.id.startsWith("asinroz-voice-control"))
            return true;

        const childChildren = child.props?.children;
        if (Array.isArray(childChildren) && hasVoiceControlMenu(childChildren))
            return true;
    }

    return false;
}

function addProtectionMenu(children: Array<any>, user: User) {
    const isSelf = user.id === UserStore.getCurrentUser()?.id;
    const availableProtections = getShieldProtectionsForUser(user.id);
    const fullShieldActive = isFullShieldActive(user.id);
    const whitelisted = !isSelf && isWhitelisted(user.id);

    children.splice(-1, 0, (
        <Menu.MenuGroup key="asinroz-voice-control-protection-group">
            <Menu.MenuCheckboxItem
                id="asinroz-voice-control-protection-full-shield"
                key="full-shield"
                label="Tam Anti-Bot Kalkanı (Hepsi)"
                checked={fullShieldActive}
                action={() => toggleFullShield(user)}
            />
            {availableProtections.map(protection => {
                const active = isProtectionActive(protection, user.id);
                return (
                    <Menu.MenuCheckboxItem
                        id={`asinroz-voice-control-protection-${protection.id}`}
                        key={protection.id}
                        label={protection.label}
                        checked={active}
                        action={() => {
                            if (active) {
                                removeProtectionTarget(protection, user.id);
                                showToast(`${protection.label} kapatildi`);
                            } else {
                                addProtectionTarget(protection, user);
                                showToast(`${protection.label} acildi`);
                                reconcileUserVoiceState(user.id, undefined, true);
                            }
                        }}
                    />
                );
            })}
            {!isSelf && (
                <Menu.MenuCheckboxItem
                    id="asinroz-voice-control-whitelist"
                    key="whitelist"
                    label="Güvenli Liste (Toplu İşlemden Muaf)"
                    checked={whitelisted}
                    action={() => {
                        const label = (user as any)?.globalName || user.username || user.id;
                        if (whitelisted) {
                            removeWhitelistTarget(user.id);
                            showToast(`${label} güvenli listeden çıkarıldı`, Toasts.Type.INFO);
                        } else {
                            addWhitelistTarget(user);
                            showToast(`${label} güvenli listeye eklendi (toplu işlemlerden muaf)`, Toasts.Type.SUCCESS);
                        }
                    }}
                />
            )}
        </Menu.MenuGroup>
    ));
}

function addVoiceControlMenu(children: Array<any>, user: User | null | undefined) {
    if (!canUseVoiceControl())
        return;

    if (!user || hasVoiceControlMenu(children))
        return;

    if (user.id === UserStore.getCurrentUser()?.id) {
        addProtectionMenu(children, user);
        return;
    }

    children.splice(-1, 0, (
        <Menu.MenuGroup key="asinroz-voice-control-group">
            <Menu.MenuItem
                id="asinroz-voice-control-pull"
                key="pull"
                label="Çek"
                action={() => pullUserToMyVoiceChannel(user)}
            />
            {isShakingActive(user.id) ? (
                <Menu.MenuItem
                    id="asinroz-voice-control-shake-stop"
                    key="shake-stop"
                    label="Çalkalamayı Durdur"
                    color="danger"
                    action={() => stopShaking(user.id)}
                />
            ) : (
                <Menu.MenuItem
                    id="asinroz-voice-control-shake"
                    key="shake"
                    label="Çalkala"
                >
                    <Menu.MenuItem
                        id="asinroz-voice-control-shake-3s"
                        key="shake-3s"
                        label="3 Saniye"
                        action={() => startShaking(user, 3)}
                    />
                    <Menu.MenuItem
                        id="asinroz-voice-control-shake-5s"
                        key="shake-5s"
                        label="5 Saniye"
                        action={() => startShaking(user, 5)}
                    />
                    <Menu.MenuItem
                        id="asinroz-voice-control-shake-10s"
                        key="shake-10s"
                        label="10 Saniye"
                        action={() => startShaking(user, 10)}
                    />
                    <Menu.MenuItem
                        id="asinroz-voice-control-shake-15s"
                        key="shake-15s"
                        label="15 Saniye"
                        action={() => startShaking(user, 15)}
                    />
                    <Menu.MenuItem
                        id="asinroz-voice-control-shake-30s"
                        key="shake-30s"
                        label="30 Saniye"
                        action={() => startShaking(user, 30)}
                    />
                    <Menu.MenuItem
                        id="asinroz-voice-control-shake-inf"
                        key="shake-inf"
                        label="Süresiz"
                        action={() => startShaking(user, 0)}
                    />
                </Menu.MenuItem>
            )}
            <Menu.MenuCheckboxItem
                id="asinroz-voice-control-tether"
                key="tether"
                label="Bana Bağla"
                checked={isTetherActive(user.id)}
                action={() => {
                    if (isTetherActive(user.id)) {
                        removeTetherTarget(user.id);
                        showToast(`${(user as any)?.globalName || user.username} ses bağı koparıldı`);
                    } else {
                        addTetherTarget(user);
                        showToast(`${(user as any)?.globalName || user.username} size bağlandı`);
                        const myVoiceChannelId = SelectedChannelStore.getVoiceChannelId();
                        if (myVoiceChannelId) {
                            pullUserToMyVoiceChannel(user);
                        }
                    }
                }}
            />
            {actions.map(action => {
                const active = isTargetActive(action, user.id);
                return (
                    <Menu.MenuCheckboxItem
                        id={`asinroz-voice-control-${action.id}`}
                        key={action.id}
                        label={action.label}
                        checked={active}
                        action={() => {
                            if (active) {
                                stopAction(action, user.id);
                            } else {
                                addTarget(action, user);
                                const state = getVoiceState(user.id);
                                if (!state?.channelId) {
                                    showToast(`${action.label} takibe alındı (kullanıcı sese girince anında uygulanacak)`, Toasts.Type.INFO);
                                } else {
                                    reconcileUserVoiceState(user.id, state, true);
                                }
                            }
                        }}
                    />
                );
            })}
        </Menu.MenuGroup>
    ));

    addProtectionMenu(children, user);
}

interface GuildLike {
    id: string;
    name?: string;
}

function isGuild(value: any): value is GuildLike {
    return value && typeof value.id === "string" && (typeof value.name === "string" || typeof value.ownerId === "string");
}

function getGuildFromContextArgs(args: any[]): GuildLike | null {
    for (const arg of args) {
        if (isGuild(arg?.guild))
            return arg.guild;
        if (isGuild(arg))
            return arg;
    }
    return null;
}

function getGuildVoiceUserIds(guildId: string): string[] {
    const userIds = new Set<string>();
    const currentUserId = UserStore.getCurrentUser()?.id;
    const allStates = VoiceStateStore.getAllVoiceStates();

    const directGuildStates = allStates?.[guildId];
    if (directGuildStates) {
        for (const state of Object.values(directGuildStates)) {
            if (state?.channelId && state.userId && state.userId !== currentUserId) {
                userIds.add(state.userId);
            }
        }
    }

    for (const guildStates of Object.values(allStates ?? {})) {
        for (const state of Object.values(guildStates ?? {})) {
            if (!state?.channelId || !state.userId || state.userId === currentUserId)
                continue;
            const chan = ChannelStore.getChannel(state.channelId);
            if (getGuildId(chan) === guildId) {
                userIds.add(state.userId);
            }
        }
    }

    return Array.from(userIds);
}

async function bulkPatchGuildVoiceMembers(
    guild: GuildLike,
    body: Record<string, unknown>,
    startText: (count: number) => string,
    doneText: (count: number) => string,
    filterFn?: (userId: string) => boolean,
    respectImmunity = false
) {
    if (!canUseVoiceControl())
        return;

    let userIds = getGuildVoiceUserIds(guild.id);
    if (respectImmunity) {
        userIds = userIds.filter(uid => !isImmuneFromBulkHarm(uid));
    }
    if (filterFn) {
        userIds = userIds.filter(filterFn);
    }

    if (userIds.length === 0) {
        showToast("Sunucudaki ses kanallarında işlem yapılacak kimse yok", Toasts.Type.FAILURE);
        return;
    }

    const guildLabel = guild.name || "Sunucu";
    showToast(`${guildLabel}: ${startText(userIds.length)}`, Toasts.Type.INFO);

    const results = await Promise.all(
        userIds.map(async userId => {
            for (let retries = 0; retries < 6; retries++) {
                const res = await fastRawMemberPatch(guild.id, userId, body);
                if (res.ok) return true;
                if (res.status === 429) {
                    const retryAfterMs = Math.max(40, Math.ceil((res.retryAfterMs ?? res.resetAfterMs ?? 250) + 15));
                    await sleepUnthrottled(retryAfterMs);
                } else {
                    return false;
                }
            }
            return false;
        })
    );
    const successCount = results.filter(Boolean).length;

    if (successCount > 0) {
        showToast(`${guildLabel}: ${doneText(successCount)}`, Toasts.Type.SUCCESS);
    } else {
        showToast("İşlem başarısız oldu (sunucuda gerekli yetkiniz olmayabilir)", Toasts.Type.FAILURE);
    }
}

async function muteAllInGuild(guild: GuildLike, mute: boolean) {
    await bulkPatchGuildVoiceMembers(
        guild,
        { mute },
        count => mute ? `${count} kişiye mute atılıyor...` : `${count} kişinin susturması kaldırılıyor...`,
        count => mute ? `Sunucudaki ${count} kişi susturuldu` : `Sunucudaki ${count} kişinin susturması açıldı`,
        undefined,
        mute
    );
}

function addGuildVoiceControlMenu(children: Array<any>, guild: GuildLike | null) {
    if (!canUseVoiceControl() || !guild || hasVoiceControlMenu(children))
        return;

    const voiceCount = getGuildVoiceUserIds(guild.id).length;
    const countSuffix = voiceCount > 0 ? ` (${voiceCount})` : "";
    const myVoiceChannelId = SelectedChannelStore.getVoiceChannelId();
    const myChannel = myVoiceChannelId ? ChannelStore.getChannel(myVoiceChannelId) : null;
    const inThisGuildVoice = myVoiceChannelId && getGuildId(myChannel) === guild.id;

    children.splice(-1, 0, (
        <Menu.MenuGroup key="asinroz-voice-control-guild-group">
            <Menu.MenuItem
                id="asinroz-voice-control-guild-mute-all"
                key="guild-mute-all"
                label={`Sunucudaki Herkesi Sustur${countSuffix}`}
                color="danger"
                action={() => {
                    void muteAllInGuild(guild, true);
                }}
            />
            <Menu.MenuItem
                id="asinroz-voice-control-guild-unmute-all"
                key="guild-unmute-all"
                label={`Sunucudaki Herkesin Susturmasını Aç${countSuffix}`}
                action={() => {
                    void muteAllInGuild(guild, false);
                }}
            />
            <Menu.MenuItem
                id="asinroz-voice-control-guild-more"
                key="guild-more"
                label={`Diğer Toplu Ses İşlemleri${countSuffix}`}
            >
                {inThisGuildVoice && myVoiceChannelId && (
                    <Menu.MenuItem
                        id="asinroz-voice-control-guild-pull-all"
                        key="guild-pull-all"
                        label="Sunucudaki Herkesi Odama Çek"
                        action={() => {
                            void bulkPatchGuildVoiceMembers(
                                guild,
                                { channel_id: myVoiceChannelId },
                                c => `${c} kişi odanıza çekiliyor...`,
                                c => `${c} kişi odanıza çekildi`,
                                uid => getVoiceState(uid)?.channelId !== myVoiceChannelId,
                                false
                            );
                        }}
                    />
                )}
                <Menu.MenuItem
                    id="asinroz-voice-control-guild-deafen-all"
                    key="guild-deafen-all"
                    label="Sunucudaki Herkesin Kulaklığını Kapat"
                    color="danger"
                    action={() => {
                        void bulkPatchGuildVoiceMembers(
                            guild,
                            { deaf: true },
                            c => `${c} kişinin kulaklığı kapatılıyor...`,
                            c => `${c} kişinin kulaklığı kapatıldı`,
                            undefined,
                            true
                        );
                    }}
                />
                <Menu.MenuItem
                    id="asinroz-voice-control-guild-undeafen-all"
                    key="guild-undeafen-all"
                    label="Sunucudaki Herkesin Kulaklığını Aç"
                    action={() => {
                        void bulkPatchGuildVoiceMembers(
                            guild,
                            { deaf: false },
                            c => `${c} kişinin kulaklığı açılıyor...`,
                            c => `${c} kişinin kulaklığı açıldı`,
                            undefined,
                            false
                        );
                    }}
                />
                <Menu.MenuItem
                    id="asinroz-voice-control-guild-disconnect-all"
                    key="guild-disconnect-all"
                    label="Sunucudaki Herkesin Bağlantısını Kes"
                    color="danger"
                    action={() => {
                        void bulkPatchGuildVoiceMembers(
                            guild,
                            { channel_id: null },
                            c => `${c} kişinin bağlantısı kesiliyor...`,
                            c => `${c} kişinin bağlantısı kesildi`,
                            undefined,
                            true
                        );
                    }}
                />
            </Menu.MenuItem>
        </Menu.MenuGroup>
    ));
}

function isVoiceChannel(value: any): value is Channel {
    if (!value || typeof value.id !== "string") return false;
    const gId = getGuildId(value);
    if (!gId) return false;
    return value.type === 2 || value.type === 13 || (typeof value.isVoice === "function" && value.isVoice());
}

function getVoiceChannelFromContextArgs(args: any[]): Channel | null {
    for (const arg of args) {
        if (isVoiceChannel(arg?.channel))
            return arg.channel;
        if (isVoiceChannel(arg))
            return arg;
    }
    return null;
}

function getChannelVoiceUserIds(channelId: string, guildId: string, includeSelf = false): string[] {
    const userIds = new Set<string>();
    const currentUserId = UserStore.getCurrentUser()?.id;
    const allStates = VoiceStateStore.getAllVoiceStates();

    const directStates = allStates?.[guildId];
    if (directStates) {
        for (const state of Object.values(directStates)) {
            if (state?.channelId === channelId && state.userId && (includeSelf || state.userId !== currentUserId)) {
                userIds.add(state.userId);
            }
        }
    }

    for (const guildStates of Object.values(allStates ?? {})) {
        for (const state of Object.values(guildStates ?? {})) {
            if (state?.channelId === channelId && state.userId && (includeSelf || state.userId !== currentUserId)) {
                userIds.add(state.userId);
            }
        }
    }

    return Array.from(userIds);
}

async function bulkPatchChannelVoiceMembers(
    channel: Channel,
    body: Record<string, unknown>,
    startText: (count: number) => string,
    doneText: (count: number) => string,
    includeSelf = false,
    respectImmunity = false
) {
    if (!canUseVoiceControl())
        return;

    const guildId = getGuildId(channel);
    if (!guildId) return;

    let userIds = getChannelVoiceUserIds(channel.id, guildId, includeSelf);
    if (respectImmunity) {
        userIds = userIds.filter(uid => !isImmuneFromBulkHarm(uid));
    }

    if (userIds.length === 0) {
        showToast("Bu ses kanalında işlem yapılacak kimse yok", Toasts.Type.FAILURE);
        return;
    }

    const channelLabel = channel.name || "Ses Kanalı";
    showToast(`${channelLabel}: ${startText(userIds.length)}`, Toasts.Type.INFO);

    const results = await Promise.all(
        userIds.map(async userId => {
            for (let retries = 0; retries < 6; retries++) {
                const res = await fastRawMemberPatch(guildId, userId, body);
                if (res.ok) return true;
                if (res.status === 429) {
                    const retryAfterMs = Math.max(40, Math.ceil((res.retryAfterMs ?? res.resetAfterMs ?? 250) + 15));
                    await sleepUnthrottled(retryAfterMs);
                } else {
                    return false;
                }
            }
            return false;
        })
    );

    const successCount = results.filter(Boolean).length;
    if (successCount > 0) {
        showToast(`${channelLabel}: ${doneText(successCount)}`, Toasts.Type.SUCCESS);
    } else {
        showToast("İşlem başarısız oldu (bu kanalda gerekli yetkiniz olmayabilir)", Toasts.Type.FAILURE);
    }
}

function addChannelVoiceControlMenu(children: Array<any>, channel: Channel | null) {
    if (!canUseVoiceControl() || !channel || hasVoiceControlMenu(children))
        return;

    const guildId = getGuildId(channel);
    if (!guildId) return;

    const otherCount = getChannelVoiceUserIds(channel.id, guildId, false).length;
    const totalCount = getChannelVoiceUserIds(channel.id, guildId, true).length;
    const countSuffix = otherCount > 0 ? ` (${otherCount})` : "";
    const totalSuffix = totalCount > 0 ? ` (${totalCount})` : "";

    const otherVoiceChannels = getGuildVoiceChannels(guildId).filter(c => c.id !== channel.id);
    const myVoiceChannelId = SelectedChannelStore.getVoiceChannelId();
    const myChannel = myVoiceChannelId ? ChannelStore.getChannel(myVoiceChannelId) : null;
    const canPullToMyRoom = Boolean(myVoiceChannelId && myVoiceChannelId !== channel.id && getGuildId(myChannel) === guildId);
    const roomProtected = isRoomProtected(channel.id);
    const roomMuted = isRoomMuted(channel.id);

    children.splice(-1, 0, (
        <Menu.MenuGroup key="asinroz-voice-control-channel-room-group">
            <Menu.MenuCheckboxItem
                id="asinroz-voice-control-channel-room-protect"
                key="channel-room-protect"
                label="Odadaki Herkesi Korumaya Al"
                checked={roomProtected}
                action={() => toggleRoomProtection(channel)}
            />
            <Menu.MenuCheckboxItem
                id="asinroz-voice-control-channel-room-mute"
                key="channel-room-mute"
                label="Odadaki Herkesi Susturmaya Al"
                checked={roomMuted}
                action={() => toggleRoomMute(channel)}
            />
        </Menu.MenuGroup>
    ), (
        <Menu.MenuGroup key="asinroz-voice-control-channel-group">
            <Menu.MenuItem
                id="asinroz-voice-control-channel-mute-all"
                key="channel-mute-all"
                label={`Ses Kanalındaki Herkesi Sustur${countSuffix}`}
                color="danger"
                action={() => {
                    void bulkPatchChannelVoiceMembers(
                        channel,
                        { mute: true },
                        c => `${c} kişi susturuluyor...`,
                        c => `${c} kişi susturuldu`,
                        false,
                        true
                    );
                }}
            />
            <Menu.MenuItem
                id="asinroz-voice-control-channel-unmute-all"
                key="channel-unmute-all"
                label={`Herkesin Susturmasını Kaldır${countSuffix}`}
                action={() => {
                    void bulkPatchChannelVoiceMembers(
                        channel,
                        { mute: false },
                        c => `${c} kişinin susturması kaldırılıyor...`,
                        c => `${c} kişinin susturması kaldırıldı`,
                        false,
                        false
                    );
                }}
            />
            <Menu.MenuItem
                id="asinroz-voice-control-channel-deafen-all"
                key="channel-deafen-all"
                label={`Herkesin Kulaklığını Kapat${countSuffix}`}
                color="danger"
                action={() => {
                    void bulkPatchChannelVoiceMembers(
                        channel,
                        { deaf: true },
                        c => `${c} kişinin kulaklığı kapatılıyor...`,
                        c => `${c} kişinin kulaklığı kapatıldı`,
                        false,
                        true
                    );
                }}
            />
            <Menu.MenuItem
                id="asinroz-voice-control-channel-undeafen-all"
                key="channel-undeafen-all"
                label={`Herkesin Kulaklığını Kaldır${countSuffix}`}
                action={() => {
                    void bulkPatchChannelVoiceMembers(
                        channel,
                        { deaf: false },
                        c => `${c} kişinin kulaklığı kaldırılıyor...`,
                        c => `${c} kişinin kulaklığı kaldırıldı`,
                        false,
                        false
                    );
                }}
            />
            <Menu.MenuItem
                id="asinroz-voice-control-channel-kick-all"
                key="channel-kick-all"
                label={`Herkesi Odadan At${countSuffix}`}
                color="danger"
                action={() => {
                    void bulkPatchChannelVoiceMembers(
                        channel,
                        { channel_id: null },
                        c => `${c} kişi odadan atılıyor...`,
                        c => `${c} kişi odadan atıldı`,
                        false,
                        true
                    );
                }}
            />
            {(canPullToMyRoom || otherVoiceChannels.length > 0) && (
                <Menu.MenuItem
                    id="asinroz-voice-control-channel-move-pull"
                    key="channel-move-pull"
                    label={`Taşı / Çek${totalSuffix}`}
                >
                    {canPullToMyRoom && myVoiceChannelId && (
                        <Menu.MenuItem
                            id="asinroz-voice-control-channel-pull-here"
                            key="channel-pull-here"
                            label="Odadaki Herkesi Odama Çek"
                            action={() => {
                                void bulkPatchChannelVoiceMembers(
                                    channel,
                                    { channel_id: myVoiceChannelId },
                                    c => `${c} kişi odanıza çekiliyor...`,
                                    c => `${c} kişi odanıza çekildi`,
                                    false,
                                    false
                                );
                            }}
                        />
                    )}
                    {otherVoiceChannels.length > 0 && (
                        <Menu.MenuItem
                            id="asinroz-voice-control-channel-move-all"
                            key="channel-move-all"
                            label="Herkesi Başka Odaya Taşı"
                        >
                            {otherVoiceChannels.map(targetChan => (
                                <Menu.MenuItem
                                    id={`asinroz-voice-control-channel-move-${targetChan.id}`}
                                    key={targetChan.id}
                                    label={targetChan.name}
                                    action={() => {
                                        void bulkPatchChannelVoiceMembers(
                                            channel,
                                            { channel_id: targetChan.id },
                                            c => `${c} kişi ${targetChan.name} odasına taşınıyor...`,
                                            c => `${c} kişi ${targetChan.name} odasına taşındı`,
                                            true,
                                            false
                                        );
                                    }}
                                />
                            ))}
                        </Menu.MenuItem>
                    )}
                </Menu.MenuItem>
            )}
        </Menu.MenuGroup>
    ));
}

function findPanelByText(texts: string[]) {
    if (!document.body)
        return null;

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node: Node | null;

    while ((node = walker.nextNode())) {
        const text = node.textContent?.trim();
        if (!text || !texts.some(candidate => text.includes(candidate)))
            continue;

        let current = node.parentElement;
        let best = current;

        for (let i = 0; current && i < 10; i++) {
            const rect = current.getBoundingClientRect();

            if (
                rect.width > 180 &&
                rect.width < 500 &&
                rect.height > 24 &&
                rect.height < 180
            ) {
                best = current;
            }

            current = current.parentElement;
        }

        return best;
    }

    return null;
}

function findQuickPanelAnchor() {
    return (
        findPanelByText(["Minecraft"]) ??
        findPanelByText(["Ses Bağlantısı Kuruldu", "Voice Connected", "Ses Baglantisi Kuruldu"])
    );
}

function ensureQuickPanel() {
    if (!document.body)
        return null;

    if (!quickPanelNode) {
        quickPanelNode = document.createElement("div");
        quickPanelNode.id = "asinroz-voice-control-quick-panel";
    }

    if (!quickPanelRoot) {
        quickPanelRoot = createRoot(quickPanelNode);
        quickPanelRoot.render(
            <ErrorBoundary noop>
                <ActiveTargetsQuickPanel />
            </ErrorBoundary>
        );
    }

    return quickPanelNode;
}

function placeQuickPanel() {
    const panel = ensureQuickPanel();
    if (!panel)
        return;

    if (!hasActiveTargets()) {
        panel.remove();
        return;
    }

    if (panel.parentElement !== document.body)
        document.body.appendChild(panel);
}

function startQuickPanelPlacement() {
    setTimeout(() => {
        try {
            placeQuickPanel();
            if (document.body) {
                quickPanelObserver = new MutationObserver(() => {
                    try {
                        placeQuickPanel();
                    } catch (error) {
                        console.error("asinRozVoiceControl panel placement failed", error);
                    }
                });
                quickPanelObserver.observe(document.body, { childList: true, subtree: true });
            }
            quickPanelInterval = setInterval(() => {
                try {
                    placeQuickPanel();
                } catch (error) {
                    console.error("asinRozVoiceControl panel placement failed", error);
                }
            }, 500);
        } catch (error) {
            console.error("asinRozVoiceControl failed to start panel placement", error);
        }
    }, 1000);
}

function stopQuickPanelPlacement() {
    quickPanelObserver?.disconnect();
    quickPanelObserver = null;

    if (quickPanelInterval) {
        clearInterval(quickPanelInterval);
        quickPanelInterval = null;
    }

    quickPanelRoot?.unmount();
    quickPanelRoot = null;
    quickPanelNode?.remove();
    quickPanelNode = null;
}

const AnyUserContext = (navId: string, children: Array<any>, ...args: any[]) => {
    if (!canUseVoiceControl())
        return;

    if (navId === "guild-context" || navId === "guild-header-popout") {
        addGuildVoiceControlMenu(children, getGuildFromContextArgs(args));
        return;
    }

    if (navId === "channel-context") {
        addChannelVoiceControlMenu(children, getVoiceChannelFromContextArgs(args));
        return;
    }

    const user = getUserFromContextArgs(args);
    if (user) {
        addVoiceControlMenu(children, user);
        return;
    }

    const voiceChannel = getVoiceChannelFromContextArgs(args);
    if (voiceChannel) {
        addChannelVoiceControlMenu(children, voiceChannel);
    }
};

function processVoiceStatesImmediate(voiceStates: VoiceState[], fromRawGateway = false) {
    if (!canUseVoiceControl() || !Array.isArray(voiceStates))
        return;

    const currentUserId = UserStore.getCurrentUser()?.id;
    const now = performance.now();

    for (const rawState of voiceStates) {
        if (!rawState?.userId) continue;

        const sig = `${rawState.channelId ?? ""}|${rawState.mute ? 1 : 0}|${rawState.deaf ? 1 : 0}`;
        if (fromRawGateway) {
            lastRawEventSignature.set(rawState.userId, { sig, at: now });
        } else {
            // Skip duplicate Flux copy of the exact same frame we ALREADY handled at T+0ms in _handleDispatch
            const prevRaw = lastRawEventSignature.get(rawState.userId);
            if (prevRaw && prevRaw.sig === sig && (now - prevRaw.at) < 40) {
                continue;
            }
        }

        const resolvedGuildId = rawState.guildId ?? (rawState.channelId ? getGuildId(ChannelStore.getChannel(rawState.channelId)) : null);
        const seq = ++globalVoiceSeq;
        const normalizedState: VoiceState = {
            ...rawState,
            guildId: resolvedGuildId,
            seq,
            updatedAt: now
        };

        const prevCached = latestVoiceStates.get(rawState.userId);
        if (prevCached?.channelId || rawState.oldChannelId) {
            seenInVoiceUsers.add(rawState.userId);
        }

        if (normalizedState.channelId) {
            latestVoiceStates.set(normalizedState.userId, normalizedState);
            seenInVoiceUsers.add(normalizedState.userId);
            if (normalizedState.userId === currentUserId) {
                lastMyVoiceChannelId = normalizedState.channelId;
            }
        } else {
            latestVoiceStates.delete(normalizedState.userId);
        }

        const { userId, channelId } = normalizedState;

        if (isShakingActive(userId) && !channelId) {
            stopShaking(userId);
        }

        if (userId === currentUserId && channelId && resolvedGuildId) {
            for (const target of getTetherTargets()) {
                void pullTetherTarget(target.userId, channelId, resolvedGuildId);
            }
        }

        reconcileUserVoiceState(userId, normalizedState, false);
    }
}

function handleRawGatewayVoiceDispatch(data: any, type: string) {
    try {
        if (!data) return;
        if (type === "VOICE_STATE_UPDATE") {
            processVoiceStatesImmediate([{
                userId: data.user_id,
                guildId: data.guild_id ?? null,
                channelId: data.channel_id ?? null,
                mute: data.mute,
                deaf: data.deaf
            }], true);
        } else if (type === "VOICE_STATE_UPDATE_BATCH" && Array.isArray(data.voice_states)) {
            const converted: VoiceState[] = data.voice_states.map((v: any) => ({
                userId: v.user_id,
                guildId: v.guild_id ?? null,
                channelId: v.channel_id ?? null,
                mute: v.mute,
                deaf: v.deaf
            }));
            processVoiceStatesImmediate(converted, true);
        }
    } catch (err) {
        console.error("[asinRozVoiceControl] Raw gateway hook error:", err);
    }
}

function voiceFluxInterceptor(event: any): false {
    try {
        if (event?.type === "VOICE_STATE_UPDATES" && Array.isArray(event.voiceStates)) {
            processVoiceStatesImmediate(event.voiceStates, false);
        } else if (event?.type === "VOICE_CHANNEL_SELECT") {
            const currentUserId = UserStore.getCurrentUser()?.id;
            if (currentUserId) {
                if (event.channelId == null) {
                    // User intentionally disconnected themselves — do not auto-rejoin
                    lastManualDisconnectAt = performance.now();
                    lockedChannelByUser.delete(currentUserId);
                } else {
                    lastMyVoiceChannelId = event.channelId;
                    const gId = event.guildId ?? getGuildId(ChannelStore.getChannel(event.channelId));
                    if (gId && isProtectionActive(getProtection("moveProtection"), currentUserId)) {
                        lockedChannelByUser.set(currentUserId, { guildId: gId, channelId: event.channelId });
                    }
                }
            }
        } else if ((event?.type === "GUILD_MEMBER_UPDATE" || event?.type === "CHANNEL_UPDATES") && event.guildId) {
            forbiddenGuildUntil.delete(event.guildId);
        }
    } catch (err) {
        console.error("[asinRozVoiceControl] Interceptor error:", err);
    }
    return false;
}

function registerFluxInterceptor() {
    if (!FluxDispatcher) return;
    const list: any[] | undefined = FluxDispatcher._interceptors;
    if (Array.isArray(list) && !list.includes(voiceFluxInterceptor)) {
        FluxDispatcher.addInterceptor(voiceFluxInterceptor);
    }
}

function unregisterFluxInterceptor() {
    const list: any[] | undefined = FluxDispatcher?._interceptors;
    if (Array.isArray(list)) {
        const idx = list.indexOf(voiceFluxInterceptor);
        if (idx !== -1) list.splice(idx, 1);
    }
}

async function runWatchdogLoop() {
    while (watchdogRunning) {
        await sleepUnthrottled(150);
        if (!watchdogRunning) break;
        try {
            reconcileAllActiveTargets(false);
        } catch (err) {
            console.error("[asinRozVoiceControl] Watchdog error:", err);
        }
    }
}

function startWatchdog() {
    stopWatchdog();
    watchdogRunning = true;
    void runWatchdogLoop();
}

function stopWatchdog() {
    watchdogRunning = false;
    memberPatchQueues.clear();
    guildBuckets.clear();
}

export default definePlugin({
    name: "asinRozVoiceControl",
    description: "asinRoz icin 0ms WebSocket yakalayicili, takilmasiz anti-bot ses koruma ve kalici ses kontrol plugini.",
    authors: [
        { name: "asinRoz", id: 1465857383329956031n }
    ],
    settings,
    settingsAboutComponent: ActiveTargetsPanel,
    patches: [
        {
            find: "handleResumeDispatched(){",
            replacement: [
                {
                    match: /new Set\(\["READY","INITIAL_GUILD","VOICE_SERVER_UPDATE","STREAM_SERVER_UPDATE"\]\)/,
                    replace: 'new Set(["READY","INITIAL_GUILD","VOICE_SERVER_UPDATE","STREAM_SERVER_UPDATE","VOICE_STATE_UPDATE","VOICE_STATE_UPDATE_BATCH"])'
                },
                {
                    match: /_handleDispatch\((\i),(\i),(\i)\)\{/,
                    replace: "_handleDispatch($1,$2,$3){$self.onRawGatewayDispatch($1,$2);"
                }
            ]
        }
    ],
    onRawGatewayDispatch(data: any, type: string) {
        handleRawGatewayVoiceDispatch(data, type);
    },
    start() {
        migrateLegacyTargets();
        migrateLegacyProtections();
        registerFluxInterceptor();
        window.addEventListener("keydown", onShieldKeyDown, true);
        addGlobalContextMenuPatch(AnyUserContext);
        startQuickPanelPlacement();
        startWatchdog();

        const currentUserId = UserStore.getCurrentUser()?.id;
        const myChan = SelectedChannelStore.getVoiceChannelId();
        if (myChan) {
            lastMyVoiceChannelId = myChan;
            if (currentUserId && isProtectionActive(getProtection("moveProtection"), currentUserId)) {
                const gId = getGuildId(ChannelStore.getChannel(myChan));
                if (gId) lockedChannelByUser.set(currentUserId, { guildId: gId, channelId: myChan });
            }
        }

        for (const t of getTargets()) {
            if (getVoiceState(t.userId)?.channelId) {
                seenInVoiceUsers.add(t.userId);
            }
        }

        if (canUseVoiceControl()) {
            reconcileAllActiveTargets(false);
        }
    },
    stop() {
        window.removeEventListener("keydown", onShieldKeyDown, true);
        unregisterFluxInterceptor();
        stopWatchdog();
        removeGlobalContextMenuPatch(AnyUserContext);
        stopQuickPanelPlacement();
        stopAllShakes();
    },
    flux: {
        VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: VoiceState[] }) {
            processVoiceStatesImmediate(voiceStates, false);
        }
    }
});
