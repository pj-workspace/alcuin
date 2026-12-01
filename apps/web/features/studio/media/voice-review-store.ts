import type { ParkedVoiceTranscript, VoiceCallReview } from "./voice-excerpt";

// Reviews live only in this tab and remain attached to their original conversation.
export function createVoiceReviewStore() {
  const empty: ParkedVoiceTranscript[] = [];
  const byConversation = new Map<string, ParkedVoiceTranscript[]>();
  const listeners = new Set<() => void>();
  const read = (key: string) => byConversation.get(key) ?? empty;
  function write(key: string, reviews: ParkedVoiceTranscript[]) {
    if (reviews.length) byConversation.set(key, reviews);
    else byConversation.delete(key);
    for (const notify of listeners) notify();
  }
  return {
    read,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    park(key: string, excerpt: VoiceCallReview, excludedPositions: number[]) {
      if (excerpt.turns.length) write(key, [...read(key), { ...excerpt, excludedPositions, id: crypto.randomUUID() }]);
    },
    select(key: string, id: string, excludedPositions: number[]) {
      write(key, read(key).map(review => review.id === id ? { ...review, excludedPositions } : review));
    },
    remove(key: string, id: string) {
      write(key, read(key).filter(review => review.id !== id));
    },
  };
}

export const voiceReviews = createVoiceReviewStore();
