// api/send-whatsapp.js
// Vercel Serverless Function — sends WhatsApp delivery message
// Uses Twilio WhatsApp API (easy setup) or Meta Cloud API

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { to, order_id, customer_name, template_name, site_url } = req.body;

  if (!to || !order_id) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const message = `🎉 Hello ${customer_name}!\n\nYour CelebrationCraft website is ready! 🎊\n\n📋 Order: ${order_id}\n🎨 Template: ${template_name}\n\n🌐 View your site:\n${site_url}\n\n— CelebrationCraft Team 💙\ncelebrationcraft.in`;

  // ── OPTION A: Twilio WhatsApp API ──
  // Easy to set up, ₹2-5 per message
  if (process.env.TWILIO_ACCOUNT_SID) {
    try {
      const accountSid = process.env.TWILIO_ACCOUNT_SID;
      const authToken  = process.env.TWILIO_AUTH_TOKEN;
      const fromNumber = process.env.TWILIO_WHATSAPP_FROM; // 'whatsapp:+14155238886'

      const response = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`,
        {
          method: 'POST',
          headers: {
            'Authorization': 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'),
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            From: fromNumber,
            To:   `whatsapp:+${to.replace(/\D/g,'')}`,
            Body: message,
          }),
        }
      );

      if (response.ok) {
        return res.status(200).json({ sent: true, provider: 'twilio' });
      }
    } catch (err) {
      console.error('Twilio error:', err);
    }
  }

  // ── OPTION B: Meta Cloud API (WhatsApp Business) ──
  // Free 1000 messages/month
  if (process.env.META_WA_TOKEN) {
    try {
      const response = await fetch(
        `https://graph.facebook.com/v19.0/${process.env.META_PHONE_NUMBER_ID}/messages`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${process.env.META_WA_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: to.replace(/\D/g,''),
            type: 'text',
            text: { body: message },
          }),
        }
      );

      if (response.ok) {
        return res.status(200).json({ sent: true, provider: 'meta' });
      }
    } catch (err) {
      console.error('Meta WA error:', err);
    }
  }

  // ── FALLBACK: wa.me link (manual) ──
  const waUrl = `https://wa.me/${to.replace(/\D/g,'')}?text=${encodeURIComponent(message)}`;
  return res.status(200).json({ sent: false, fallback_url: waUrl, message: 'No WA provider configured — use fallback URL' });
};
