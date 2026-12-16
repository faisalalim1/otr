/** Razorpay Checkout (test mode) for the demo "Pay" button. Loads Razorpay's script on demand. */

interface CheckoutResult {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

declare global {
  interface Window {
    Razorpay?: new (opts: Record<string, unknown>) => { open: () => void; on: (ev: string, cb: (r: { error: { description: string } }) => void) => void };
  }
}

function loadScript(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Couldn't load Razorpay. Check your connection."));
    document.body.appendChild(s);
  });
}

export async function payWithRazorpay(opts: { keyId: string; orderId: string; amountPaise: number; orderNo: string; prefill: { name: string; email: string } }) {
  await loadScript();
  return new Promise<CheckoutResult>((resolve, reject) => {
    const rzp = new window.Razorpay!({
      key: opts.keyId,
      order_id: opts.orderId,
      amount: opts.amountPaise,
      currency: 'INR',
      name: 'Orders & Returns (test)',
      description: `Order ${opts.orderNo}`,
      prefill: opts.prefill,
      handler: (r: CheckoutResult) => resolve(r),
      modal: { ondismiss: () => reject(new Error('Payment was not completed.')) },
    });
    rzp.on('payment.failed', (r) => reject(new Error(r.error.description)));
    rzp.open();
  });
}
