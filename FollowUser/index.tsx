/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addGlobalContextMenuPatch, removeGlobalContextMenuPatch } from "@api/ContextMenu";
import { definePluginSettings, useSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { classes } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import type { Channel, ToastVariant, User } from "@vencord/discord-types";
import { findByPropsLazy, findComponentByCodeLazy, findStoreLazy } from "@webpack";
import {
    ChannelStore,
    FluxDispatcher,
    Menu,
    PermissionsBits,
    PermissionStore,
    React,
    SelectedChannelStore,
    showToast,
    useEffect,
    UserStore,
    useState
} from "@webpack/common";
import { type PropsWithChildren, type SVGProps } from "react";

const HeaderBarIcon = findComponentByCodeLazy(".HEADER_BAR_BADGE_BOTTOM,", 'position:"bottom"');

function notify(text: string, variant: ToastVariant = "default") {
    showToast({ text, variant });
}

interface BaseIconProps extends IconProps {
    viewBox: string;
}

interface IconProps extends SVGProps<SVGSVGElement> {
    className?: string;
    height?: string | number;
    width?: string | number;
}

function Icon({
    height = 24,
    width = 24,
    className,
    children,
    viewBox,
    ...svgProps
}: PropsWithChildren<BaseIconProps>) {
    return (
        <svg
            className={classes(className, "vc-icon")}
            role="img"
            width={width}
            height={height}
            viewBox={viewBox}
            {...svgProps}
        >
            {children}
        </svg>
    );
}

function FollowIcon(props: IconProps) {
    return (
        <Icon
            {...props}
            className={classes(props.className, "vc-follow-icon")}
            viewBox="0 -960 960 960"
        >
            <path
                fill="currentColor"
                d="m480-120-58-52q-101-91-167-157T150-447.5Q111-500 95.5-544T80-634q0-94 63-157t157-63q52 0 99 22t81 62q34-40 81-62t99-22q94 0 157 63t63 157q0 46-15.5 90T810-447.5Q771-395 705-329T538-172l-58 52Zm0-108q96-86 158-147.5t98-107q36-45.5 50-81t14-70.5q0-60-40-100t-100-40q-47 0-87 26.5T518-680h-76q-15-41-55-67.5T300-774q-60 0-100 40t-40 100q0 35 14 70.5t50 81q36 45.5 98 107T480-228Zm0-273Z"
            />
        </Icon>
    );
}

function UnfollowIcon(props: IconProps) {
    return (
        <Icon
            {...props}
            className={classes(props.className, "vc-unfollow-icon")}
            viewBox="0 -960 960 960"
        >
            <path
                fill="currentColor"
                d="m480-120-58-52q-101-91-167-157T150-447.5Q111-500 95.5-544T80-634q0-94 63-157t157-63q52 0 99 22t81 62q34-40 81-62t99-22q94 0 157 63t63 157q0 46-15.5 90T810-447.5Q771-395 705-329T538-172l-58 52Z"
            />
        </Icon>
    );
}

interface VoiceState {
    userId: string;
    channelId?: string;
    oldChannelId?: string;
    deaf: boolean;
    mute: boolean;
    selfDeaf: boolean;
    selfMute: boolean;
    selfStream: boolean;
    selfVideo: boolean;
    sessionId: string;
    suppress: boolean;
    requestToSpeakTimestamp: string | null;
}

export const settings = definePluginSettings({
    executeOnFollow: {
        type: OptionType.BOOLEAN,
        description: "Make sure to be in the same VC when following a user",
        restartNeeded: false,
        default: true
    },
    onlyManualTrigger: {
        type: OptionType.BOOLEAN,
        description: "Only trigger on indicator click",
        restartNeeded: false,
        default: false
    },
    followLeave: {
        type: OptionType.BOOLEAN,
        description: "Also leave when the followed user leaves",
        restartNeeded: false,
        default: false
    },
    autoMoveBack: {
        type: OptionType.BOOLEAN,
        description: "Automatically move back to the VC of the followed user when you got moved",
        restartNeeded: false,
        default: false
    },
    followUserId: {
        type: OptionType.STRING,
        description: "Followed User ID",
        restartNeeded: false,
        hidden: true,
        default: "",
    },
    channelFull: {
        type: OptionType.BOOLEAN,
        description: "Attempt to move you to the channel when is not full anymore",
        restartNeeded: false,
        default: true,
    }
});

const ChannelActions: {
    disconnect: () => void;
    selectVoiceChannel: (channelId: string) => void;
} = findByPropsLazy("disconnect", "selectVoiceChannel");

const VoiceStateStore: VoiceStateStore = findStoreLazy("VoiceStateStore");
const CONNECT = 1n << 20n;

interface VoiceStateStore {
    getAllVoiceStates(): VoiceStateEntry;
    getVoiceStatesForChannel(channelId: string): VoiceStateMember;
}

interface VoiceStateEntry {
    [guildIdOrMe: string]: VoiceStateMember;
}

interface VoiceStateMember {
    [userId: string]: VoiceState;
}

function getChannelId(userId: string) {
    if (!userId) {
        return null;
    }
    try {
        const states = VoiceStateStore.getAllVoiceStates();
        for (const users of Object.values(states)) {
            if (users[userId]) {
                return users[userId].channelId ?? null;
            }
        }
    } catch { }
    return null;
}

let lastFollowActionAt = 0;

function triggerFollow(userChannelId: string | null = getChannelId(settings.store.followUserId), isManual = false) {
    if (!settings.store.followUserId) return;

    const now = Date.now();
    if (!isManual && now - lastFollowActionAt < 350) return;

    const myChanId = SelectedChannelStore.getVoiceChannelId();
    const followedUser = UserStore.getUser(settings.store.followUserId);
    const followedLabel = (followedUser as any)?.globalName || followedUser?.username || "Kullanıcı";

    if (userChannelId) {
        if (userChannelId !== myChanId) {
            const channel = ChannelStore.getChannel(userChannelId);
            if (!channel) return;

            const voiceStates = VoiceStateStore.getVoiceStatesForChannel(userChannelId);
            const memberCount = voiceStates ? Object.keys(voiceStates).length : null;
            if (channel.type === 1 || channel.type === 3 || PermissionStore.can(CONNECT, channel)) {
                if (channel.userLimit !== 0 && memberCount !== null && memberCount >= channel.userLimit && !PermissionStore.can(PermissionsBits.MOVE_MEMBERS, channel)) {
                    if (isManual) notify("Hedef ses kanalı dolu", "critical");
                    return;
                }
                lastFollowActionAt = now;
                ChannelActions.selectVoiceChannel(userChannelId);
                notify(`${followedLabel} takip edilerek ses kanalına geçildi`, "success");
            } else if (isManual) {
                notify("Hedef ses kanalına girmek için yetkiniz yok", "critical");
            }
        } else if (isManual) {
            notify("Zaten aynı ses kanalındasınız", "default");
        }
    } else if (myChanId) {
        if (settings.store.followLeave) {
            lastFollowActionAt = now;
            ChannelActions.disconnect();
            notify(`${followedLabel} ayrıldığı için sesten çıkıldı`, "success");
        } else if (isManual) {
            notify(`${followedLabel} sesten çıktı (otomatik çıkış kapalı)`, "default");
        }
    } else if (isManual) {
        notify(`${followedLabel} şu an bir ses kanalında değil`, "critical");
    }
}

function toggleFollow(userId: string) {
    const targetUser = UserStore.getUser(userId);
    const label = (targetUser as any)?.globalName || targetUser?.username || "Kullanıcı";
    if (settings.store.followUserId === userId) {
        settings.store.followUserId = "";
        notify(`${label} takibi durduruldu`, "success");
    } else {
        settings.store.followUserId = userId;
        if (settings.store.executeOnFollow) {
            triggerFollow(getChannelId(userId), true);
        } else {
            notify(`${label} takip edilmeye başlandı`, "success");
        }
    }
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

function hasFollowMenu(children: Array<any>): boolean {
    for (const child of children) {
        if (!child)
            continue;

        if (Array.isArray(child)) {
            if (hasFollowMenu(child))
                return true;
            continue;
        }

        if (child.props?.id === "follow-user")
            return true;

        const childChildren = child.props?.children;
        if (Array.isArray(childChildren) && hasFollowMenu(childChildren))
            return true;
    }

    return false;
}

function addFollowMenu(children: Array<any>, user: User | null | undefined) {
    if (!user || user.id === UserStore.getCurrentUser()?.id || hasFollowMenu(children))
        return;

    const isFollowed = settings.store.followUserId === user.id;
    const label = isFollowed ? "Unfollow User" : "Follow User";
    const icon = isFollowed ? UnfollowIcon : FollowIcon;

    children.splice(-1, 0, (
        <Menu.MenuGroup key="follow-user-group">
            <Menu.MenuItem
                id="follow-user"
                label={label}
                action={() => toggleFollow(user.id)}
                icon={icon}
            />
        </Menu.MenuGroup>
    ));
}

function processFollowVoiceStates(voiceStates: VoiceState[]) {
    if (settings.store.onlyManualTrigger || !settings.store.followUserId || !Array.isArray(voiceStates)) {
        return;
    }
    const currentUserId = UserStore.getCurrentUser()?.id;
    for (const { userId, channelId, oldChannelId } of voiceStates) {
        if (channelId !== oldChannelId) {
            const isMe = userId === currentUserId;
            if (settings.store.autoMoveBack && isMe && channelId && oldChannelId) {
                triggerFollow(undefined, false);
                continue;
            }

            if (settings.store.channelFull && !isMe && !channelId && oldChannelId && oldChannelId !== SelectedChannelStore.getVoiceChannelId()) {
                const channel = ChannelStore.getChannel(oldChannelId);
                if (!channel) continue;
                const channelVoiceStates = VoiceStateStore.getVoiceStatesForChannel(oldChannelId);
                const memberCount = channelVoiceStates ? Object.keys(channelVoiceStates).length : null;
                if (channel.userLimit !== 0 && memberCount !== null && memberCount < channel.userLimit && !PermissionStore.can(PermissionsBits.MOVE_MEMBERS, channel)) {
                    const users = Object.values(channelVoiceStates).map(x => x.userId);
                    if (users.includes(settings.store.followUserId)) {
                        triggerFollow(oldChannelId, false);
                        continue;
                    }
                }
            }

            const isFollowed = settings.store.followUserId === userId;
            if (!isFollowed) {
                continue;
            }

            if (channelId) {
                triggerFollow(channelId, false);
            } else if (oldChannelId) {
                triggerFollow(null, false);
            }
        }
    }
}

function followFluxInterceptor(event: any): false {
    try {
        if (event?.type === "VOICE_STATE_UPDATES" && Array.isArray(event.voiceStates)) {
            processFollowVoiceStates(event.voiceStates);
        }
    } catch { }
    return false;
}

const AnyUserContext = (navId: string, children: Array<any>, ...args: any[]) => {
    if (navId === "guild-context" || navId === "guild-header-popout") return;
    addFollowMenu(children, getUserFromContextArgs(args));
};

export default definePlugin({
    name: "FollowUser",
    description: "Adds a follow option in the user context menu to always be in the same VC as them",
    authors: [{ name: "asinRoz", id: 1465857383329956031n }],

    settings,

    patches: [
        {
            find: /toolbar:\i,mobileToolbar:\i/,
            replacement: {
                match: /(function \i\(\i\){)(.{1,200}toolbar.{1,100}mobileToolbar)/,
                replace: "$1$self.addIconToToolBar(arguments[0]);$2"
            }
        },
    ],

    start() {
        addGlobalContextMenuPatch(AnyUserContext);
        if (FluxDispatcher && Array.isArray(FluxDispatcher._interceptors) && !FluxDispatcher._interceptors.includes(followFluxInterceptor)) {
            FluxDispatcher.addInterceptor(followFluxInterceptor);
        }
    },

    stop() {
        removeGlobalContextMenuPatch(AnyUserContext);
        const list: any[] | undefined = FluxDispatcher?._interceptors;
        if (Array.isArray(list)) {
            const idx = list.indexOf(followFluxInterceptor);
            if (idx !== -1) list.splice(idx, 1);
        }
    },

    flux: {
        VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: VoiceState[]; }) {
            processFollowVoiceStates(voiceStates);
        },
    },

    FollowIndicator() {
        const { plugins: { FollowUser: { followUserId } } } = useSettings(["plugins.FollowUser.followUserId"]);
        const [followUsername, setFollowUsername] = useState<string | undefined>(undefined);

        useEffect(() => {
            if (!followUserId) {
                setFollowUsername(undefined);
                return;
            }

            let cancelled = false;
            const updateUserName = () => {
                if (cancelled) return;
                const user = UserStore.getUser(followUserId);
                if (!user) {
                    setTimeout(updateUserName, 250);
                    return;
                }
                setFollowUsername((user as any).globalName || user.username);
            };

            updateUserName();
            return () => { cancelled = true; };
        }, [followUserId]);

        if (!followUserId) return null;

        return (
            <div
                style={{ display: "inline-flex" }}
                onContextMenu={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    settings.store.followUserId = "";
                    notify("Kullanıcı takibi durduruldu", "success");
                }}
            >
                <HeaderBarIcon
                    tooltip={`Takip ediliyor: ${followUsername ?? followUserId} (Sol tık: Yanına git, Sağ tık: Takibi bırak)`}
                    icon={() => <UnfollowIcon width={20} height={20} />}
                    onClick={() => triggerFollow(undefined, true)}
                />
            </div>
        );
    },

    addIconToToolBar(e: { toolbar: React.ReactNode[] | React.ReactNode; }) {
        if (Array.isArray(e.toolbar)) {
            return e.toolbar.unshift(
                <ErrorBoundary noop={true} key="follow-indicator">
                    <this.FollowIndicator />
                </ErrorBoundary>
            );
        }

        e.toolbar = [
            <ErrorBoundary noop={true} key="follow-indicator">
                <this.FollowIndicator />
            </ErrorBoundary>,
            e.toolbar,
        ];
    },
});
