# 🎉 CelebrationCraft — Premium Celebration Website SaaS

**India's #1 personalised birthday & event website platform**
₹100 per site · Delivered in minutes · WhatsApp delivery

---

## ✅ Project Status — COMPLETE

### Pages (6 files)
| File | Status | Purpose |
|------|--------|---------|
| `index.html` | ✅ Complete | Landing page — 28 templates, filter by occasion, pricing |
| `customize.html` | ✅ Complete | 4-step order flow — template picker, form, photo upload, review |
| `checkout.html` | ✅ Complete | Razorpay payment — UPI/card/netbank/wallet, coupons |
| `generator.html` | ✅ Complete | Site generation — fetches template, replaces vars, download |
| `admin.html` | ✅ Complete | Dashboard — orders, revenue chart, WhatsApp queue |
| `app.html` | ✅ Complete | Alternative combined app view |

### Templates (28 files in `/templates/`)
| Category | Count | Templates |
|----------|-------|-----------|
| Birthday | 10 | Hinglish Roast, Aurora, Bollywood, Space, Lo-Fi, Aurora Ice, Retro Bollywood, Space Mission, Luxury Dark, Desi Roast 2.0 |
| Anniversary | 3 | Jazz Club, Golden Anniversary, Vinyl Jazz |
| Wedding | 2 | Dark Rose, Velvet Wedding |
| Graduation | 2 | Gamer Terminal, Graduation Glory |
| Farewell | 3 | Cyberpunk, Botanical, Farewell Vibes |
| Diwali | 2 | Diwali Festival, Diwali Dark |
| Baby Shower | 2 | Celestial, Baby Shower |
| Achievement | 2 | Art Deco, Achievement Unlocked |
| Custom | 1 | Custom Design (₹500) |

### API Routes (Vercel Serverless)
| Route | Status | Purpose |
|-------|--------|---------|
| `api/create-order.js` | ✅ Ready | Creates Razorpay order |
| `api/verify-payment.js` | ✅ Ready | Verifies payment signature |
| `api/send-whatsapp.js` | ✅ Ready | Sends WhatsApp delivery message |

### User Flow
```
index.html → customize.html → checkout.html → generator.html
                                     ↓
                              Razorpay payment
                                     ↓
                              verify-payment API
                                     ↓
                              generator.html → download .html
                                     ↓
                              send-whatsapp API (optional)
                                     ↓
                              admin.html (tracks everything)
```

---

## 🚀 Deployment — Vercel (Recommended)

### Step 1 — Push to GitHub
```bash
cd celebrationcraft
git init
git add .
git commit -m "Initial CelebrationCraft deployment"
git remote add origin https://github.com/YOUR_USERNAME/celebrationcraft.git
git push -u origin main
```

### Step 2 — Deploy to Vercel
```bash
# Option A: CLI
npm i -g vercel
vercel login
vercel --prod

# Option B: Dashboard
# Go to vercel.com → Import Git Repository → Select your repo → Deploy
```

### Step 3 — Set Environment Variables
Go to: **Vercel Dashboard → Your Project → Settings → Environment Variables**

Add these (Production + Preview + Development):

```
RAZORPAY_KEY_ID         = rzp_test_XXXXXXXXXXXXXX
RAZORPAY_KEY_SECRET     = XXXXXXXXXXXXXXXXXXXXXXXX
TWILIO_ACCOUNT_SID      = ACxxxxxxxxxxxxxxxx  (optional)
TWILIO_AUTH_TOKEN       = xxxxxxxxxxxxxxxx    (optional)
TWILIO_WHATSAPP_FROM    = whatsapp:+14155238886 (optional)
META_WA_TOKEN           = EAAxxxxxxxx         (optional)
META_PHONE_NUMBER_ID    = 1234567890123456    (optional)
```

### Step 4 — Add Razorpay Key to checkout.html
```js
// checkout.html line ~643
const RAZORPAY_KEY = 'rzp_test_XXXXXXXXXXXXXX'; // ← replace this
```

### Step 5 — Custom Domain (Optional)
```
Vercel Dashboard → Project → Settings → Domains
Add: celebrationcraft.in
Update DNS at your registrar:
  Type: CNAME  Name: @  Value: cname.vercel-dns.com
  Type: CNAME  Name: www  Value: cname.vercel-dns.com
```

### Step 6 — Go Live Checklist
- [ ] Replace `rzp_test_` key with `rzp_live_` key
- [ ] Test full flow: customize → checkout → generator → download
- [ ] Test with ₹1 real transaction
- [ ] Set up WhatsApp (Twilio or Meta)
- [ ] Add Google Analytics (optional)
- [ ] Set up Supabase for persistent order storage (optional)

---

## 💰 Pricing & Coupons
| Plan | Price | Features |
|------|-------|---------|
| Starter | ₹100 | Any template, dynamic photos, instant download |
| Custom | ₹500 | Unique design, 24hr delivery, WhatsApp support |

**Active Coupon Codes:**
- `CELEBRATE50` — 50% off
- `WELCOME100` — ₹100 off
- `FIRST21` — ₹21 off

---

## 🔑 Key Features
- **28 premium templates** — Birthday, Anniversary, Wedding, Graduation, Farewell, Diwali, Baby Shower, Achievement
- **Dynamic photo count** — user picks 3/6/9/12/15/18/21 photos; gallery auto-sizes
- **Photos survive navigation** — converted to base64 before sessionStorage
- **Full Razorpay integration** — UPI, card, netbanking, wallet, coupons
- **Template variable replacement** — `{{NAME}}`, `{{PHOTO_COUNT}}`, `{{PHOTO_URLS}}` etc.
- **WhatsApp delivery** — Twilio or Meta Cloud API
- **Admin dashboard** — revenue chart, order management, regenerate sites
- **No backend needed** — pure static + 3 Vercel serverless functions

---

## 🐛 Known Limitations (Future Work)
1. **Photo storage** — currently base64 in sessionStorage (~5MB limit). For >15 photos upgrade to Supabase Storage
2. **Order persistence** — currently localStorage. Add Supabase for multi-device admin access
3. **WhatsApp** — needs Twilio/Meta API key setup for automated delivery
4. **Site hosting** — generated HTML downloaded locally; add Supabase Storage + public URL for sharing links

---

## 📁 Folder Structure
```
celebrationcraft/
├── index.html          ← Landing page
├── customize.html      ← Order flow (4 steps)
├── checkout.html       ← Razorpay payment
├── generator.html      ← Site generation + download
├── admin.html          ← Admin dashboard
├── app.html            ← Combined app view
├── vercel.json         ← Vercel deployment config
├── package.json        ← Node dependencies
├── .env.example        ← Environment variables template
├── .gitignore
├── api/
│   ├── create-order.js     ← POST /api/create-order
│   ├── verify-payment.js   ← POST /api/verify-payment
│   └── send-whatsapp.js    ← POST /api/send-whatsapp
└── templates/              ← 28 HTML templates
    ├── t-hinglish-roast.html
    ├── t-aurora-birthday.html
    ├── t-bollywood-birthday.html
    ... (28 total)
```

---

## 🛠 Local Development
```bash
npm install
vercel dev     # runs at http://localhost:3000
```

Or open any HTML file directly in Chrome (most features work without the API).

---

*Built with ❤️ — CelebrationCraft © 2026*
