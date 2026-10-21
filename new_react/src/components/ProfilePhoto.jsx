import { useEffect, useRef, useState } from "react";
import Avatar from "./Avatar";
import { calculateCrop } from "./avatarCrop";
import { deleteAvatar, getProfile, uploadAvatar } from "../api/profileApi";
import "./ProfilePhoto.css";

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PIXELS = 40_000_000;

function PhotoEditor({ file, busy, progress, error, onCancel, onSave }) {
  const dialog = useRef(null);
  const canvas = useRef(null);
  const [image, setImage] = useState(null);
  const [imageError, setImageError] = useState("");
  const [zoom, setZoom] = useState(1);
  const [horizontal, setHorizontal] = useState(50);
  const [vertical, setVertical] = useState(50);

  useEffect(() => {
    dialog.current.showModal();
    let cancelled = false;
    let bitmap;
    createImageBitmap(file, { imageOrientation: "from-image" }).then(decoded => {
      bitmap = decoded;
      if (cancelled) { bitmap.close(); return; }
      if (decoded.width * decoded.height > MAX_PIXELS) {
        setImageError("Photo exceeds 40 megapixels. Choose a smaller image.");
        return;
      }
      setImage(decoded);
    }).catch(() => {
      if (!cancelled) setImageError("This photo could not be opened. Choose a JPEG, PNG, or WebP image.");
    });
    return () => { cancelled = true; bitmap?.close(); };
  }, [file]);

  useEffect(() => {
    if (!image) return;
    const { pixels } = calculateCrop(image.width, image.height, zoom, horizontal, vertical);
    const context = canvas.current.getContext("2d");
    context.clearRect(0, 0, 512, 512);
    context.drawImage(image, Math.round(pixels.left), Math.round(pixels.top), Math.round(pixels.size), Math.round(pixels.size), 0, 0, 512, 512);
  }, [image, zoom, horizontal, vertical]);

  return (
    <dialog ref={dialog} className="photo-dialog" aria-labelledby="photo-editor-title" onKeyDown={event => {
      if (event.key !== "Tab") return;
      const controls = event.currentTarget.querySelectorAll('button:not(:disabled), input:not(:disabled)');
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }} onCancel={event => {
      event.preventDefault();
      if (!busy) onCancel();
    }}>
      <h2 id="photo-editor-title">Adjust your profile photo</h2>
      <p className="photo-help">Zoom and position your photo. The circle shows how it will appear on your profile.</p>
      <div className="photo-crop-preview" aria-label="Cropped photo preview">
        <canvas ref={canvas} width="512" height="512" />
        <div className="photo-circle-guide" aria-hidden="true" />
      </div>
      {!image && !imageError && <p role="status">Opening photo…</p>}
      <fieldset disabled={busy || !image} className="photo-adjustments">
        <label>Zoom <input aria-label="Photo zoom" type="range" min="1" max="4" step="0.01" value={zoom} onChange={e => setZoom(Number(e.target.value))} /></label>
        <label>Horizontal position <input aria-label="Horizontal photo position" type="range" min="0" max="100" value={horizontal} onChange={e => setHorizontal(Number(e.target.value))} /></label>
        <label>Vertical position <input aria-label="Vertical photo position" type="range" min="0" max="100" value={vertical} onChange={e => setVertical(Number(e.target.value))} /></label>
      </fieldset>
      {(imageError || error) && <p className="photo-error" role="alert">{imageError || error}</p>}
      {busy && <div role="status" className="photo-progress">
        <progress aria-label="Photo upload progress" max="100" value={progress} />
        <span>{progress < 100 ? `Uploading… ${progress}%` : "Saving photo…"}</span>
      </div>}
      <div className="photo-actions">
        <button className="btn btn-secondary" disabled={busy} onClick={onCancel}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || !image || !!imageError} onClick={() => onSave(calculateCrop(image.width, image.height, zoom, horizontal, vertical).normalized)}>
          {busy ? "Saving…" : "Save Photo"}
        </button>
      </div>
    </dialog>
  );
}

export default function ProfilePhoto({ user, onChange }) {
  const input = useRef(null);
  const trigger = useRef(null);
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const request = useRef(null);
  const restoreFocus = useRef(false);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!file && restoreFocus.current) {
      trigger.current?.focus();
      restoreFocus.current = false;
    }
  }, [file]);

  function closeEditor() {
    restoreFocus.current = true;
    setFile(null);
    setError("");
  }
  function selectPhoto(event) {
    const selected = event.target.files?.[0];
    event.target.value = "";
    setError("");
    setNotice("");
    if (!selected) return;
    // MIME is only a usability check; the backend verifies the image bytes.
    if (selected.type && !["image/jpeg", "image/png", "image/webp"].includes(selected.type)) {
      setError("Choose a JPEG, PNG, or WebP photo."); return;
    }
    if (selected.size > MAX_BYTES) { setError("Photo must be 10 MB or smaller."); return; }
    setFile(selected);
  }
  async function save(crop) {
    if (busy) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setProgress(0); setError("");
    try {
      const form = new FormData();
      form.append("avatar", file);
      form.append("crop", JSON.stringify(crop));
      const response = await uploadAvatar(form, {
        signal: controller.signal,
        onUploadProgress: event => { if (event.total) setProgress(Math.round(event.loaded / event.total * 100)); },
      });
      if (controller.signal.aborted) return;
      onChange(response.avatarUrl);
      setRevision(value => value + 1);
      setNotice("Profile photo updated.");
      closeEditor();
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err.response?.data?.message || "Photo could not be saved. Check your connection and try again.");
      if (err.response?.status === 503) {
        // COMMIT acknowledgement can be lost. Refresh the active reference
        // without throwing away the user's crop/selection.
        try {
          const profile = await getProfile();
          if (!controller.signal.aborted) { onChange(profile.user.avatarUrl); setRevision(value => value + 1); }
        } catch { /* Keep the explicit refresh instruction in the server error. */ }
      }
    } finally { if (!controller.signal.aborted) setBusy(false); }
  }
  async function remove() {
    if (busy || !window.confirm("Remove your profile photo?")) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError(""); setNotice("");
    try {
      await deleteAvatar({ signal: controller.signal });
      if (controller.signal.aborted) return;
      onChange(null);
      setRevision(value => value + 1);
      setNotice("Profile photo removed.");
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err.response?.data?.message || "Photo could not be removed. Please try again.");
      if (err.response?.status === 503) {
        try { const profile = await getProfile(); if (!controller.signal.aborted) { onChange(profile.user.avatarUrl); setRevision(value => value + 1); } }
        catch { /* Preserve the original error. */ }
      }
    } finally { if (!controller.signal.aborted) setBusy(false); }
  }
  return (
    <div className="profile-photo">
      <Avatar name={user?.name} photoAvailable={!!user?.avatarUrl} revision={revision} />
      <div className="profile-photo-controls">
        <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" onChange={selectPhoto} hidden aria-label="Choose profile photo" />
        <div className="photo-actions">
          <button ref={trigger} className="btn btn-secondary" disabled={busy} onClick={() => input.current.click()}>{user?.avatarUrl ? "Change Photo" : "Upload Photo"}</button>
          {user?.avatarUrl && <button className="btn btn-danger" disabled={busy} onClick={remove}>{busy && !file ? "Removing…" : "Remove Photo"}</button>}
        </div>
        <span className="photo-help">JPEG, PNG or WebP · Up to 10 MB</span>
        {!file && error && <p className="photo-error" role="alert">{error}</p>}
        {notice && <p className="photo-notice" role="status">{notice}</p>}
      </div>
      {file && <PhotoEditor file={file} busy={busy} progress={progress} error={error} onCancel={closeEditor} onSave={save} />}
    </div>
  );
}
