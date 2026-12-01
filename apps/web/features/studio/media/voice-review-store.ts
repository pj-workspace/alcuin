import { toggleVoiceHighlight, type ParkedVoiceTranscript, type VoiceCallReview } from "./voice-excerpt.ts";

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
    correct(key: string, id: string, position: number, correction: string | undefined) {
      const reviews = read(key);
      const review = reviews.find(item => item.id === id);
      const turn = review?.turns.find(item => item.position === position);
      if (!review || !turn || turn.correction === correction) return;
      const turns = review.turns.map(item => item === turn ? { ...item, correction } : item);
      const voiceReviews = reviews.map(item => item === review ? { ...item, turns } : item);
      write(key, voiceReviews);
    },
    toggleHighlight(key: string, id: string, position: number) {
      const reviews = read(key);
      const review = reviews.find(item => item.id === id);
      if (!review) return;
      const next = toggleVoiceHighlight(review, position);
      if (next !== review) write(key, reviews.map(item => item === review ? next : item));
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
