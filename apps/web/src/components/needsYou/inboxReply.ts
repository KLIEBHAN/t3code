import { createContext } from "react";

/** Only the composer in the inbox popup should close it after a successful reply. */
export const InboxReplySentContext = createContext<(() => void) | null>(null);
