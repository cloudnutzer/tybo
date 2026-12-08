import { listPendingReviews, notifyReviewProposal, pendingReviewProposal } from "../src/lib/session-distill";

/**
 * Kanal- und Speichertests prüfen die Einzelentscheidung nach dem Ansehen.
 * Die Zeitsteuerung und der Weg über drei Knöpfe stehen in review-batches.test.ts.
 */
export async function offerIndividualMemoryReviews(): Promise<void> {
  for (const review of await listPendingReviews()) {
    if (review.type === "memory" && review.delivery === "daily") await notifyReviewProposal(pendingReviewProposal(review));
  }
}
