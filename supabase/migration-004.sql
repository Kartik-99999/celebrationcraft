-- CelebrationCraft 2.0 — migration 004: atomic coupon claiming
-- Run AFTER schema.sql on existing databases.
-- claim_coupon() enforces active/expiry/usage-limit AND increments used_count
-- in a single statement, so concurrent checkouts cannot over-redeem a coupon.
create or replace function claim_coupon(p_code text)
returns table (code text, kind text, value integer, max_discount_inr integer)
language plpgsql security definer as $$
declare
  r record;
begin
  update coupons
     set used_count = used_count + 1
   where coupons.code = upper(trim(p_code))
     and coupons.active = true
     and (coupons.expires_at is null or coupons.expires_at > now())
     and (coupons.usage_limit is null or coupons.used_count < coupons.usage_limit)
  returning coupons.code, coupons.kind, coupons.value, coupons.max_discount_inr
  into r;
  if not found then
    raise exception 'coupon unavailable' using errcode = 'P0001';
  end if;
  code := r.code; kind := r.kind; value := r.value; max_discount_inr := r.max_discount_inr;
  return next;
end $$;
