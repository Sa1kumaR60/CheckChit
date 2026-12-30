import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import AiAssistantChat from './AiAssistantChat';
import './AiAssistantWidget.css';

export default function AiAssistantWidget({ open = false, onClose }) {
  const location = useLocation();
  const rootRef = useRef(null);
  const dragStateRef = useRef(null);
  const [pos, setPos] = useState(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!open) return;

    const handlePointerMove = (e) => {
      const drag = dragStateRef.current;
      const el = rootRef.current;
      if (!drag || !el) return;

      const rect = el.getBoundingClientRect();
      const maxX = Math.max(8, window.innerWidth - rect.width - 8);
      const maxY = Math.max(8, window.innerHeight - rect.height - 8);

      const nextX = Math.min(maxX, Math.max(8, e.clientX - drag.offsetX));
      const nextY = Math.min(maxY, Math.max(8, e.clientY - drag.offsetY));
      setPos({ x: nextX, y: nextY });
    };

    const handlePointerUp = () => {
      if (dragStateRef.current) {
        dragStateRef.current = null;
        setDragging(false);
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [open]);

  if (!open || location.pathname === '/support') {
    return null;
  }

  const handleHeaderPointerDown = (e) => {
    if (window.innerWidth <= 600 || e.button !== 0) return;
    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    dragStateRef.current = {
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
    };
    setDragging(true);
    e.preventDefault();
  };

  const inlineStyle = pos
    ? { left: `${pos.x}px`, top: `${pos.y}px`, right: 'auto', bottom: 'auto' }
    : undefined;

  return (
    <div
      ref={rootRef}
      className="ai-assistant-root ai-assistant-floating"
      style={inlineStyle}
    >
      <AiAssistantChat
        onClose={onClose}
        onHeaderPointerDown={handleHeaderPointerDown}
        isDragging={dragging}
      />
    </div>
  );
}
