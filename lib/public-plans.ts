import { cacheLife, cacheTag } from "next/cache";
import { findPublicPlan, readPublicPlans } from "@/lib/catalog";
import { plans as builtInPlans, type Plan } from "@/lib/plans";

/** Cache tag for every page that shows plans. The Super Admin plans API refreshes it after each change. */
export const PLANS_TAG = "plans";

/**
 * Plans shown on the public website (home, pricing, plan pages, checkout page, docs, support).
 * Cached so pages stay fast; refreshed at once when the Super Admin changes a plan, and at least
 * every minute anyway. If the database cannot be read, the built-in plans are shown instead of an
 * empty page. Checkout itself does not use this: it reads the plan and price fresh from the database.
 */
export async function getPublicPlans(): Promise<Plan[]> {
  "use cache";
  cacheTag(PLANS_TAG);
  cacheLife("minutes");
  try {
    return await readPublicPlans();
  } catch (error) {
    console.error("[plans] could not read plans from the database; showing built-in plans", error);
    return builtInPlans;
  }
}

export async function getPublicPlan(id: string): Promise<Plan | undefined> {
  const plans = await getPublicPlans();
  return plans.find((plan) => plan.id === id);
}

/**
 * Like getPublicPlan, but when the plan is not in the cached list (for example on the very first
 * visit right after the Super Admin creates it) it checks the database directly before giving up.
 * Only for request-time rendering (inside Suspense), never for prerendered parts of a page.
 */
export async function findPlanForPage(id: string): Promise<Plan | undefined> {
  const cached = await getPublicPlan(id);
  if (cached) return cached;
  try {
    return (await findPublicPlan(id)) ?? undefined;
  } catch {
    return undefined;
  }
}
