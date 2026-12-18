/*
 * Vencord, a Discord client mod
 * ClearDM Plugin - Purge own messages in DMs
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { Paragraph } from "@components/Paragraph";
import definePlugin, { OptionType } from "@utils/types";
import type { Channel, ToastVariant, User } from "@vencord/discord-types";
import {
    ChannelStore,
    ConfirmModal,
    Menu,
    MessageActions,
    openModal,
    React,
    RestAPI,
    showToast,
    UserStore
} from "@webpack/common";

export interface ActiveClearDMTarget {
    userId: string;
    channelId: string;
    displayName: string;
    avatarUrl: string;
    deletedCount: number;
    isDeleting: boolean;
}

export const activeClearDMList: ActiveClearDMTarget[] = [];

export function getActiveClearDMTargets(): ActiveClearDMTarget[] {
    return [...activeClearDMList];
}

export function stopClearDM(channelId?: string) {
    stopRequested = true;
    if (channelId) {
        const idx = activeClearDMList.findIndex(t => t.channelId === channelId);
        if (idx !== -1) activeClearDMList.splice(idx, 1);
    } else {
        activeClearDMList.length = 0;
    }
}

function notify(text: string, variant: ToastVariant = "default") {
    showToast({ text, variant });
}

const NON_DELETABLE_MESSAGE_TYPES = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 16, 17, 18, 21, 22, 24, 25]);

const settings = definePluginSettings({
    delay: {
        type: OptionType.SLIDER,
        description: "Mesaj silme gecikmesi (ms) - Rate-limit koruması otomatiktir (hızlı silme için 800-1100ms idealdir)",
        default: 1000,
        markers: [400, 700, 1000, 1300, 1600, 2000, 3000],
        stickToMarkers: false
    }
});

let isDeleting = false;
let stopRequested = false;

async function startPurge(channelId: string, displayName: string, targetUserId: string, avatarUrl: string) {
    if (isDeleting) {
        notify("Zaten devam eden bir silme işlemi var!", "critical");
        return;
    }

    const currentUser = UserStore.getCurrentUser();
    if (!currentUser) {
        notify("Kullanıcı bilgisi alınamadı!", "critical");
        return;
    }

    isDeleting = true;
    stopRequested = false;
    let totalDeleted = 0;

    const currentTarget: ActiveClearDMTarget = {
        userId: targetUserId,
        channelId,
        displayName,
        avatarUrl,
        deletedCount: 0,
        isDeleting: true
    };
    activeClearDMList.push(currentTarget);

    notify(`${displayName} sohbetindeki tüm mesajlarınız silinmeye başlandı...`, "default");

    try {
        let sweepCount = 0;
        const MAX_SWEEPS = 25;

        while (!stopRequested && sweepCount < MAX_SWEEPS) {
            sweepCount++;
            let deletedInThisSweep = 0;
            let lastMessageId: string | null = null;
            let keepPaging = true;

            while (keepPaging && !stopRequested) {
                let url = `/channels/${channelId}/messages?limit=100`;
                if (lastMessageId) {
                    url += `&before=${lastMessageId}`;
                }

                let res: any = null;
                try {
                    res = await RestAPI.get({ url });
                } catch (err: any) {
                    if (err?.status === 429) {
                        const retryAfter = Math.ceil(Number(err.body?.retry_after || 1.5) * 1000);
                        await new Promise(r => setTimeout(r, retryAfter + 250));
                        continue;
                    }
                    console.error("[ClearDM] Mesajlar çekilirken hata:", err);
                    break;
                }

                const messages = res?.body;
                if (!messages || !Array.isArray(messages) || messages.length === 0) {
                    keepPaging = false;
                    break;
                }

                // Sayfa sonundaki en eski mesajın ID'sini sonraki sayfa için kaydet
                const nextLastId = messages[messages.length - 1]?.id;

                // Sadece mevcut kullanıcının kendi silinebilir mesajlarını bul (arama/pin sistem mesajlarını atla)
                const myMessages = messages.filter((m: any) =>
                    m?.author?.id === currentUser.id &&
                    !NON_DELETABLE_MESSAGE_TYPES.has(m?.type)
                );

                for (const msg of myMessages) {
                    if (stopRequested) break;

                    let deleted = false;
                    let retries = 0;

                    while (!deleted && retries < 4 && !stopRequested) {
                        try {
                            await MessageActions.deleteMessage(channelId, msg.id);
                            deleted = true;
                            deletedInThisSweep++;
                            totalDeleted++;
                            currentTarget.deletedCount = totalDeleted;

                            if (totalDeleted % 5 === 0) {
                                notify(`${totalDeleted} mesaj silindi...`, "default");
                            }

                            await new Promise(r => setTimeout(r, settings.store.delay));
                        } catch (err: any) {
                            const status = err?.status;
                            const code = err?.body?.code;
                            if (status === 429) {
                                const retryAfter = Math.ceil(Number(err.body?.retry_after || 1.5) * 1000);
                                notify(`Hız sınırı bekleniyor (${(retryAfter / 1000).toFixed(1)}s)...`, "default");
                                await new Promise(r => setTimeout(r, retryAfter + 200));
                            } else if (status === 404 || status === 403 || code === 50021) {
                                // Mesaj zaten silinmiş veya silinemeyen sistem mesajı
                                deleted = true;
                            } else {
                                retries++;
                                await new Promise(r => setTimeout(r, 600));
                            }
                        }
                    }
                }

                if (!nextLastId || nextLastId === lastMessageId || messages.length < 100) {
                    keepPaging = false;
                } else {
                    lastMessageId = nextLastId;
                }
            }

            // Bu taramada hiç mesaj silinmediyse tüm geçmiş tamamen temizlenmiştir
            if (deletedInThisSweep === 0) {
                break;
            }
        }

        if (stopRequested) {
            notify(`İşlem durduruldu. Toplam ${totalDeleted} mesaj silindi.`, "default");
        } else {
            notify(`Temizleme tamamlandı! Toplam ${totalDeleted} mesaj silindi.`, "success");
        }
    } catch (error) {
        console.error("[ClearDM] Mesajlar silinirken hata oluştu:", error);
        notify("Mesajlar silinirken bir hata oluştu.", "critical");
    } finally {
        isDeleting = false;
        stopRequested = false;
        const idx = activeClearDMList.indexOf(currentTarget);
        if (idx !== -1) activeClearDMList.splice(idx, 1);
    }
}

function promptPurge(channelId: string, displayName: string, targetUserId: string, avatarUrl: string) {
    if (isDeleting) {
        stopClearDM(channelId);
        notify("Silme işlemi durduruluyor...", "default");
        return;
    }

    openModal(modalProps => (
        <ConfirmModal
            {...modalProps}
            title="Clear DM - Mesajları Temizle"
            confirmText="Evet, Bütün Mesajlarımı Sil"
            cancelText="Vazgeç"
            variant="critical-primary"
            onConfirm={() => {
                startPurge(channelId, displayName, targetUserId, avatarUrl);
            }}
        >
            <div>
                <Paragraph size="md" weight="medium">
                    <strong>{displayName}</strong> ile olan bu sohbetteki <span style={{ color: "var(--text-danger)" }}>tüm mesajlarınızı</span> silmek istediğinize emin misiniz?
                </Paragraph>
                <Paragraph style={{ marginTop: 8 }}>
                    Bu işlem yalnızca sizin gönderdiğiniz mesajları kalıcı olarak silecektir. İşlem başladıktan sonra panelden veya menüden istediğiniz zaman durdurabilirsiniz.
                </Paragraph>
            </div>
        </ConfirmModal>
    ));
}

interface UserContextProps {
    channel?: Channel;
    user?: User;
}

const UserContextMenuPatch: NavContextMenuPatchCallback = (children, { user, channel }: UserContextProps) => {
    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!user || user.id === currentUserId) return;

    const channelId = channel?.id || (ChannelStore.getDMFromUserId && ChannelStore.getDMFromUserId(user.id));
    if (!channelId) return;

    const displayName = user.globalName || user.username;
    const avatarUrl = user.getAvatarURL?.(void 0, 96, false) || "";

    children.unshift(
        <Menu.MenuGroup key="vc-clear-dm-group">
            <Menu.MenuItem
                id="vc-clear-dm"
                label={isDeleting ? "Silme İşlemini Durdur" : "Clear DM"}
                color={isDeleting ? "danger" : "default"}
                action={() => promptPurge(channelId, displayName, user.id, avatarUrl)}
            />
        </Menu.MenuGroup>
    );
};

interface GdmContextProps {
    channel?: Channel;
}

const GdmContextMenuPatch: NavContextMenuPatchCallback = (children, { channel }: GdmContextProps) => {
    if (!channel || (channel.type !== 1 && channel.type !== 3)) return;

    const recipientId = channel.recipients?.[0] || "";
    const recipientUser = recipientId ? UserStore.getUser(recipientId) : undefined;
    const displayName = channel.name || recipientUser?.globalName || recipientUser?.username || "bu DM";
    const avatarUrl = recipientUser?.getAvatarURL?.(void 0, 96, false) || "";

    children.unshift(
        <Menu.MenuGroup key="vc-clear-dm-gdm-group">
            <Menu.MenuItem
                id="vc-clear-dm-gdm"
                label={isDeleting ? "Silme İşlemini Durdur" : "Clear DM"}
                color={isDeleting ? "danger" : "default"}
                action={() => promptPurge(channel.id, displayName, recipientId, avatarUrl)}
            />
        </Menu.MenuGroup>
    );
};

export default definePlugin({
    name: "ClearDM",
    description: "DM geçmişinizdeki kendi mesajlarınızı sağ tık menüsünden tek tıkla onaylayarak silmenizi sağlar.",
    authors: [
        {
            name: "nokk5",
            id: 0n
        }
    ],
    settings,
    contextMenus: {
        "user-context": UserContextMenuPatch,
        "gdm-context": GdmContextMenuPatch
    }
});
