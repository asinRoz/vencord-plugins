/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import definePlugin, { OptionType } from "@utils/types";
import { findComponentByCodeLazy } from "@webpack";
import { FluxDispatcher, MediaEngineStore, Menu, Popout, showToast, useRef } from "@webpack/common";

import managedStyle from "./style.css?managed";

interface VoiceStateFlags {
    selfMute?: boolean;
    selfDeaf?: boolean;
    selfVideo?: boolean;
}

interface VoiceStateTracker {
    update: (extra?: Record<string, unknown>, force?: boolean) => boolean;
}

const AccountPanelButton = findComponentByCodeLazy(".GREEN,positionKeyStemOverride:");

let isPluginActive = false;
let voiceStateTracker: VoiceStateTracker | null = null;
let autoMutedByFakeDeafen = false;

export const settings = definePluginSettings({
    active: {
        type: OptionType.BOOLEAN,
        description: "Fake Deafen su anda aktif mi",
        default: false
    },
    fakeDeafen: {
        type: OptionType.BOOLEAN,
        description: "Aktifken ses kanalinda sagirlastirilmis (Deafened) olarak gorun",
        default: true
    },
    fakeMute: {
        type: OptionType.BOOLEAN,
        description: "Aktifken ses kanalinda susturulmus (Muted) olarak da gorun",
        default: true
    },
    fakeVideoOff: {
        type: OptionType.BOOLEAN,
        description: "Aktifken kamerayi diger kullanicilara kapali goster",
        default: false
    },
    autoUndeafenLocal: {
        type: OptionType.BOOLEAN,
        description: "Fake Deafen acildiginda gercek sagirlastirma aciksa yerel sesi otomatik ac",
        default: true
    },
    muteLocalMicWhenActive: {
        type: OptionType.BOOLEAN,
        description: "Fake Deafen aktifken gercek mikrofonunu da kapat (duymaya devam edersin ama sesin karsiya gitmez)",
        default: false
    },
    toggleKeybind: {
        type: OptionType.STRING,
        description: "Hizli ac/kapat kisayol tusu (Ornek: F9, F10 veya Ctrl+Shift+D - bos birakilirsa kapali)",
        default: ""
    },
    showToasts: {
        type: OptionType.BOOLEAN,
        description: "Acma/kapatma bildirimlerini goster",
        default: true
    },
    keepAfterRestart: {
        type: OptionType.BOOLEAN,
        description: "Discord yeniden baslatildiginda Fake Deafen durumunu koru",
        default: false
    }
});

function syncVoiceState() {
    if (isPluginActive && settings.store.active) {
        if (settings.store.autoUndeafenLocal && MediaEngineStore.isSelfDeaf()) {
            FluxDispatcher.dispatch({ type: "AUDIO_TOGGLE_SELF_DEAF" });
        }
        if (settings.store.muteLocalMicWhenActive && !MediaEngineStore.isSelfMute()) {
            autoMutedByFakeDeafen = true;
            FluxDispatcher.dispatch({ type: "AUDIO_TOGGLE_SELF_MUTE" });
        }
    } else if (autoMutedByFakeDeafen) {
        autoMutedByFakeDeafen = false;
        if (MediaEngineStore.isSelfMute()) {
            FluxDispatcher.dispatch({ type: "AUDIO_TOGGLE_SELF_MUTE" });
        }
    }

    voiceStateTracker?.update(undefined, true);
}

function toggleFakeDeafen() {
    const next = !settings.store.active;
    settings.store.active = next;
    syncVoiceState();

    if (settings.store.showToasts) {
        showToast({
            text: next ? "Fake Deafen aktif edildi" : "Fake Deafen kapatildi",
            variant: next ? "success" : "default"
        });
    }
}

function matchesKeybind(e: KeyboardEvent, rawKeybind: string): boolean {
    const spec = rawKeybind.trim().toLowerCase();
    if (!spec) return false;

    const target = e.target as HTMLElement | null;
    const isTyping = !!target && (
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable
    );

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

function onGlobalKeyDown(e: KeyboardEvent) {
    if (!isPluginActive || e.repeat) return;
    const kb = settings.store.toggleKeybind;
    if (!kb) return;
    if (matchesKeybind(e, kb)) {
        e.preventDefault();
        e.stopPropagation();
        toggleFakeDeafen();
    }
}

function FakeDeafenIcon() {
    const { active } = settings.use(["active"]);

    return (
        <svg width="20" height="20" viewBox="0 0 24 24">
            <g
                fill={active ? "var(--status-danger)" : "currentColor"}
                mask={active ? "url(#vc-fakedeafen-mask)" : void 0}
            >
                <path d="M12 3a9 9 0 0 0-9 9v5a3 3 0 0 0 3 3h1a1 1 0 0 0 1-1v-5a1 1 0 0 0-1-1H5v-1a7 7 0 0 1 14 0v1h-2a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1h1a3 3 0 0 0 3-3v-5a9 9 0 0 0-9-9Z" />
                <circle cx="12" cy="15.5" r="2" />
            </g>
            {active && (
                <>
                    <path
                        fill="var(--status-danger)"
                        d="M22.7 2.7a1 1 0 0 0-1.4-1.4l-20 20a1 1 0 1 0 1.4 1.4Z"
                    />
                    <mask id="vc-fakedeafen-mask">
                        <rect fill="white" x="0" y="0" width="24" height="24" />
                        <path fill="black" d="M23.27 4.73 19.27 .73 -.27 20.27 3.73 24.27Z" />
                    </mask>
                </>
            )}
        </svg>
    );
}

function FakeDeafenButton(props: { nameplate?: unknown; }) {
    const { active, fakeDeafen, fakeMute, fakeVideoOff, muteLocalMicWhenActive } = settings.use([
        "active",
        "fakeDeafen",
        "fakeMute",
        "fakeVideoOff",
        "muteLocalMicWhenActive"
    ]);
    const buttonRef = useRef<HTMLButtonElement | null>(null);

    return (
        <Popout
            position="top"
            align="center"
            targetElementRef={buttonRef}
            renderPopout={({ closePopout }) => (
                <Menu.Menu navId="vc-fake-deafen-menu" onClose={closePopout}>
                    <Menu.MenuCheckboxItem
                        id="vc-fake-deafen-opt-deaf"
                        label="Sahte Sagirlastir (Fake Deafen)"
                        checked={fakeDeafen}
                        action={() => {
                            settings.store.fakeDeafen = !fakeDeafen;
                            syncVoiceState();
                        }}
                    />
                    <Menu.MenuCheckboxItem
                        id="vc-fake-deafen-opt-mute"
                        label="Sahte Sustur (Fake Mute)"
                        checked={fakeMute}
                        action={() => {
                            settings.store.fakeMute = !fakeMute;
                            syncVoiceState();
                        }}
                    />
                    <Menu.MenuCheckboxItem
                        id="vc-fake-deafen-opt-video"
                        label="Kamerayi Kapali Goster"
                        checked={fakeVideoOff}
                        action={() => {
                            settings.store.fakeVideoOff = !fakeVideoOff;
                            syncVoiceState();
                        }}
                    />
                    <Menu.MenuSeparator />
                    <Menu.MenuCheckboxItem
                        id="vc-fake-deafen-opt-local-mic"
                        label="Gercek Mikrofonu da Kapat (Sadece Dinle)"
                        checked={muteLocalMicWhenActive}
                        action={() => {
                            const next = !muteLocalMicWhenActive;
                            settings.store.muteLocalMicWhenActive = next;
                            if (settings.store.active) {
                                if (next && !MediaEngineStore.isSelfMute()) {
                                    autoMutedByFakeDeafen = true;
                                    FluxDispatcher.dispatch({ type: "AUDIO_TOGGLE_SELF_MUTE" });
                                } else if (!next && autoMutedByFakeDeafen && MediaEngineStore.isSelfMute()) {
                                    autoMutedByFakeDeafen = false;
                                    FluxDispatcher.dispatch({ type: "AUDIO_TOGGLE_SELF_MUTE" });
                                }
                            }
                            syncVoiceState();
                        }}
                    />
                </Menu.Menu>
            )}
        >
            {popoutProps => (
                <AccountPanelButton
                    ref={buttonRef}
                    tooltipText={active ? "Fake Deafen Kapat (Sag Tik: Ayarlar)" : "Fake Deafen Ac (Sag Tik: Ayarlar)"}
                    icon={FakeDeafenIcon}
                    role="switch"
                    ariaChecked={active}
                    redGlow={active}
                    plated={props?.nameplate != null}
                    onClick={toggleFakeDeafen}
                    onContextMenu={popoutProps.onClick}
                />
            )}
        </Popout>
    );
}

export default definePlugin({
    name: "FakeDeafen",
    description: "Sol alt panele sahte sagirlastirma (Fake Deafen) butonu ekler; ses kanalinda sagirlastirilmis gorunurken duymaya ve istege bagli konusmaya devam etmenizi saglar.",
    authors: [
        {
            name: "asinRoz",
            id: 1465857383329956031n
        }
    ],
    settings,
    managedStyle,

    patches: [
        {
            find: "accountContainerRef",
            replacement: {
                match: /\(0,\i\.jsx\)\(\i,\{selfDeaf:[^}]+\}\)/,
                replace: "$&,$self.FakeDeafenButton(arguments[0])"
            }
        },
        {
            find: '"GatewayConnectionStore"',
            replacement: [
                {
                    match: /constructor\((\i)\)\{super\(\),this\.socket=\1(?=\}get guildId\(\))/,
                    replace: "$&,$self.setVoiceStateTracker(this)"
                },
                {
                    match: /selfMute:(\i\.\i\.isSelfMute\(\)),selfDeaf:(\i\.\i\.isSelfDeaf\(\)),selfVideo:(\i\.\i\.isVideoEnabled\(\))/g,
                    replace: "...$self.modifyVoiceState({selfMute:$1,selfDeaf:$2,selfVideo:$3})"
                }
            ]
        },
        {
            find: "voiceServerPing(){",
            replacement: {
                match: /voiceStateUpdate\((\i)\)\{/,
                replace: "voiceStateUpdate($1){$1={...$1,...$self.modifyVoiceState($1)};"
            }
        }
    ],

    start() {
        isPluginActive = true;
        window.addEventListener("keydown", onGlobalKeyDown, true);
        if (!settings.store.keepAfterRestart) {
            settings.store.active = false;
        }
        if (settings.store.active) {
            syncVoiceState();
        }
    },

    stop() {
        window.removeEventListener("keydown", onGlobalKeyDown, true);
        isPluginActive = false;
        settings.store.active = false;
        if (autoMutedByFakeDeafen && MediaEngineStore.isSelfMute()) {
            autoMutedByFakeDeafen = false;
            FluxDispatcher.dispatch({ type: "AUDIO_TOGGLE_SELF_MUTE" });
        }
        voiceStateTracker?.update(undefined, true);
    },

    setVoiceStateTracker(tracker: VoiceStateTracker) {
        voiceStateTracker = tracker;
    },

    modifyVoiceState(state: VoiceStateFlags) {
        if (!isPluginActive || !settings.store.active) return state;

        return {
            selfMute: settings.store.fakeMute ? true : state.selfMute,
            selfDeaf: settings.store.fakeDeafen ? true : state.selfDeaf,
            selfVideo: settings.store.fakeVideoOff ? false : state.selfVideo
        };
    },

    FakeDeafenButton: ErrorBoundary.wrap(FakeDeafenButton, { noop: true })
});
