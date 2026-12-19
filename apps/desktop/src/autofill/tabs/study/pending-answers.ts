/**
 * Answers of a study session that were not sent yet (PLAN.md S5). A topic's cards count as one
 * answer, so they wait here until the topic's last card is done, the session changes, or the page
 * is left. Answers whose sending failed stay, ahead of newer ones, and go with the next sending.
 * No React in it: the session screen holds one, the tests run it directly.
 */
import type { StudyRecall } from '@copilot/shared'

export class PendingAnswers {
  private readonly byTopic = new Map<string, StudyRecall[]>()

  add(topicId: string, recall: StudyRecall): void {
    this.byTopic.set(topicId, [...(this.byTopic.get(topicId) ?? []), recall])
  }

  /** Topics with something waiting. */
  topics(): string[] {
    return [...this.byTopic.keys()]
  }

  /** Sends one topic's answers. False when it failed: they are kept for the next sending. */
  async send(topicId: string, post: (recalls: StudyRecall[]) => Promise<void>): Promise<boolean> {
    const recalls = this.byTopic.get(topicId)
    if (!recalls || recalls.length === 0) return true
    // Taken out first, so a second sending under way does not send them twice
    this.byTopic.delete(topicId)
    try {
      await post(recalls)
      return true
    } catch {
      this.byTopic.set(topicId, [...recalls, ...(this.byTopic.get(topicId) ?? [])])
      return false
    }
  }

  /** Everything waiting, taken out (for the last sending as the page is left). */
  takeAll(): Array<{ topicId: string; recalls: StudyRecall[] }> {
    const all = [...this.byTopic].map(([topicId, recalls]) => ({ topicId, recalls }))
    this.byTopic.clear()
    return all
  }
}
