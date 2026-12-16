import { cmpMoney } from './money.js';

/** FR-RT-043: approve automatically when the value is low and no reason needs a human check. */
export function decideAutoApproval(params: {
  estimatedRefund: string;
  reasonCodes: string[];
  policy: { auto_approve_max_amount: string; manual_review_reasons: string[] };
}): { autoApprove: boolean; why: string } {
  const flagged = params.reasonCodes.filter((r) => params.policy.manual_review_reasons.includes(r));
  if (flagged.length) return { autoApprove: false, why: `Reason needs review: ${flagged.join(', ')}` };
  if (cmpMoney(params.estimatedRefund, params.policy.auto_approve_max_amount) > 0) {
    return { autoApprove: false, why: `Value above auto-approve limit of ₹${params.policy.auto_approve_max_amount}` };
  }
  return { autoApprove: true, why: 'Auto-approved by policy' };
}
