import { TriangleAlert, X } from 'lucide-react';
import { Modal } from './Modal';

interface ConfirmModalProps {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmModal({
  title,
  message,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  onConfirm,
  onClose,
}: ConfirmModalProps) {
  return (
    <Modal onClose={onClose} width={430} className="confirm-modal">
      <div className="confirm-body">
        <button className="icon-btn confirm-close" onClick={onClose} aria-label="关闭">
          <X size={16} />
        </button>
        <div className={`confirm-icon ${danger ? 'danger' : ''}`}>
          <TriangleAlert size={22} />
        </div>
        <h3>{title}</h3>
        <p>{message}</p>
      </div>
      <div className="modal-foot confirm-foot">
        <button className="btn btn-ghost" onClick={onClose}>
          {cancelLabel}
        </button>
        <button
          className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
          onClick={() => {
            onConfirm();
            onClose();
          }}
        >
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
