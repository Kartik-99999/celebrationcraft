-- CelebrationCraft 2.0 — development seed data (migration 002)
-- Mirrors templates/registry.json + server coupon table (api/_lib.js).
-- Safe to re-run (upserts only). Contains NO customer/sample business data.

insert into templates (file, title, occasion, price_inr, schema_version, active) values
  ('t-hinglish-roast.html', 'Hinglish Roast Birthday', 'birthday', 100, 2, true),
  ('t-aurora-birthday.html', 'Aurora Borealis Birthday', 'birthday', 100, 2, true),
  ('t-bollywood-birthday.html', 'Bollywood Birthday', 'birthday', 100, 2, true),
  ('t-space-birthday.html', 'Space Odyssey Birthday', 'birthday', 100, 2, true),
  ('t-lofi-birthday.html', 'Lo-Fi Vintage Birthday', 'birthday', 100, 2, true),
  ('t9-aurora-birthday.html', 'Aurora & Ice Crystals', 'birthday', 100, 2, true),
  ('t10-bollywood.html', 'Retro Bollywood Reel', 'birthday', 100, 2, true),
  ('t11-space-odyssey.html', 'Space Mission Control', 'birthday', 100, 2, true),
  ('t1-luxury-birthday.html', 'Luxury Dark Birthday', 'birthday', 100, 2, true),
  ('t13-hinglish-roast.html', 'Desi Roast 2.0', 'birthday', 100, 2, true),
  ('t1-roast-birthday.html', 'OG Roast Birthday', 'birthday', 100, 2, true),
  ('t2-tokyo-neon.html', 'Tokyo Neon', 'birthday', 100, 2, true),
  ('t-jazz-anniversary.html', 'Jazz Club Anniversary', 'anniversary', 100, 2, true),
  ('t2-golden-anniversary.html', 'Golden Anniversary', 'anniversary', 100, 2, true),
  ('t12-jazz-anniversary.html', 'Vinyl Jazz Anniversary', 'anniversary', 100, 2, true),
  ('t-dark-wedding.html', 'Dark Rose Wedding', 'wedding', 100, 2, true),
  ('t4-dark-wedding.html', 'Velvet Wedding', 'wedding', 100, 2, true),
  ('t-gamer-graduation.html', 'Gamer Graduation', 'graduation', 100, 2, true),
  ('t3-graduation-glory.html', 'Graduation Glory', 'graduation', 100, 2, true),
  ('t-cyberpunk-farewell.html', 'Cyberpunk Farewell', 'farewell', 100, 2, true),
  ('t-botanical-farewell.html', 'Botanical Farewell', 'farewell', 100, 2, true),
  ('t5-farewell-vibes.html', 'Farewell Vibes', 'farewell', 100, 2, true),
  ('t-diwali-festival.html', 'Diwali Festival', 'diwali', 100, 2, true),
  ('t7-diwali.html', 'Diwali Dark', 'diwali', 100, 2, true),
  ('t-celestial-baby.html', 'Celestial Baby Shower', 'baby', 100, 2, true),
  ('t6-baby-shower.html', 'Baby Shower', 'baby', 100, 2, true),
  ('t-artdeco-achievement.html', 'Art Deco Achievement', 'achievement', 100, 2, true),
  ('t8-achievement.html', 'Achievement Unlocked', 'achievement', 100, 2, true)
on conflict (file) do update set
  title = excluded.title, occasion = excluded.occasion,
  price_inr = excluded.price_inr, schema_version = excluded.schema_version,
  active = excluded.active;

insert into coupons (code, kind, value, max_discount_inr, active) values
  ('CELEBRATE50', 'percent', 50, 200, true),
  ('WELCOME100', 'flat', 100, null, true),
  ('FIRST21', 'flat', 21, null, true)
on conflict (code) do update set
  kind = excluded.kind, value = excluded.value,
  max_discount_inr = excluded.max_discount_inr, active = excluded.active;

insert into app_settings (key, value) values
  ('standard_price_inr', '100'),
  ('custom_price_inr', '500'),
  ('site_ttl_days', '365'),
  ('delivery_max_attempts', '5')
on conflict (key) do nothing;
