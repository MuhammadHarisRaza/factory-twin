/**
 * Disables every control inside when the signed-in person's PolyX role lacks write on the module
 * (a disabled <fieldset> disables all buttons and inputs within; it adds no box of its own).
 */
import type { ReactNode } from 'react';
import { WRITE_LABEL, type ModuleId } from './modules';
import { useCan } from './store';
import './auth.css';

export function CanWrite({ module, children }: { module: ModuleId; children: ReactNode }) {
  const allowed = useCan(module, 'write');
  return (
    <fieldset className="perm-scope" disabled={!allowed} title={allowed ? undefined : `Your PolyX role does not include ${WRITE_LABEL[module]}.`}>
      {children}
    </fieldset>
  );
}
