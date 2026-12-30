import { Capacitor } from '@capacitor/core';

export async function chooseNativeProfilePhoto(source) {
  const { Camera, EncodingType, MediaTypeSelection } = await import('@capacitor/camera');
  const media = source === 'camera'
    ? await Camera.takePhoto({ quality: 90, targetWidth: 2400, targetHeight: 2400, encodingType: EncodingType.JPEG, saveToGallery: false, includeMetadata: true })
    : (await Camera.chooseFromGallery({ mediaType: MediaTypeSelection.Photo, allowMultipleSelection: false, includeMetadata: true })).results?.[0];
  if (!media) return null;
  if (Number(media.metadata?.size) > 10 * 1024 * 1024) throw new Error('Photo must be 10 MB or smaller.');
  const path = media.webPath || (media.uri && Capacitor.convertFileSrc(media.uri));
  if (!path) throw new Error('The selected photo could not be opened.');
  const response = await fetch(path);
  if (!response.ok) throw new Error('The selected photo could not be opened.');
  const blob = await response.blob();
  const format = media.metadata?.format?.toLowerCase();
  const mime = blob.type || ({ jpeg: 'image/jpeg', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[format]);
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) throw new Error('Choose a JPEG, PNG, or WebP photo.');
  return new File([blob], `profile-photo.${mime.split('/')[1]}`, { type: mime });
}
