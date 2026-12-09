import { PLAN_LIMITS, type PlanTier } from '@copilot/shared'

interface UserUsageBucket {
  recentTimestamps: number[]
  monthlyCount: number
  monthKey: string
}

/**
 * In-memory per-user sliding-window RPM limiter + monthly quota counter.
 * Swap to Supabase (`usage_events` table) or Upstash Redis when scaling horizontally.
 */
export class UsageLimiter {
  private readonly buckets = new Map<string, UserUsageBucket>()

  private currentMonthKey(): string {
    const now = new Date()
    return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
  }

  private getBucket(userId: string): UserUsageBucket {
    const monthKey = this.currentMonthKey()
    let bucket = this.buckets.get(userId)
    if (!bucket || bucket.monthKey !== monthKey) {
      bucket = { recentTimestamps: [], monthlyCount: 0, monthKey }
      this.buckets.set(userId, bucket)
    }
    return bucket
  }

  getMonthlyUsed(userId: string): number {
    return this.getBucket(userId).monthlyCount
  }

  checkAndConsume(
    userId: string,
    plan: PlanTier
  ): { allowed: true; remainingThisMonth: number } | { allowed: false; status: 402 | 429; reason: string } {
    const limits = PLAN_LIMITS[plan]
    const bucket = this.getBucket(userId)
    const now = Date.now()

    // Prune timestamps older than 60s
    bucket.recentTimestamps = bucket.recentTimestamps.filter((ts) => now - ts < 60_000)

    if (bucket.monthlyCount >= limits.monthlyCaptures) {
      return {
        allowed: false,
        status: 402,
        reason: `Monthly limit (${limits.monthlyCaptures} captures) reached. Upgrade plan to continue.`
      }
    }

    if (bucket.recentTimestamps.length >= limits.requestsPerMinute) {
      return {
        allowed: false,
        status: 429,
        reason: `Rate limit (${limits.requestsPerMinute}/min) reached. Wait a few seconds.`
      }
    }

    bucket.recentTimestamps.push(now)
    bucket.monthlyCount += 1

    return {
      allowed: true,
      remainingThisMonth: Math.max(0, limits.monthlyCaptures - bucket.monthlyCount)
    }
  }
}

