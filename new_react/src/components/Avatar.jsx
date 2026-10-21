import { useEffect, useState } from "react";
import { getAvatarPhoto } from "../api/profileApi";

export default function Avatar({ name = "User", photoAvailable, revision = 0, size = 80 }) {
  const [photo, setPhoto] = useState(null);
  useEffect(() => {
    if (!photoAvailable) return;
    const controller = new AbortController();
    let url;
    getAvatarPhoto(controller.signal).then(blob => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setPhoto({ url, revision });
    }).catch(() => { /* Initials remain visible if storage/network is unavailable. */ });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [photoAvailable, revision]);
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase() || "U";
  const visiblePhoto = photoAvailable && photo?.revision === revision ? photo.url : null;
  return (
    <div className="profile-avatar" style={{ width: size, height: size }} role="img" aria-label={`${name}'s profile photo`}>
      {visiblePhoto ? <img src={visiblePhoto} alt="" onError={() => setPhoto(null)} /> : initials}
    </div>
  );
}
