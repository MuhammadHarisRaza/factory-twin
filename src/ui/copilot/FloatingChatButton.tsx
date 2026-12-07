/**
 * The floating chat button (GC-009): a round button in the lower-right corner of every workspace
 * that opens the copilot chat. It sits next to the header's Ask button; both open the same single
 * chat (useApp.openCopilot → CopilotDrawer, or the docked Copilot workspace panel when it is open).
 *
 * Shown only when the signed-in person may read the copilot. The permission comes from the auth
 * store, which is the app's one reader of /api/polyx/me: a failed or empty /api/polyx/me gives no
 * copilot permission, so the button is not rendered (fail closed). The server checks copilot:read
 * again on every question (/api/copilot).
 *
 * This file is the only definition of the button (a test checks), and it takes no props.
 */
import { MessageSquareText } from 'lucide-react';
import { useApp } from '../../app/store';
import { useCan } from '../../auth/store';

export const FLOATING_CHAT_LABEL = 'Ask the Copilot';

/** Opens the one copilot chat. The header's Ask button calls the same action (GC-010). */
export const openChat = () => useApp.getState().openCopilot();

export function FloatingChatButton() {
  const allowed = useCan('copilot');
  const open = useApp((s) => s.copilotOpen);
  if (!allowed || open) return null;
  return (
    <button
      type="button"
      className="fab-chat"
      aria-label={FLOATING_CHAT_LABEL}
      title={`${FLOATING_CHAT_LABEL} about what is on screen`}
      onClick={openChat}
    >
      <MessageSquareText size={20} aria-hidden />
    </button>
  );
}
