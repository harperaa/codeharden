import { create } from "zustand";

interface FindInSessionState {
  /** The session whose find bar is open, or null. */
  sessionId: string | null;
  /** Counts the requests to open it: a repeated one puts the keyboard back in the field. */
  asked: number;
  open: (sessionId: string) => void;
  close: () => void;
}

/** Which session's find bar is open (Ctrl/Cmd+F, or the thread's menu). Not persisted. */
export const useFindInSessionStore = create<FindInSessionState>()((set) => ({
  sessionId: null,
  asked: 0,
  open: (sessionId) => set((s) => ({ sessionId, asked: s.asked + 1 })),
  close: () => set({ sessionId: null }),
}));
