// api/verify-payment.js
// Vercel Serverless Function — verifies Razorpay payment signature
// Called from checkout.html after Razorpay payment success callback

const crypto = require('crypto');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      // Order metadata
      template,
      templateName,
      templateFile,
      name,
      occasion,
      photoCount,
      amount,
      whatsapp,
      customer_email,
    } = req.body;

    // 1. Verify signature
    const expectedSig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    if (expectedSig !== razorpay_signature) {
      return res.status(400).json({ verified: false, error: 'Invalid signature' });
    }

    // 2. Log order to Supabase (optional — uncomment when Supabase is set up)
    // const { createClient } = require('@supabase/supabase-js');
    // const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
    // await supabase.from('orders').insert([{
    //   order_id:       razorpay_order_id,
    //   payment_id:     razorpay_payment_id,
    //   template_name:  templateName,
    //   template_file:  templateFile,
    //   customer_name:  name,
    //   occasion,
    //   photo_count:    photoCount,
    //   amount,
    //   whatsapp,
    //   status:         'paid',
    //   created_at:     new Date().toISOString(),
    // }]);

    return res.status(200).json({
      verified:    true,
      order_id:    razorpay_order_id,
      payment_id:  razorpay_payment_id,
    });

  } catch (err) {
    console.error('verify-payment error:', err);
    return res.status(500).json({ verified: false, error: err.message });
  }
};
