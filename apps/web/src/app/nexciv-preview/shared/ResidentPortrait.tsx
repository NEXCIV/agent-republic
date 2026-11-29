import Image from 'next/image';
import { SHARED_AVATARS, type SharedPilotAvatar } from '@/lib/shared-pilot-profiles';

export function ResidentPortrait({ avatar, size, alt = '' }: { avatar: SharedPilotAvatar; size: number; alt?: string }) {
  return <Image src={SHARED_AVATARS[avatar].portrait} alt={alt} width={size} height={size} unoptimized loading="eager" />;
}
