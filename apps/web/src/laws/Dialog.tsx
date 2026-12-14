import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import "./laws.css";

export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return createPortal(
    <dialog ref={ref} aria-label={title} className="law-studio" onCancel={onClose}>
      <header>
        <h2>{title}</h2>
        <button className="btn btn--icon" onClick={onClose} aria-label="Закрыть">
          <X size={17} />
        </button>
      </header>
      <div className="law-content">{children}</div>
    </dialog>,
    document.body,
  );
}
