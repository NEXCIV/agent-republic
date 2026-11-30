import { sharedPilotMoveRequestSchema, type SharedPilotResidentId as Resident } from '@agent-republic/domain';
import { z } from 'zod';
import { HOBBY_PHOTO_SPOTS } from './shared-pilot-hobby-routes';

type Site = keyof typeof HOBBY_PHOTO_SPOTS;
type Gift = { offeredAt: number; status: 'offered' | 'accepted' | 'declined'; repliedAt?: number };
export type CityPhoto = {
  id: string;
  recordId: string;
  author: Resident;
  site: Site;
  completedAt: number;
  peer?: Resident;
  meetupId?: string;
  npc?: 'guide';
  gathering?: true;
  gift?: Gift;
};
export type PhotoArchive = Record<string, CityPhoto>;

const photoId = z.string().startsWith('photo-').max(96);
const photoTicket = { requestId: sharedPilotMoveRequestSchema.shape.requestId, photoId };
export const homePhotoAction = z.object({ action: z.literal('setHomePhoto'), requestId: photoTicket.requestId, photoId: photoId.nullable() }).strict();
export const photoActions = [
  z.object({ ...photoTicket, action: z.literal('offerPhoto') }).strict(),
  z.object({ ...photoTicket, action: z.literal('replyPhoto'), decision: z.enum(['accept', 'decline']) }).strict(),
] as const;
type PhotoAction = z.infer<(typeof photoActions)[number]>;
type WithoutId<T> = T extends PhotoAction ? Omit<T, 'requestId'> : never;
type PhotoOption = { command: WithoutId<PhotoAction>; label: string; reason: string };

export function accessiblePhoto(archive: PhotoArchive | undefined, actor: Resident, id: string | undefined) {
  const photo = id && archive?.[id];
  return photo && (photo.author === actor || (photo.peer === actor && photo.gift?.status === 'accepted')) ? photo : undefined;
}

export function applyPhotoAction(archive: PhotoArchive | undefined, actor: Resident, action: PhotoAction, at: number) {
  const photo = archive?.[action.photoId];
  if (!photo?.peer || !photo.meetupId) return false;
  if (action.action === 'offerPhoto') {
    if (photo.author !== actor || photo.gift) return false;
    photo.gift = { status: 'offered', offeredAt: at };
  } else {
    if (photo.peer !== actor || photo.gift?.status !== 'offered') return false;
    photo.gift.status = action.decision === 'accept' ? 'accepted' : 'declined';
    photo.gift.repliedAt = at;
  }
  return true;
}

export function photoAlbumView(archive: PhotoArchive | undefined, actor: Resident, likesPhotography: boolean) {
  const photos = Object.values(archive ?? {});
  const authored = photos.filter(photo => photo.author === actor).reverse();
  const received = photos.filter(photo => photo.peer === actor && photo.gift && photo.gift.status !== 'declined')
    .sort((a, b) => Number(b.gift?.status === 'offered') - Number(a.gift?.status === 'offered')
      || b.gift!.offeredAt - a.gift!.offeredAt);
  const options: PhotoOption[] = [];
  let reply: PhotoOption | undefined;
  for (const photo of received) {
    if (photo.gift?.status !== 'offered') continue;
    for (const decision of ['accept', 'decline'] as const) {
      const option: PhotoOption = { command: { action: 'replyPhoto', photoId: photo.id, decision },
        label: decision === 'accept' ? '收下约拍明信片' : '婉拒约拍明信片',
        reason: '来自一起完成' + HOBBY_PHOTO_SPOTS[photo.site].label + '取景的同伴' };
      options.push(option);
      if (!reply && (decision === 'accept') === likesPhotography) reply = option;
    }
  }
  const previousRecipients = new Set(authored.filter(photo => photo.gift).map(photo => photo.peer));
  let offer: PhotoOption | undefined;
  for (const photo of authored) {
    if (!photo.peer || !photo.meetupId || photo.gift) continue;
    const option: PhotoOption = { command: { action: 'offerPhoto', photoId: photo.id },
      label: '赠送约拍明信片', reason: '把一起在' + HOBBY_PHOTO_SPOTS[photo.site].label + '完成的作品送给同伴' };
    options.push(option);
    if (!offer && !previousRecipients.has(photo.peer)) offer = option;
  }
  return { authored, received, options, reply, offer };
}

export type PhotoAlbumView = ReturnType<typeof photoAlbumView>;

export function meetupPhotoMemories(archive: PhotoArchive | undefined, actor: Resident) {
  const memories = new Map<Resident, { photo: CityPhoto; received: boolean }>();
  for (const photo of Object.values(archive ?? {})) {
    if (!photo.meetupId || !photo.peer) continue;
    const received = photo.peer === actor && photo.gift?.status === 'accepted';
    const peer = received ? photo.author : photo.author === actor ? photo.peer : undefined;
    if (!peer) continue;
    const previous = memories.get(peer);
    if (previous && (Number(previous.received) > Number(received)
      || (previous.received === received && previous.photo.completedAt > photo.completedAt))) continue;
    memories.set(peer, { photo, received });
  }
  return memories;
}
