// api/create-order.js
// Vercel Serverless Function — creates a Razorpay order
// Called from checkout.html before opening Razorpay modal

const Razorpay = require('razorpay');

const razorpay = new Razorpay({
  key_id:     process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

module.exports = async function handler(req, res) {
  // CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { amount, currency = 'INR', template, name, occasion } = req.body;

    if (!amount || amount < 100) {
      return res.status(400).json({ error: 'Invalid amount' });
    }

    const order = await razorpay.orders.create({
      amount:   Math.round(amount) * 100,   // paise
      currency,
      receipt:  `cc_${Date.now()}`,
      notes: {
        template,
        customer_name: name,
        occasion,
        product: 'CelebrationCraft',
      },
    });

    return res.status(200).json({
      order_id:  order.id,
      amount:    order.amount,
      currency:  order.currency,
      key:       process.env.RAZORPAY_KEY_ID,   // ← public key sent to frontend safely
    });

  } catch (err) {
    console.error('Razorpay create-order error:', err);
    return res.status(500).json({ error: 'Order creation failed', detail: err.message });
  }
};
