export function calculateCrop(width, height, zoom, horizontal, vertical) {
  const size = Math.max(1, Math.round(Math.min(width, height) / zoom));
  const left = Math.round((width - size) * horizontal / 100);
  const top = Math.round((height - size) * vertical / 100);
  return {
    pixels: { left, top, size },
    normalized: { x: left / width, y: top / height, size: size / Math.min(width, height) },
  };
}
