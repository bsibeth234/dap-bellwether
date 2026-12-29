-- Watches sold, per listing and paying wallet or card. Run: npm run watch:sales
-- A buyer is a one way hash. Our own test wallets and cards appear here too: take them out before counting.
-- Unconfirmed is a payment the payment service never confirmed. It is not a sale. For a card, look for the
-- first 12 characters of the watch's id in the payment's metadata in Stripe.
-- A network of stripe:test charged nobody.
SELECT listing, rail, network, settlement, COALESCE(payer_hash, 'unknown') AS buyer, COUNT(*) AS watches,
       MIN(created_at) AS first_sold, MAX(created_at) AS last_sold
  FROM watches
 GROUP BY listing, rail, network, settlement, buyer
 ORDER BY last_sold DESC;
