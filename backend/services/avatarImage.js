const sharp = require("sharp");

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PIXELS = 40_000_000;
class AvatarError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function parseCrop(value) {
  if (value === undefined) return null;
  let crop;
  try { crop = typeof value === "string" ? JSON.parse(value) : value; }
  catch { throw new AvatarError("Invalid photo crop."); }
  if (!crop || ![crop.x, crop.y, crop.size].every(Number.isFinite) ||
      crop.x < 0 || crop.x > 1 || crop.y < 0 || crop.y > 1 || crop.size <= 0 || crop.size > 1) {
    throw new AvatarError("Invalid photo crop.");
  }
  return crop;
}

async function processAvatar(buffer, cropValue) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new AvatarError("Choose a photo to upload.");
  if (buffer.length > MAX_BYTES) throw new AvatarError("Photo must be 10 MB or smaller.", 413);
  const crop = parseCrop(cropValue);
  try {
    const options = { limitInputPixels: MAX_PIXELS, failOn: "warning" };
    const metadata = await sharp(buffer, options).metadata();
    if (!["jpeg", "png", "webp"].includes(metadata.format)) {
      throw new AvatarError("Choose a JPEG, PNG, or WebP photo.");
    }
    if ((metadata.pages || 1) > 1) throw new AvatarError("Choose a still photo; animated images are not supported.");
    let image = sharp(buffer, options).autoOrient().timeout({ seconds: 15 });
    if (crop) {
      const swap = [5, 6, 7, 8].includes(metadata.orientation);
      const width = swap ? metadata.height : metadata.width;
      const height = swap ? metadata.width : metadata.height;
      // The UI supplies normalized coordinates in the oriented image.
      const size = Math.round(crop.size * Math.min(width, height));
      const rawSize = crop.size * Math.min(width, height);
      if (size < 1 || crop.x * width + rawSize > width + 0.000001 || crop.y * height + rawSize > height + 0.000001) {
        throw new AvatarError("Invalid photo crop.");
      }
      const left = Math.min(Math.round(crop.x * width), width - size);
      const top = Math.min(Math.round(crop.y * height), height - size);
      image = image.extract({ left, top, width: size, height: size });
    }
    return await image.resize(512, 512, { fit: "cover", position: "center" })
      .webp({ quality: 85 }).toBuffer();
  } catch (err) {
    if (err instanceof AvatarError) throw err;
    throw new AvatarError("Photo is damaged or exceeds the 40 megapixel limit. Choose another image.");
  }
}

module.exports = { processAvatar, parseCrop, AvatarError, MAX_BYTES, MAX_PIXELS };
